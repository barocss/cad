import type { LoopSegment, SketchNode } from '@barocss/cad-model/doc';
import { evaluateCurve } from '@barocss/cad-model/sketch';
import { buildRoundedPolygonFromPoints } from './sketchBuilders.js';
import type { SketchRecord } from './types.js';

type Pt2 = readonly [number, number];

const AREA_DEGENERATE_EPS = 1e-6;
const PATH_CLOSE_GAP_EPS = 1e-6;
const CROSS_T_EPS = 1e-4;
const CROSS_DET_EPS = 1e-12;
const CURVE_SAMPLE_STEPS = 16;

function fmtCoord(v: number): string {
  return Number.isFinite(v) ? v.toFixed(3) : String(v);
}

function signedArea2D(pts: readonly Pt2[]): number {
  const n = pts.length;
  if (n < 3) return 0;
  let twice = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    twice += a[0] * b[1] - b[0] * a[1];
  }
  return 0.5 * twice;
}

function centroid2D(pts: readonly Pt2[]): [number, number] {
  if (pts.length === 0) return [0, 0];
  let sx = 0;
  let sy = 0;
  for (const p of pts) {
    sx += p[0];
    sy += p[1];
  }
  return [sx / pts.length, sy / pts.length];
}

function segment2DInteriorCrossing(a0: Pt2, a1: Pt2, b0: Pt2, b1: Pt2): [number, number] | null {
  const dax = a1[0] - a0[0];
  const day = a1[1] - a0[1];
  const dbx = b1[0] - b0[0];
  const dby = b1[1] - b0[1];
  const denom = dax * dby - day * dbx;
  if (Math.abs(denom) <= CROSS_DET_EPS) return null;
  const rx = b0[0] - a0[0];
  const ry = b0[1] - a0[1];
  const t = (rx * dby - ry * dbx) / denom;
  const u = (rx * day - ry * dax) / denom;
  if (t > CROSS_T_EPS && t < 1 - CROSS_T_EPS && u > CROSS_T_EPS && u < 1 - CROSS_T_EPS) {
    return [a0[0] + t * dax, a0[1] + t * day];
  }
  return null;
}

function sampleLoopSegmentPolyline(
  seg: LoopSegment,
  nextStart: Pt2,
): [number, number][] {
  const p0: [number, number] = [Number(seg.start[0]), Number(seg.start[1])];
  if (seg.kind === 'line') {
    const p1: [number, number] = seg.end
      ? [Number(seg.end[0]), Number(seg.end[1])]
      : [nextStart[0], nextStart[1]];
    return [p0, p1];
  }
  if (seg.kind === 'arc') {
    const p1: [number, number] = seg.end
      ? [Number(seg.end[0]), Number(seg.end[1])]
      : [nextStart[0], nextStart[1]];
    const cx = Number(seg.center[0]);
    const cy = Number(seg.center[1]);
    const r = Math.hypot(p0[0] - cx, p0[1] - cy);
    if (!(r > 1e-9)) return [p0, p1];
    const a0 = Math.atan2(p0[1] - cy, p0[0] - cx);
    const a1 = Math.atan2(p1[1] - cy, p1[0] - cx);
    let sweep = a1 - a0;
    if (seg.direction === 'ccw') {
      while (sweep <= 1e-9) sweep += 2 * Math.PI;
    } else {
      while (sweep >= -1e-9) sweep -= 2 * Math.PI;
    }
    const pts: [number, number][] = [];
    for (let k = 0; k <= CURVE_SAMPLE_STEPS; k++) {
      const ang = a0 + (sweep * k) / CURVE_SAMPLE_STEPS;
      pts.push([cx + r * Math.cos(ang), cy + r * Math.sin(ang)]);
    }
    return pts;
  }
  // NURBS / cubic Bezier segment
  const cps = seg.controlPoints.map((cp) => [Number(cp[0]), Number(cp[1]), 0] as [number, number, number]);
  const weights = seg.weights && seg.weights.length === cps.length
    ? [...seg.weights]
    : new Array<number>(cps.length).fill(1);
  const curve = {
    kind: 'curve' as const,
    id: 'loop_diag',
    degree: seg.degree,
    knots: [...seg.knots],
    controlPoints: cps,
    weights,
  };
  const u0 = seg.knots[seg.degree] ?? 0;
  const u1 = seg.knots[seg.controlPoints.length] ?? 1;
  const pts: [number, number][] = [];
  for (let k = 0; k <= CURVE_SAMPLE_STEPS; k++) {
    const p = evaluateCurve(curve, u0 + ((u1 - u0) * k) / CURVE_SAMPLE_STEPS);
    pts.push([p[0], p[1]]);
  }
  return pts;
}

