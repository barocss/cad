// Exact analytic segment-by-segment Open-Path Stroke Outlining (`outlineStrokeToClosedProfile`) (#3563).
// - Straight lines offset along exact perpendicular normals.
// - Circular arcs (`|bulge| > 1e-4`) offset via `arcOf` to exact concentric arcs (`R + halfW`, `max(0.1, R - halfW)`)
//   preserving exact `+bulge` forward and `-bulge` reversed (e.g. 1 open arc + round caps -> exact 4 vertices & 4 arcs!).
// - Open Bézier curves convert via G1 circular biarcs first, then offset analytically with zero straight faceting.
import { wellFormedBezierSegment } from './bezier';
import { fitCubicBezierToBiarcSegments } from './cubicBezierMath';
import { arcOf, type P2 } from './profile';
import type { SketchPolygon } from './shapeBounds2d';
import type { SketchShape } from './types';

const EPS = 1e-9;
const TWO_PI = Math.PI * 2;
const MIN_ARC_OFFSET_RADIUS_MM = 0.1;
const MAX_MITER_RATIO = 4;

export type StrokeCapStyle = 'round' | 'flat';
export type StrokeJoinStyle = 'round' | 'miter';

export interface OutlineStrokeOptions {
  /** Total stroke width in mm (default: 2.0, minimum: 0.2). */
  readonly thicknessMm?: number;
  /** Endcap style (`'round'` semicircles or `'flat'` butt caps; default: `'round'`). */
  readonly cap?: StrokeCapStyle;
  /** Corner join style (`'round'` circular join arcs or `'miter'`; default: `'round'`). */
  readonly join?: StrokeJoinStyle;
  /** Maximum biarc deviation in mm when outlining open cubic/quadratic Béziers (default: 0.05). */
  readonly bezierToleranceMm?: number;
}

export interface OutlineStrokeResult {
  readonly ok: true;
  readonly shape: SketchPolygon;
  readonly areaMm2: number;
  readonly perimeterMm: number;
}

export type OutlineStrokeOutcome =
  | OutlineStrokeResult
  | { readonly ok: false; readonly reason: string };

interface AnalyticCenterSeg {
  readonly a: P2;
  readonly b: P2;
  readonly bulge: number;
}

interface OffsetAnalyticSeg {
  readonly a: P2;
  readonly b: P2;
  readonly bulge: number;
  readonly dirA: P2;
  readonly dirB: P2;
  readonly leftNormalA: P2;
  readonly leftNormalB: P2;
  readonly lA: P2;
  readonly lB: P2;
  readonly rA: P2;
  readonly rB: P2;
}

function cleanZero(v: number): number {
  return Object.is(v, -0) ? 0 : v;
}

function dist2(a: readonly [number, number], b: readonly [number, number]): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

function cross2(a: readonly [number, number], b: readonly [number, number]): number {
  return a[0] * b[1] - a[1] * b[0];
}

function dot2(a: readonly [number, number], b: readonly [number, number]): number {
  return a[0] * b[0] + a[1] * b[1];
}

function intersectLines(a0: P2, dirA: P2, b0: P2, dirB: P2): P2 | null {
  const denom = cross2(dirA, dirB);
  if (Math.abs(denom) < 1e-8) return null;
  const dx = b0[0] - a0[0];
  const dy = b0[1] - a0[1];
  const t = (dx * dirB[1] - dy * dirB[0]) / denom;
  if (!Number.isFinite(t)) return null;
  return [a0[0] + dirA[0] * t, a0[1] + dirA[1] * t];
}

/** Extract exact analytic line + circular-arc centerline segments from an open `SketchShape`. */
function extractOpenAnalyticSegments(shape: SketchShape, bezierTolMm: number): AnalyticCenterSeg[] | null {
  const out: AnalyticCenterSeg[] = [];

  if (shape.kind === 'polygon' && !shape.closed && shape.points.length >= 2) {
    const n = shape.points.length;
    for (let i = 0; i < n - 1; i++) {
      const a: P2 = [shape.points[i][0], shape.points[i][1]];
      const b: P2 = [shape.points[i + 1][0], shape.points[i + 1][1]];
      if (dist2(a, b) < 1e-6) continue;
      const bez = shape.beziers?.[i];
      if (bez && wellFormedBezierSegment(bez)) {
        const biarcs = fitCubicBezierToBiarcSegments(a, bez.cp1, bez.cp2, b, bezierTolMm);
        for (let k = 0; k < biarcs.length; k++) {
          if (dist2(biarcs[k].start, biarcs[k].end) >= 1e-6) {
            out.push({ a: biarcs[k].start, b: biarcs[k].end, bulge: biarcs[k].bulge });
          }
        }
        continue;
      }
      const bulge = shape.bulges?.[i] ?? 0;
      out.push({ a, b, bulge: Math.abs(bulge) > 1e-4 ? bulge : 0 });
    }
    return out.length > 0 ? out : null;
  }

  if (shape.kind === 'bezier' && (shape.poles.length === 3 || shape.poles.length === 4)) {
    let p0: P2;
    let cp1: P2;
    let cp2: P2;
    let p3: P2;
    if (shape.poles.length === 4) {
      p0 = [shape.poles[0][0], shape.poles[0][1]];
      cp1 = [shape.poles[1][0], shape.poles[1][1]];
      cp2 = [shape.poles[2][0], shape.poles[2][1]];
      p3 = [shape.poles[3][0], shape.poles[3][1]];
    } else {
      // Exact degree elevation from quadratic [p0, q1, p2] to cubic [p0, cp1, cp2, p2]
      const q0 = shape.poles[0];
      const q1 = shape.poles[1];
      const q2 = shape.poles[2];
      p0 = [q0[0], q0[1]];
      cp1 = [(q0[0] + 2 * q1[0]) / 3, (q0[1] + 2 * q1[1]) / 3];
      cp2 = [(q2[0] + 2 * q1[0]) / 3, (q2[1] + 2 * q1[1]) / 3];
      p3 = [q2[0], q2[1]];
    }
    const biarcs = fitCubicBezierToBiarcSegments(p0, cp1, cp2, p3, bezierTolMm);
    for (let k = 0; k < biarcs.length; k++) {
      if (dist2(biarcs[k].start, biarcs[k].end) >= 1e-6) {
        out.push({ a: biarcs[k].start, b: biarcs[k].end, bulge: biarcs[k].bulge });
      }
    }
    return out.length > 0 ? out : null;
  }

  return null;
}

function buildOffsetAnalyticSegment(seg: AnalyticCenterSeg, halfW: number): OffsetAnalyticSeg | null {
  const { a, b, bulge } = seg;
  const chord = dist2(a, b);
  if (chord < 1e-6) return null;

  if (Math.abs(bulge) > 1e-4) {
    const arc = arcOf(a, b, bulge);
    if (Number.isFinite(arc.radius) && arc.radius > 1e-6) {
      const [cx, cy] = arc.center;
      const r = arc.radius;
      const a0 = arc.start;
      const a1 = arc.start + arc.sweep;
      const sign = arc.sweep >= 0 ? 1 : -1;

      const rHat0: P2 = [Math.cos(a0), Math.sin(a0)];
      const rHat1: P2 = [Math.cos(a1), Math.sin(a1)];
      const dirA: P2 = [-Math.sin(a0) * sign, Math.cos(a0) * sign];
      const dirB: P2 = [-Math.sin(a1) * sign, Math.cos(a1) * sign];
      const leftNormalA: P2 = [-dirA[1], dirA[0]];
      const leftNormalB: P2 = [-dirB[1], dirB[0]];

      // For CCW arc (sign > 0): left normal points inward (-rHat) => R_left = max(0.1, R - halfW), R_right = R + halfW.
      // For CW arc (sign < 0): left normal points outward (+rHat) => R_left = R + halfW, R_right = max(0.1, R - halfW).
      const rLeft = sign > 0 ? Math.max(MIN_ARC_OFFSET_RADIUS_MM, r - halfW) : r + halfW;
      const rRight = sign > 0 ? r + halfW : Math.max(MIN_ARC_OFFSET_RADIUS_MM, r - halfW);

      return {
        a,
        b,
        bulge,
        dirA,
        dirB,
        leftNormalA,
        leftNormalB,
        lA: [cx + rHat0[0] * rLeft, cy + rHat0[1] * rLeft],
        lB: [cx + rHat1[0] * rLeft, cy + rHat1[1] * rLeft],
        rA: [cx + rHat0[0] * rRight, cy + rHat0[1] * rRight],
        rB: [cx + rHat1[0] * rRight, cy + rHat1[1] * rRight],
      };
    }
  }

  const dir: P2 = [(b[0] - a[0]) / chord, (b[1] - a[1]) / chord];
  const leftNormal: P2 = [-dir[1], dir[0]];
  return {
    a,
    b,
    bulge: 0,
    dirA: dir,
    dirB: dir,
    leftNormalA: leftNormal,
    leftNormalB: leftNormal,
    lA: [a[0] + leftNormal[0] * halfW, a[1] + leftNormal[1] * halfW],
    lB: [b[0] + leftNormal[0] * halfW, b[1] + leftNormal[1] * halfW],
    rA: [a[0] - leftNormal[0] * halfW, a[1] - leftNormal[1] * halfW],
    rB: [b[0] - leftNormal[0] * halfW, b[1] - leftNormal[1] * halfW],
  };
}