function validateClosedPolyline(
  sketchId: string,
  opName: string,
  loopLabel: string,
  segPolys: readonly (readonly Pt2[])[],
): void {
  const flatPts: Pt2[] = [];
  for (let i = 0; i < segPolys.length; i++) {
    const poly = segPolys[i];
    for (let k = 0; k + 1 < poly.length; k++) {
      flatPts.push(poly[k]);
    }
  }
  if (flatPts.length < 3) {
    const [cx, cy] = centroid2D(flatPts);
    throw new Error(
      `Sketch "${sketchId}" has a zero-area degenerate ${loopLabel} (area 0.0000 mm²) near (${fmtCoord(cx)}, ${fmtCoord(cy)}) mm ` +
        `(required for ${opName}; ensure vertices are non-collinear and enclose positive area)`,
    );
  }

  // 1. Self-intersection check across non-adjacent segments (and interior crossings between sampled chords).
  const segCount = segPolys.length;
  for (let i = 0; i < segCount; i++) {
    const pa = segPolys[i];
    for (let j = i + 1; j < segCount; j++) {
      const isAdjacent = j === i + 1 || (i === 0 && j === segCount - 1);
      const pb = segPolys[j];
      for (let ia = 0; ia + 1 < pa.length; ia++) {
        for (let ib = 0; ib + 1 < pb.length; ib++) {
          // Skip the shared corner vertex of adjacent segments while still catching fold-back crossings on curved segments.
          if (isAdjacent) {
            if (j === i + 1 && ia === pa.length - 2 && ib === 0) continue;
            if (i === 0 && j === segCount - 1 && ia === 0 && ib === pb.length - 2) continue;
          }
          const hit = segment2DInteriorCrossing(pa[ia], pa[ia + 1], pb[ib], pb[ib + 1]);
          if (hit) {
            throw new Error(
              `Sketch "${sketchId}" has self-intersecting ${loopLabel} segments (${i} and ${j}) crossing at (${fmtCoord(hit[0])}, ${fmtCoord(hit[1])}) mm ` +
                `(required for ${opName}; reorder vertices or split into non-overlapping regions)`,
            );
          }
        }
      }
    }
  }

  // 2. Signed area check (catches collinear / collapsed zero-area loops).
  const area = Math.abs(signedArea2D(flatPts));
  if (!(area > AREA_DEGENERATE_EPS)) {
    const [cx, cy] = centroid2D(flatPts);
    throw new Error(
      `Sketch "${sketchId}" has a zero-area degenerate ${loopLabel} (area ${area.toFixed(4)} mm²) near (${fmtCoord(cx)}, ${fmtCoord(cy)}) mm ` +
        `(required for ${opName}; ensure vertices are non-collinear and enclose positive area)`,
    );
  }
}

function extractOpenEndpoints2D(sk: SketchRecord): { readonly start: Pt2; readonly end: Pt2 } | null {
  const node: SketchNode = sk.profileNode;
  if (node.profile === 'polygon' && node.points.length >= 2) {
    const p0 = node.points[0];
    const p1 = node.points[node.points.length - 1];
    return {
      start: [Number(p0[0]), Number(p0[1])],
      end: [Number(p1[0]), Number(p1[1])],
    };
  }
  if (node.profile === 'loop' && node.segments.length >= 1) {
    const first = node.segments[0];
    const last = node.segments[node.segments.length - 1];
    const start: Pt2 = [Number(first.start[0]), Number(first.start[1])];
    let end: Pt2 = [Number(last.start[0]), Number(last.start[1])];
    if (last.kind === 'line' && last.end) {
      end = [Number(last.end[0]), Number(last.end[1])];
    } else if (last.kind === 'arc' && last.end) {
      end = [Number(last.end[0]), Number(last.end[1])];
    } else if (last.kind === 'nurbs' && last.controlPoints.length > 0) {
      const cp = last.controlPoints[last.controlPoints.length - 1];
      end = [Number(cp[0]), Number(cp[1])];
    }
    return { start, end };
  }
  if (sk.splinePoints && sk.splinePoints.length >= 2) {
    return {
      start: sk.splinePoints[0],
      end: sk.splinePoints[sk.splinePoints.length - 1],
    };
  }
  return null;
}

/**
 * If `sk` is a non-smooth `path [[...]]` sketch whose start and end points coincide within
 * `1e-6` mm (in both 2D and 3D when `pathPoints3D` is present), return a closed `SketchRecord`
 * suitable for `revolve`. Returns `null` for genuinely open paths, splines, smooth paths, and
 * curve paths.
 *
 * Degenerate closed paths (e.g. `[[0,0],[5,0],[0,0]]`, leaving fewer than 3 vertices) are still
 * returned as closed polygon sketches so `validateClosedSketchProfileForSolidOp` reports the
 * zero-area degenerate diagnostic instead of a misleading open-path error.
 */