/** Exact circular join bulge centered at `pivot` from `fromPt` to `toPt` in `direction` (`+1` CCW, `-1` CW). */
function exactJoinBulge(pivot: P2, fromPt: P2, toPt: P2, direction: 1 | -1): number {
  const a1 = Math.atan2(fromPt[1] - pivot[1], fromPt[0] - pivot[0]);
  const a2 = Math.atan2(toPt[1] - pivot[1], toPt[0] - pivot[0]);
  const sweep =
    direction > 0
      ? (((a2 - a1) % TWO_PI) + TWO_PI) % TWO_PI
      : -((((a1 - a2) % TWO_PI) + TWO_PI) % TWO_PI);
  if (!Number.isFinite(sweep) || Math.abs(sweep) < 1e-6) return 0;
  return Math.tan(sweep * 0.25);
}

/** Exact analytical signed area of a closed polygon with circular arc bulges. */
function exactBulgedPolygonArea(points: readonly P2[], bulges: readonly number[]): number {
  const n = points.length;
  let polyArea2 = 0;
  let arcArea = 0;
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    polyArea2 += a[0] * b[1] - b[0] * a[1];
    const bulge = bulges[i] ?? 0;
    if (Math.abs(bulge) > 1e-6) {
      const arc = arcOf(a, b, bulge);
      if (Number.isFinite(arc.radius) && arc.radius > EPS) {
        arcArea += 0.5 * arc.radius * arc.radius * (arc.sweep - Math.sin(arc.sweep));
      }
    }
  }
  return Math.abs(polyArea2 * 0.5 + arcArea);
}

/** Exact analytical perimeter of a closed polygon with circular arc bulges. */
function exactBulgedPolygonPerimeter(points: readonly P2[], bulges: readonly number[]): number {
  const n = points.length;
  let total = 0;
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    const bulge = bulges[i] ?? 0;
    if (Math.abs(bulge) > 1e-6) {
      const arc = arcOf(a, b, bulge);
      total += Number.isFinite(arc.radius) && arc.radius > EPS ? arc.radius * Math.abs(arc.sweep) : dist2(a, b);
    } else {
      total += dist2(a, b);
    }
  }
  return total;
}

/**
 * Convert an open 2D sketch path (`Line`, `Arc`, `Polyline`, or `Bezier`) into an exact analytic
 * watertight closed wall profile (`Polygon`) ready for 3D Extrude:
 * - Single open circular arc (`bulge = b`) + round caps -> exact 4 vertices & 4 concentric/semicircular arcs
 *   (`bulges: [b, 1, -b, 1]`) with ZERO straight-line faceting!
 * - Mixed line+arc chains preserve every arc bulge analytically and merge G1 tangent junctions cleanly.
 * - Open cubic/quadratic Bézier shapes fit smooth G1 biarcs first, then offset analytically.
 */