export function resolveClosedPathSketchForRevolve(sk: SketchRecord): SketchRecord | null {
  if (!sk.isPath || sk.splinePoints || sk.pathSmooth) return null;
  const node = sk.profileNode;
  if (node.profile !== 'polygon' || node.points.length < 2) return null;
  const p0 = node.points[0];
  const pLast = node.points[node.points.length - 1];
  const gap2D = Math.hypot(Number(pLast[0]) - Number(p0[0]), Number(pLast[1]) - Number(p0[1]));
  if (!Number.isFinite(gap2D) || gap2D > PATH_CLOSE_GAP_EPS) return null;
  if (sk.pathPoints3D && sk.pathPoints3D.length >= 2) {
    const q0 = sk.pathPoints3D[0];
    const qLast = sk.pathPoints3D[sk.pathPoints3D.length - 1];
    const gap3D = Math.hypot(qLast[0] - q0[0], qLast[1] - q0[1], qLast[2] - q0[2]);
    if (!Number.isFinite(gap3D) || gap3D > PATH_CLOSE_GAP_EPS) return null;
  }
  const closedPts: [number, number][] = node.points
    .slice(0, -1)
    .map((p) => [Number(p[0]), Number(p[1])]);
  const closedProfile =
    sk.pathCornerR !== undefined && closedPts.length >= 3
      ? buildRoundedPolygonFromPoints(closedPts, sk.pathCornerR, sk.plane)
      : { kind: 'sketch' as const, profile: 'polygon' as const, points: closedPts, plane: sk.plane };
  return {
    ...sk,
    isPath: false,
    profileNode: closedProfile,
  };
}

/**
 * Formats a coordinate-rich refusal message when an open-path sketch is passed to an operation
 * requiring a closed profile (`extrude`, `revolve`, `loft`). Preserves the canonical
 * `Cannot <op> open path sketch "<id>"` prefix for backward-compatible diagnostic matching.
 */
export function formatOpenSketchProfileError(
  opName: 'extrude' | 'revolve' | 'loft',
  sketchId: string,
  sk: SketchRecord,
): string {
  const endpoints = extractOpenEndpoints2D(sk);
  if (!endpoints) {
    return `Cannot ${opName} open path sketch "${sketchId}"`;
  }
  const gapMm = Math.hypot(
    endpoints.end[0] - endpoints.start[0],
    endpoints.end[1] - endpoints.start[1],
  );
  const isPathPolygon = sk.profileNode.profile === 'polygon' && sk.isPath === true;
  const closeHint = isPathPolygon
    ? 'use polygon [[...]] (or repeat the first point at the end of path [[...]] to close the loop), or use sweep / thin_extrude for open paths'
    : 'add "close" or connect endpoints to form a closed loop, or use sweep / thin_extrude for open paths';
  return (
    `Cannot ${opName} open path sketch "${sketchId}": open endpoints at ` +
    `(${fmtCoord(endpoints.start[0])}, ${fmtCoord(endpoints.start[1])}) and ` +
    `(${fmtCoord(endpoints.end[0])}, ${fmtCoord(endpoints.end[1])}) mm ` +
    `(gap ${gapMm.toFixed(3)} mm; ${closeHint})`
  );
}

/**
 * Validates closed polygon/loop sketches before `extrude`, `revolve`, or `loft`, surfacing
 * self-intersections and zero-area degenerate loops with exact 2D `(u, v)` coordinates.
 * Leaves valid open-path sketches for `sweep` / `thin_extrude` completely untouched.
 */
export function validateClosedSketchProfileForSolidOp(
  sketchId: string,
  sk: SketchRecord,
  opName: 'extrude' | 'revolve' | 'loft',
): void {
  const node: SketchNode = sk.profileNode;
  if (node.profile === 'polygon') {
    if (node.closed === false) return;
    const pts: Pt2[] = node.points.map((p) => [Number(p[0]), Number(p[1])] as const);
    const segPolys: Pt2[][] = [];
    for (let i = 0; i < pts.length; i++) {
      segPolys.push([pts[i], pts[(i + 1) % pts.length]]);
    }
    validateClosedPolyline(sketchId, opName, 'outer loop', segPolys);
    if (node.holes) {
      for (let hi = 0; hi < node.holes.length; hi++) {
        validateLoopSegments(sketchId, opName, `hole ${hi + 1}`, node.holes[hi]);
      }
    }
    return;
  }

  if (node.profile === 'loop') {
    if (node.closed === false) return;
    validateLoopSegments(sketchId, opName, 'outer loop', node.segments);
    if (node.regions) {
      for (let ri = 0; ri < node.regions.length; ri++) {
        validateLoopSegments(sketchId, opName, `region ${ri + 1}`, node.regions[ri]);
      }
    }
    if (node.holes) {
      for (let hi = 0; hi < node.holes.length; hi++) {
        validateLoopSegments(sketchId, opName, `hole ${hi + 1}`, node.holes[hi]);
      }
    }
  }
}

function validateLoopSegments(
  sketchId: string,
  opName: string,
  loopLabel: string,
  segments: readonly LoopSegment[],
): void {
  if (segments.length === 0) {
    throw new Error(
      `Sketch "${sketchId}" has a zero-area degenerate ${loopLabel} (area 0.0000 mm²) near (0.000, 0.000) mm ` +
        `(required for ${opName}; ensure vertices are non-collinear and enclose positive area)`,
    );
  }
  const segPolys: [number, number][][] = [];
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const next = segments[(i + 1) % segments.length];
    const nextStart: Pt2 = [Number(next.start[0]), Number(next.start[1])];
    segPolys.push(sampleLoopSegmentPolyline(seg, nextStart));
  }
  validateClosedPolyline(sketchId, opName, loopLabel, segPolys);
}