export function outlineStrokeToClosedProfile(
  shape: SketchShape,
  opts: OutlineStrokeOptions = {},
): OutlineStrokeOutcome {
  const thickness = opts.thicknessMm ?? 2.0;
  if (!Number.isFinite(thickness) || thickness < 0.2) {
    return { ok: false, reason: 'Stroke thickness must be >= 0.2 mm.' };
  }
  const cap: StrokeCapStyle = opts.cap ?? 'round';
  const join: StrokeJoinStyle = opts.join ?? 'round';
  const bezierTol = opts.bezierToleranceMm ?? 0.05;
  const halfW = thickness * 0.5;

  const centerSegs = extractOpenAnalyticSegments(shape, bezierTol);
  if (!centerSegs || centerSegs.length === 0) {
    return { ok: false, reason: 'Outline Stroke requires an open path (Line, Arc, Polyline, or Bézier).' };
  }

  const segs: OffsetAnalyticSeg[] = [];
  for (let i = 0; i < centerSegs.length; i++) {
    const off = buildOffsetAnalyticSegment(centerSegs[i], halfW);
    if (off) segs.push(off);
  }
  if (segs.length === 0) {
    return { ok: false, reason: 'Open path length is too short to outline.' };
  }

  const leftPts: P2[] = [segs[0].lA];
  const leftBulges: number[] = [];
  const rightPts: P2[] = [segs[0].rA];
  const rightBulges: number[] = [];

  for (let i = 0; i < segs.length - 1; i++) {
    const s1 = segs[i];
    const s2 = segs[i + 1];
    const pivot = s1.b;
    const turn = cross2(s1.dirB, s2.dirA); // > 0 left turn (right is outer), < 0 right turn (left is outer)
    const cosTurn = dot2(s1.dirB, s2.dirA);
    const isSmoothG1 = Math.abs(turn) < 1e-3 && cosTurn > 0.995;
    const bothLines = Math.abs(s1.bulge) <= 1e-4 && Math.abs(s2.bulge) <= 1e-4;

    // ---- Left offset side (traversed forward here, reversed when closing CCW contour) ----
    if (isSmoothG1) {
      leftBulges.push(s1.bulge);
      if (dist2(s1.lB, s2.lA) <= 1e-3) {
        leftPts.push(s2.lA);
      } else {
        leftPts.push(s1.lB);
        leftBulges.push(0);
        leftPts.push(s2.lA);
      }
    } else if (turn < 0) {
      // Left is outer (convex) side; forward traversal turns CW around pivot (reversed later to CCW!)
      if (join === 'round') {
        leftBulges.push(s1.bulge);
        leftPts.push(s1.lB);
        leftBulges.push(exactJoinBulge(pivot, s1.lB, s2.lA, -1));
        leftPts.push(s2.lA);
      } else {
        const hit = bothLines ? intersectLines(s1.lA, s1.dirA, s2.lA, s2.dirA) : null;
        if (hit && dist2(pivot, hit) <= halfW * MAX_MITER_RATIO) {
          leftBulges.push(0);
          leftPts.push(hit);
        } else {
          leftBulges.push(s1.bulge);
          leftPts.push(s1.lB);
          leftBulges.push(0);
          leftPts.push(s2.lA);
        }
      }
    } else {
      // Left is inner (concave) side
      if (bothLines) {
        const hit = intersectLines(s1.lA, s1.dirA, s2.lA, s2.dirA);
        const maxInnerDist = Math.min(dist2(s1.a, s1.b), dist2(s2.a, s2.b)) + halfW;
        leftBulges.push(0);
        if (hit && dist2(pivot, hit) <= maxInnerDist) {
          leftPts.push(hit);
        } else {
          leftPts.push([(s1.lB[0] + s2.lA[0]) * 0.5, (s1.lB[1] + s2.lA[1]) * 0.5]);
        }
      } else {
        leftBulges.push(s1.bulge);
        leftPts.push(s1.lB);
        if (dist2(s1.lB, s2.lA) > 1e-4) {
          leftBulges.push(0);
          leftPts.push(s2.lA);
        }
      }
    }

    // ---- Right offset side (traversed forward in final CCW contour) ----
    if (isSmoothG1) {
      rightBulges.push(s1.bulge);
      if (dist2(s1.rB, s2.rA) <= 1e-3) {
        rightPts.push(s2.rA);
      } else {
        rightPts.push(s1.rB);
        rightBulges.push(0);
        rightPts.push(s2.rA);
      }
    } else if (turn > 0) {
      // Right is outer (convex) side; forward traversal turns CCW around pivot
      if (join === 'round') {
        rightBulges.push(s1.bulge);
        rightPts.push(s1.rB);
        rightBulges.push(exactJoinBulge(pivot, s1.rB, s2.rA, 1));
        rightPts.push(s2.rA);
      } else {
        const hit = bothLines ? intersectLines(s1.rA, s1.dirA, s2.rA, s2.dirA) : null;
        if (hit && dist2(pivot, hit) <= halfW * MAX_MITER_RATIO) {
          rightBulges.push(0);
          rightPts.push(hit);
        } else {
          rightBulges.push(s1.bulge);
          rightPts.push(s1.rB);
          rightBulges.push(0);
          rightPts.push(s2.rA);
        }
      }
    } else {
      // Right is inner (concave) side
      if (bothLines) {
        const hit = intersectLines(s1.rA, s1.dirA, s2.rA, s2.dirA);
        const maxInnerDist = Math.min(dist2(s1.a, s1.b), dist2(s2.a, s2.b)) + halfW;
        rightBulges.push(0);
        if (hit && dist2(pivot, hit) <= maxInnerDist) {
          rightPts.push(hit);
        } else {
          rightPts.push([(s1.rB[0] + s2.rA[0]) * 0.5, (s1.rB[1] + s2.rA[1]) * 0.5]);
        }
      } else {
        rightBulges.push(s1.bulge);
        rightPts.push(s1.rB);
        if (dist2(s1.rB, s2.rA) > 1e-4) {
          rightBulges.push(0);
          rightPts.push(s2.rA);
        }
      }
    }
  }

  // Final segment endpoints with exact final bulge
  const lastSeg = segs[segs.length - 1];
  leftBulges.push(lastSeg.bulge);
  leftPts.push(lastSeg.lB);
  rightBulges.push(lastSeg.bulge);
  rightPts.push(lastSeg.rB);

  // Assemble exact closed CCW contour:
  // 1) Right side forward (r[0] -> r[last], preserving exact rightBulges)
  // 2) End cap (r[last] -> l[last], bulge = +1 if round, 0 if flat)
  // 3) Left side reversed (l[last] -> l[0], negating exact leftBulges)
  // 4) Start cap (l[0] -> r[0], bulge = +1 if round, 0 if flat)
  const ringPts: [number, number][] = [];
  const ringBulges: number[] = [];

  for (let i = 0; i < rightPts.length; i++) {
    ringPts.push([cleanZero(rightPts[i][0]), cleanZero(rightPts[i][1])]);
    if (i < rightBulges.length) {
      ringBulges.push(cleanZero(rightBulges[i]));
    }
  }
  ringBulges.push(cap === 'round' ? 1 : 0);

  for (let i = leftPts.length - 1; i >= 0; i--) {
    ringPts.push([cleanZero(leftPts[i][0]), cleanZero(leftPts[i][1])]);
    if (i > 0) {
      ringBulges.push(cleanZero(-(leftBulges[i - 1] ?? 0)));
    }
  }
  ringBulges.push(cap === 'round' ? 1 : 0);

  // Drop only strictly zero-length degenerate straight segments
  const cleanPts: [number, number][] = [];
  const cleanBulges: number[] = [];
  for (let i = 0; i < ringPts.length; i++) {
    const a = ringPts[i];
    const b = ringPts[(i + 1) % ringPts.length];
    const bulge = ringBulges[i] ?? 0;
    if (dist2(a, b) < 1e-5 && Math.abs(bulge) < 1e-5) continue;
    cleanPts.push(a);
    cleanBulges.push(cleanZero(bulge));
  }

  if (cleanPts.length < 3) {
    return { ok: false, reason: 'Resulting outline collapsed to fewer than 3 vertices.' };
  }

  const areaMm2 = exactBulgedPolygonArea(cleanPts, cleanBulges);
  if (!(areaMm2 > 1e-4)) {
    return { ok: false, reason: 'Resulting outline has zero area.' };
  }
  const perimeterMm = exactBulgedPolygonPerimeter(cleanPts, cleanBulges);

  return {
    ok: true,
    shape: {
      kind: 'polygon',
      points: cleanPts,
      bulges: cleanBulges,
      closed: true,
      pending: false,
      ...(shape.construction ? { construction: true } : {}),
    },
    areaMm2,
    perimeterMm,
  };
}
