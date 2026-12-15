// Automatic 3D Planar Closed-Loop Profile Extraction (#3895).
//
// Discovers all elementary coplanar closed loops formed by 3D sketch curves (or mixed 2D planar
// sketch curves + 3D curves, e.g., a base rectangle plus 3D apex edges forming 4 sloped triangular
// pyramid faces), computes a canonical orthonormal `SketchPlane` for each loop, and extracts:
// - Ready-to-use 2D `SketchNode` (`profile: 'loop'`, `plane`, `segments`, `holes`, `sideTags`) for Extrude/Revolve/Loft
// - Exact 3D `@barocss/cad` NURBS `boundaryCurves: Curve[]` for `surface-patch` / `patchSurface`
// - Persistent canonical region ID (`loop3d[id1,id2,...]`) invariant across save/reopen and parameter edits.
import {
  evaluateNurbs2,
  extractMinimalCurveRegions,
  regionMoments,
  restrictNurbs2Interval,
  reverseNurbs2,
  segEnd,
  segStart,
  type Curve,
  type CurveRegion2,
  type CurveSegment2,
  type NurbsCurve2,
  type Point,
} from '@barocss/cad';
import type {
  LoopSegment as DocLoopSegment,
  Sketch3DEntity,
  Sketch3DPointEntity,
  SketchNode,
} from '../doc/types';
import type { Vec3 } from '../engine/mesh';
import { cross, dot, len, sub, unit } from '../engine/vec3';
import { bezierPolesToCurveSegment, sketchShapesToCurveSegments } from './autoRegions';
import { toLocal, toWorld, type SketchPlane } from './plane';
import type { LoopSegment, P2 } from './profile';
import type { SketchShape } from './types';

export interface MixedSketch2DSource {
  readonly sketchId?: string;
  readonly plane: SketchPlane;
  readonly shapes: readonly SketchShape[];
}

export interface ExtractPlanarLoops3DInput {
  readonly entities3d?: readonly Sketch3DEntity[];
  readonly sketches2d?: readonly MixedSketch2DSource[];
}

export interface ExtractPlanarLoops3DOptions {
  /** Endpoint welding & coplanarity distance tolerance in mm (default: `1e-4`). */
  readonly tolerance?: number;
  /** Minimum enclosed area in mm² to emit a loop (default: `1e-4`). */
  readonly minAreaMM2?: number;
}

export interface ExtractedPlanarLoop3D {
  /** Persistent canonical region ID derived from sorted unique source curve IDs (e.g. `loop3d[e1,s1,s2]`). */
  readonly id: string;
  /** Sorted unique originating 2D/3D curve IDs bounding this planar loop. */
  readonly sourceEntityIds: readonly string[];
  /** Canonical orthonormal 3D sketch plane containing this loop. */
  readonly plane: SketchPlane;
  /** Exact enclosed area in mm². */
  readonly area: number;
  /** Exact area centroid in `plane` 2D coordinates. */
  readonly centroid2D: P2;
  /** Exact area centroid in world 3D coordinates. */
  readonly centroid3D: Vec3;
  /** Closed CCW outer boundary loop in `plane` 2D coordinates. */
  readonly outer: LoopSegment[];
  /** Per-segment source entity tags aligned 1-to-1 with `outer`. */
  readonly outerSideTags: readonly string[];
  /** Closed CW interior hole loops in `plane` 2D coordinates, if any. */
  readonly holes: LoopSegment[][];
  /** Per-hole source entity tags aligned 1-to-1 with `holes`. */
  readonly holeSideTags: readonly (readonly string[])[];
  /** Ready-to-use `SketchNode` directly consumable by `Extrude`, `Revolve`, and `Loft`. */
  readonly sketchNode: SketchNode;
  /** Exact 3D world-space NURBS boundary curves directly consumable by `surface-patch`. */
  readonly boundaryCurves: readonly Curve[];
}

interface Curve3DRecord {
  readonly id: string;
  readonly kind: 'line' | 'arc' | 'spline';
  readonly start: Vec3;
  readonly end: Vec3;
  /** Additional interior points used for coplanarity testing & plane fitting (`through` for arc, poles for spline). */
  readonly interior: readonly Vec3[];
}

interface CandidatePlane3D {
  readonly origin: Vec3;
  readonly normal: Vec3;
  readonly d: number;
}

const TAU = Math.PI * 2;

function cleanZero(n: number): number {
  return Math.abs(n) < 1e-12 ? 0 : n;
}

function canonicalNormalOrientation(nRaw: Vec3): Vec3 {
  const n = unit(nRaw);
  // Deterministic hemisphere sign: prefer +Z, then +Y, then +X.
  const flip =
    Math.abs(n[2]) > 1e-6 ? n[2] < 0
      : Math.abs(n[1]) > 1e-6 ? n[1] < 0
        : n[0] < 0;
  const s = flip ? -1 : 1;
  return [cleanZero(n[0] * s), cleanZero(n[1] * s), cleanZero(n[2] * s)];
}

function buildCanonicalPlaneFrame(normalRaw: Vec3, points: readonly Vec3[]): SketchPlane {
  const normal = canonicalNormalOrientation(normalRaw);
  // Canonical origin = projection of world origin onto plane (matches `planeOfFace` stability across edits!)
  const avgD = points.reduce((acc, p) => acc + dot(p, normal), 0) / Math.max(1, points.length);
  const origin: Vec3 = [
    cleanZero(normal[0] * avgD),
    cleanZero(normal[1] * avgD),
    cleanZero(normal[2] * avgD),
  ];

  // Canonical xAxis matching `planeOfFace`: horizontal planes keep world +X; tilted planes run X horizontally.
  let xAxis: Vec3;
  if (Math.abs(Math.abs(normal[2]) - 1) <= 1e-7) {
    xAxis = [1, 0, 0];
  } else {
    const h = Math.hypot(normal[0], normal[1]);
    xAxis = [cleanZero(-normal[1] / h), cleanZero(normal[0] / h), 0];
  }
  return { origin, normal, xAxis };
}

function circumcircle2D(a: P2, b: P2, c: P2): { center: P2; r: number; t0: number; sweep: number } | null {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) <= 1e-12) return null;
  const a2 = a[0] * a[0] + a[1] * a[1];
  const b2 = b[0] * b[0] + b[1] * b[1];
  const c2 = c[0] * c[0] + c[1] * c[1];
  const ux = (a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d;
  const uy = (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d;
  const r = Math.hypot(a[0] - ux, a[1] - uy);
  if (!Number.isFinite(r) || r <= 1e-9) return null;
  const angA = Math.atan2(a[1] - uy, a[0] - ux);
  const angB = Math.atan2(b[1] - uy, b[0] - ux);
  const angC = Math.atan2(c[1] - uy, c[0] - ux);
  const normAngle = (x: number): number => {
    let v = x % TAU;
    if (v < 0) v += TAU;
    return v;
  };
  const ccwAB = normAngle(angB - angA);
  const ccwAC = normAngle(angC - angA);
  const sweep = ccwAB <= ccwAC ? ccwAC : ccwAC - TAU;
  return { center: [ux, uy], r, t0: angA, sweep };
}

function sanitizeSideTag(raw: string, used: Set<string>, fallbackIndex: number): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_-]/g, '_').replace(/^_+/, '') || `e${fallbackIndex + 1}`;
  const base = cleaned.slice(0, 28);
  let candidate = base;
  let suffix = 2;
  while (used.has(candidate)) {
    const suf = `_${suffix++}`;
    candidate = `${base.slice(0, 32 - suf.length)}${suf}`;
  }
  used.add(candidate);
  return candidate;
}

function orientedNurbsChunks(seg: Extract<CurveSegment2, { kind: 'curve' }>): NurbsCurve2[] {
  if (!seg.nurbs) return [];
  const forward = seg.t1 >= seg.t0;
  const uLo = forward ? seg.t0 : seg.t1;
  const uHi = forward ? seg.t1 : seg.t0;
  const chunks = restrictNurbs2Interval(seg.nurbs, uLo, uHi, 16);
  const ordered = forward ? chunks : [...chunks].reverse().map(c => reverseNurbs2(c));
  if (ordered.length === 0 || !ordered.every(c => c.controlPoints.length <= 16 && c.degree >= 1 && c.degree <= 5)) {
    return [];
  }
  const sPt = segStart(seg);
  const ePt = segEnd(seg);
  return ordered.map((c, ci) => {
    const isFirst = ci === 0;
    const isLast = ci === ordered.length - 1;
    const cps: Array<readonly [number, number]> = c.controlPoints.map((p, k) =>
      isFirst && k === 0
        ? [sPt[0], sPt[1]] as const
        : isLast && k === c.controlPoints.length - 1
          ? [ePt[0], ePt[1]] as const
          : [p[0], p[1]] as const,
    );
    return {
      degree: c.degree,
      knots: [...c.knots],
      controlPoints: cps,
      weights: [...(c.weights ?? cps.map(() => 1))],
    };
  });
}

function loopSegmentsFromCurveRing(
  ring: readonly CurveSegment2[],
  usedTags: Set<string>,
): { segments: LoopSegment[]; tags: string[] } {
  const segments: LoopSegment[] = [];
  const tags: string[] = [];
  for (let i = 0; i < ring.length; i++) {
    const seg = ring[i];
    const start = segStart(seg);
    const rawTag = seg.tag ?? `e${i + 1}`;
    if (seg.kind === 'arc') {
      segments.push({
        kind: 'arc',
        start: [start[0], start[1]],
        center: [seg.c[0], seg.c[1]],
        direction: seg.sweep >= 0 ? 'ccw' : 'cw',
      });
      tags.push(sanitizeSideTag(rawTag, usedTags, i));
    } else if (seg.kind === 'curve' && seg.nurbs) {
      const chunks = orientedNurbsChunks(seg);
      if (chunks.length > 0) {
        for (const c of chunks) {
          const cps: P2[] = c.controlPoints.map(p => [p[0], p[1]]);
          segments.push({
            kind: 'nurbs',
            start: [cps[0][0], cps[0][1]],
            degree: c.degree,
            knots: [...c.knots],
            controlPoints: cps,
            weights: [...(c.weights ?? cps.map(() => 1))],
          });
          tags.push(sanitizeSideTag(rawTag, usedTags, i));
        }
      } else {
        segments.push({ kind: 'line', start: [start[0], start[1]] });
        tags.push(sanitizeSideTag(rawTag, usedTags, i));
      }
    } else {
      segments.push({ kind: 'line', start: [start[0], start[1]] });
      tags.push(sanitizeSideTag(rawTag, usedTags, i));
    }
  }
  return { segments, tags };
}

function lineCurve3D(id: string, a: Vec3, b: Vec3): Curve {
  return {
    kind: 'curve',
    id,
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [[a[0], a[1], a[2]] as Point, [b[0], b[1], b[2]] as Point],
    weights: [1, 1],
  };
}

function arcCurve3D(id: string, plane: SketchPlane, seg: Extract<CurveSegment2, { kind: 'arc' }>): Curve {
  // Exact rational quadratic NURBS circular arc (split if |sweep| > π/2 for exactness).
  const totalSweep = seg.sweep;
  const spans = Math.max(1, Math.ceil(Math.abs(totalSweep) / (Math.PI / 2)));
  const dTheta = totalSweep / spans;
  const wMid = Math.cos(dTheta / 2);
  const controlPoints: Point[] = [];
  const weights: number[] = [];
  const knots: number[] = [0, 0, 0];

  const ptAt = (theta: number): Point => {
    const u = seg.c[0] + seg.r * Math.cos(theta);
    const v = seg.c[1] + seg.r * Math.sin(theta);
    const w = toWorld(plane, [u, v]);
    return [w[0], w[1], w[2]];
  };

  controlPoints.push(ptAt(seg.t0));
  weights.push(1);
  for (let i = 0; i < spans; i++) {
    const tA = seg.t0 + i * dTheta;
    const tMid = tA + 0.5 * dTheta;
    const tB = seg.t0 + (i + 1) * dTheta;
    const rMid = seg.r / wMid;
    const midWorld = toWorld(plane, [seg.c[0] + rMid * Math.cos(tMid), seg.c[1] + rMid * Math.sin(tMid)]);
    controlPoints.push([midWorld[0], midWorld[1], midWorld[2]]);
    weights.push(wMid);
    controlPoints.push(ptAt(tB));
    weights.push(1);
    const knotVal = (i + 1) / spans;
    knots.push(knotVal, knotVal);
  }
  knots.push(1);
  return { kind: 'curve', id, degree: 2, knots, controlPoints, weights };
}

function ringToWorldCurves3D(plane: SketchPlane, ring: readonly CurveSegment2[], idPrefix: string): Curve[] {
  const curves: Curve[] = [];
  const usedIds = new Set<string>();
  const cleanPrefix = idPrefix.replace(/[^A-Za-z0-9_-]/g, '_').replace(/^_+/, '').slice(0, 16) || 'loop3d';
  for (let i = 0; i < ring.length; i++) {
    const seg = ring[i];
    const cid = sanitizeSideTag(`${cleanPrefix}_${seg.tag ?? `c${i}`}`, usedIds, i);
    if (seg.kind === 'arc') {
      curves.push(arcCurve3D(cid, plane, seg));
    } else if (seg.kind === 'curve' && seg.nurbs) {
      const chunks = orientedNurbsChunks(seg);
      if (chunks.length > 0) {
        for (let ci = 0; ci < chunks.length; ci++) {
          const c = chunks[ci];
          const chunkId = ci === 0 ? cid : sanitizeSideTag(`${cleanPrefix}_${seg.tag ?? `c${i}`}`, usedIds, i);
          curves.push({
            kind: 'curve',
            id: chunkId,
            degree: c.degree,
            knots: [...c.knots],
            controlPoints: c.controlPoints.map(p => {
              const w = toWorld(plane, [p[0], p[1]]);
              return [w[0], w[1], w[2]] as Point;
            }),
            weights: [...(c.weights ?? c.controlPoints.map(() => 1))],
          });
        }
      } else {
        const a = toWorld(plane, segStart(seg));
        const b = toWorld(plane, segEnd(seg));
        curves.push(lineCurve3D(cid, a, b));
      }
    } else {
      const a = toWorld(plane, segStart(seg));
      const b = toWorld(plane, segEnd(seg));
      curves.push(lineCurve3D(cid, a, b));
    }
  }
  return curves;
}

function collectCurves3D(input: ExtractPlanarLoops3DInput): Curve3DRecord[] {
  const out: Curve3DRecord[] = [];
  const pts3d = new Map<string, Sketch3DPointEntity>();
  for (const ent of input.entities3d ?? []) {
    if (ent.kind === 'point3d') {
      if (Number.isFinite(ent.at[0]) && Number.isFinite(ent.at[1]) && Number.isFinite(ent.at[2])) {
        pts3d.set(ent.id, ent);
      }
    }
  }

  for (const ent of input.entities3d ?? []) {
    if (ent.construction || ent.kind === 'point3d') continue;
    if (ent.kind === 'line3d') {
      const p0 = pts3d.get(ent.startPointId);
      const p1 = pts3d.get(ent.endPointId);
      if (!p0 || !p1) continue;
      if (len(sub(p1.at, p0.at)) <= 1e-9) continue;
      out.push({ id: ent.id, kind: 'line', start: [...p0.at], end: [...p1.at], interior: [] });
    } else if (ent.kind === 'arc3d') {
      const p0 = pts3d.get(ent.startPointId);
      const pm = pts3d.get(ent.throughPointId);
      const p1 = pts3d.get(ent.endPointId);
      if (!p0 || !pm || !p1) continue;
      out.push({ id: ent.id, kind: 'arc', start: [...p0.at], end: [...p1.at], interior: [[...pm.at]] });
    } else if (ent.kind === 'spline3d') {
      const poles: Vec3[] = [];
      let valid = true;
      for (const pid of ent.controlPointIds) {
        const pt = pts3d.get(pid);
        if (!pt) { valid = false; break; }
        poles.push([...pt.at]);
      }
      if (!valid || poles.length < 2) continue;
      out.push({
        id: ent.id,
        kind: poles.length >= 3 ? 'spline' : 'line',
        start: poles[0],
        end: poles[poles.length - 1],
        interior: poles.slice(1, -1),
      });
    }
  }

  // Lift non-construction 2D sketch curves onto their SketchPlane so mixed 2D+3D loops (e.g. pyramid) work seamlessly!
  for (let si = 0; si < (input.sketches2d ?? []).length; si++) {
    const src = input.sketches2d![si];
    const segs2d = sketchShapesToCurveSegments(src.shapes);
    for (let k = 0; k < segs2d.length; k++) {
      const seg = segs2d[k];
      const baseTag = seg.tag ?? `s2d_${si}_${k + 1}`;
      const id = src.sketchId ? `${src.sketchId}_${baseTag}` : baseTag;
      const pStart = toWorld(src.plane, segStart(seg));
      const pEnd = toWorld(src.plane, segEnd(seg));
      if (seg.kind === 'arc') {
        const midAngle = seg.t0 + 0.5 * seg.sweep;
        const pMid = toWorld(src.plane, [
          seg.c[0] + seg.r * Math.cos(midAngle),
          seg.c[1] + seg.r * Math.sin(midAngle),
        ]);
        out.push({ id, kind: 'arc', start: pStart, end: pEnd, interior: [pMid] });
      } else if (seg.kind === 'curve' && seg.nurbs) {
        const interior = seg.nurbs.controlPoints.slice(1, -1).map(p => toWorld(src.plane, [p[0], p[1]]));
        out.push({ id, kind: 'spline', start: pStart, end: pEnd, interior });
      } else {
        if (len(sub(pEnd, pStart)) <= 1e-9) continue;
        out.push({ id, kind: 'line', start: pStart, end: pEnd, interior: [] });
      }
    }
  }

  return out;
}

function addUniqueCandidatePlane(
  planes: CandidatePlane3D[],
  origin: Vec3,
  normalRaw: Vec3,
  tol: number,
): void {
  const nLen = len(normalRaw);
  if (!Number.isFinite(nLen) || nLen <= 1e-9) return;
  const normal = canonicalNormalOrientation(normalRaw);
  const d = dot(origin, normal);
  for (const existing of planes) {
    const dDot = dot(existing.normal, normal);
    if (Math.abs(dDot) >= 1 - 1e-5 && Math.abs(existing.d - (dDot >= 0 ? d : -d)) <= tol * 4) {
      return;
    }
  }
  planes.push({ origin, normal, d });
}

/** Convert a 2D planar spline with arbitrary >= 3 control points into exact NURBS CurveSegment2 piece(s). */
function splinePolesToCurveSegments(poles2: readonly P2[], tag: string, tol: number): CurveSegment2[] {
  if (poles2.length < 3) return [];
  const first = poles2[0];
  const last = poles2[poles2.length - 1];
  const isClosed = Math.hypot(last[0] - first[0], last[1] - first[1]) <= tol;

  if (!isClosed && (poles2.length === 3 || poles2.length === 4)) {
    const bez = bezierPolesToCurveSegment(poles2, tag);
    return bez ? [bez] : [];
  }

  // Exact clamped uniform cubic B-spline (degree = min(3, n - 1)) preserving arbitrary 5+ control points (#3980)
  const n = poles2.length;
  const degree = Math.min(3, n - 1);
  const knots: number[] = [];
  for (let i = 0; i <= degree; i++) knots.push(0);
  const internalCount = n - degree - 1;
  for (let i = 1; i <= internalCount; i++) knots.push(i / (internalCount + 1));
  for (let i = 0; i <= degree; i++) knots.push(1);
  const controlPoints: readonly (readonly [number, number])[] = poles2.map(p => [p[0], p[1]] as const);
  const weights: number[] = poles2.map(() => 1);
  const nurbs: NurbsCurve2 = { degree, knots, controlPoints, weights };

  // Verify non-degenerate curve span
  let maxDist = 0;
  for (let k = 1; k <= 8; k++) {
    const pt = evaluateNurbs2(nurbs, k / 8);
    maxDist = Math.max(maxDist, Math.hypot(pt[0] - first[0], pt[1] - first[1]));
  }
  if (!(maxDist > tol)) return [];

  if (isClosed) {
    // Split closed single-curve spline into 2 smooth NURBS halves at u = 0.5 so extractMinimalCurveRegions
    // sees a valid 2-vertex curved closed loop with distinct junctions.
    const halves = [
      ...restrictNurbs2Interval(nurbs, 0, 0.5, 16),
      ...restrictNurbs2Interval(nurbs, 0.5, 1, 16),
    ];
    return halves.map(c => ({
      kind: 'curve' as const,
      f: (t: number) => evaluateNurbs2(c, t),
      t0: 0,
      t1: 1,
      nurbs: c,
      tag,
    }));
  }

  return [{
    kind: 'curve',
    f: (t: number) => evaluateNurbs2(nurbs, t),
    t0: 0,
    t1: 1,
    nurbs,
    tag,
  }];
}

function pointDistanceToPlane(p: Vec3, plane: CandidatePlane3D): number {
  return Math.abs(dot(p, plane.normal) - plane.d);
}

function curveLiesOnPlane(curve: Curve3DRecord, plane: CandidatePlane3D, tol: number): boolean {
  if (pointDistanceToPlane(curve.start, plane) > tol) return false;
  if (pointDistanceToPlane(curve.end, plane) > tol) return false;
  for (const p of curve.interior) {
    if (pointDistanceToPlane(p, plane) > tol) return false;
  }
  return true;
}

/**
 * Automatically detects all elementary coplanar closed loops formed by 3D curves (or mixed 2D+3D curves),
 * computes a canonical orthonormal `SketchPlane` for each loop, and returns ready-to-use `SketchNode`
 * profiles (for `Extrude` / `Revolve` / `Loft`) and exact 3D NURBS `boundaryCurves` (for `surface-patch`).
 */
export function extractPlanarLoops3D(
  input: ExtractPlanarLoops3DInput,
  options: ExtractPlanarLoops3DOptions = {},
): readonly ExtractedPlanarLoop3D[] {
  const tol = options.tolerance ?? 1e-4;
  const minAreaMM2 = options.minAreaMM2 ?? 1e-4;
  if (!Number.isFinite(tol) || tol <= 0) {
    throw new RangeError(`extractPlanarLoops3D tolerance must be positive finite (got ${tol})`);
  }
  if (!Number.isFinite(minAreaMM2) || minAreaMM2 < 0) {
    throw new RangeError(`extractPlanarLoops3D minAreaMM2 must be non-negative finite (got ${minAreaMM2})`);
  }

  const curves = collectCurves3D(input);
  if (curves.length === 0) return [];

  // Weld 3D endpoints into graph vertices via 27-neighbor spatial cell index (O(N), zero boundary misses)
  const vertices: Vec3[] = [];
  const incident: number[][] = [];
  const grid = new Map<string, number[]>();
  const cellSize = Math.max(tol, 1e-6);
  const cellCoord = (v: number): number => Math.floor(v / cellSize);
  const cellKey = (ix: number, iy: number, iz: number): string => `${ix},${iy},${iz}`;
  const findOrAddVertex = (p: Vec3): number => {
    const cx = cellCoord(p[0]);
    const cy = cellCoord(p[1]);
    const cz = cellCoord(p[2]);
    let bestIdx = -1;
    let bestDist = tol;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const bucket = grid.get(cellKey(cx + dx, cy + dy, cz + dz));
          if (!bucket) continue;
          for (const idx of bucket) {
            const d = len(sub(vertices[idx], p));
            if (d <= bestDist) {
              bestDist = d;
              bestIdx = idx;
            }
          }
        }
      }
    }
    if (bestIdx >= 0) return bestIdx;
    const idx = vertices.length;
    vertices.push([...p]);
    incident.push([]);
    const key = cellKey(cx, cy, cz);
    let bucket = grid.get(key);
    if (!bucket) { bucket = []; grid.set(key, bucket); }
    bucket.push(idx);
    return idx;
  };

  const curveEndpoints: Array<readonly [number, number]> = [];
  for (let i = 0; i < curves.length; i++) {
    const v0 = findOrAddVertex(curves[i].start);
    const v1 = findOrAddVertex(curves[i].end);
    curveEndpoints.push([v0, v1]);
    incident[v0].push(i);
    if (v1 !== v0) incident[v1].push(i);
  }

  // Discover all candidate planes from incident curve pairs and curved 3D primitives
  const candidatePlanes: CandidatePlane3D[] = [];
  for (let i = 0; i < curves.length; i++) {
    const c = curves[i];
    if (c.interior.length > 0) {
      const nDirect = cross(sub(c.interior[0], c.start), sub(c.end, c.start));
      if (len(nDirect) > 1e-9) {
        addUniqueCandidatePlane(candidatePlanes, c.start, nDirect, tol);
      } else {
        // Closed curved primitive (start ≈ end): derive plane normal from interior control points
        const allPts = [c.start, ...c.interior, c.end];
        for (let a = 1; a < allPts.length - 1; a++) {
          const va = sub(allPts[a], c.start);
          if (len(va) <= tol) continue;
          for (let b = a + 1; b < allPts.length; b++) {
            const vb = sub(allPts[b], c.start);
            const n = cross(va, vb);
            if (len(n) > tol * Math.max(len(va), len(vb))) {
              addUniqueCandidatePlane(candidatePlanes, c.start, n, tol);
              a = allPts.length;
              break;
            }
          }
        }
      }
    }
  }
  for (let vi = 0; vi < vertices.length; vi++) {
    const inc = incident[vi];
    if (inc.length < 2) continue;
    const pivot = vertices[vi];
    for (let a = 0; a < inc.length; a++) {
      const [ea0, ea1] = curveEndpoints[inc[a]];
      const otherA = ea0 === vi ? vertices[ea1] : vertices[ea0];
      const da = sub(otherA, pivot);
      if (len(da) <= tol) continue;
      for (let b = a + 1; b < inc.length; b++) {
        const [eb0, eb1] = curveEndpoints[inc[b]];
        const otherB = eb0 === vi ? vertices[eb1] : vertices[eb0];
        const db = sub(otherB, pivot);
        if (len(db) <= tol) continue;
        const n = cross(da, db);
        if (len(n) > tol * Math.max(len(da), len(db))) {
          addUniqueCandidatePlane(candidatePlanes, pivot, n, tol);
        }
      }
    }
  }

  interface DraftRegion3D {
    readonly baseId: string;
    readonly sourceEntityIds: readonly string[];
    readonly frame: SketchPlane;
    readonly area: number;
    readonly centroid2D: P2;
    readonly centroid3D: Vec3;
    readonly reg: CurveRegion2;
  }
  const draftsByBaseId = new Map<string, DraftRegion3D[]>();

  for (const cand of candidatePlanes) {
    const onPlane = curves.filter(c => curveLiesOnPlane(c, cand, tol));
    if (onPlane.length < 1) continue;

    const planePts: Vec3[] = [];
    for (const c of onPlane) {
      planePts.push(c.start, c.end, ...c.interior);
    }
    const frame = buildCanonicalPlaneFrame(cand.normal, planePts);

    // Project all coplanar 3D curves into exact 2D tagged CurveSegment2s
    const segs2d: CurveSegment2[] = [];
    for (const c of onPlane) {
      const a2 = toLocal(frame, c.start);
      const b2 = toLocal(frame, c.end);
      if (c.kind === 'arc' && c.interior.length >= 1) {
        const m2 = toLocal(frame, c.interior[0]);
        const circ = circumcircle2D(a2, m2, b2);
        if (circ) {
          segs2d.push({ kind: 'arc', c: circ.center, r: circ.r, t0: circ.t0, sweep: circ.sweep, tag: c.id });
          continue;
        }
      } else if (c.kind === 'spline' && c.interior.length >= 1) {
        const poles2: P2[] = [a2, ...c.interior.map(p => toLocal(frame, p)), b2];
        const splineSegs = splinePolesToCurveSegments(poles2, c.id, tol);
        if (splineSegs.length > 0) {
          segs2d.push(...splineSegs);
        }
        // Never silently degrade a curved spline3d into a straight chord
        continue;
      }
      if (Math.hypot(b2[0] - a2[0], b2[1] - a2[1]) > tol * 0.1) {
        segs2d.push({ kind: 'line', a: a2, b: b2, tag: c.id });
      }
    }
    if (segs2d.length === 0) continue;

    let regions: CurveRegion2[];
    try {
      regions = extractMinimalCurveRegions(segs2d, tol);
    } catch {
      continue;
    }

    for (const reg of regions) {
      const mom = regionMoments(reg);
      const area = mom[0];
      if (!Number.isFinite(area) || area < minAreaMM2) continue;

      const sourceSet = new Set<string>();
      for (const s of reg.outer) if (s.tag) sourceSet.add(s.tag);
      for (const h of reg.holes) for (const s of h) if (s.tag) sourceSet.add(s.tag);
      const sourceEntityIds = [...sourceSet].sort();
      if (sourceEntityIds.length === 0) continue;

      const baseId = `loop3d[${sourceEntityIds.join(',')}]`;
      const centroid2D: P2 = [mom[1] / area, mom[2] / area];
      const centroid3D = toWorld(frame, centroid2D);
      let group = draftsByBaseId.get(baseId);
      if (!group) { group = []; draftsByBaseId.set(baseId, group); }
      group.push({ baseId, sourceEntityIds, frame, area, centroid2D, centroid3D, reg });
    }
  }

  const results: ExtractedPlanarLoop3D[] = [];
  for (const [baseId, group] of draftsByBaseId) {
    // Deterministically disambiguate distinct regions sharing identical boundary IDs (e.g. a chord splitting a circle/spline)
    group.sort((a, b) =>
      (a.centroid3D[0] - b.centroid3D[0]) ||
      (a.centroid3D[1] - b.centroid3D[1]) ||
      (a.centroid3D[2] - b.centroid3D[2]) ||
      (a.area - b.area),
    );
    for (let gi = 0; gi < group.length; gi++) {
      const d = group[gi];
      const id = group.length === 1 ? baseId : `${baseId}#${gi + 1}`;
      const usedSideTags = new Set<string>();
      const outerData = loopSegmentsFromCurveRing(d.reg.outer, usedSideTags);
      const holesData = d.reg.holes.map(h => loopSegmentsFromCurveRing(h, usedSideTags));
      const sketchNode: SketchNode = {
        kind: 'sketch',
        profile: 'loop',
        plane: {
          origin: [...d.frame.origin],
          normal: [...d.frame.normal],
          xAxis: [...d.frame.xAxis],
        },
        segments: outerData.segments as DocLoopSegment[],
        ...(holesData.length > 0 ? { holes: holesData.map(h => h.segments as DocLoopSegment[]) } : {}),
        sideTags: {
          outer: [...outerData.tags],
          ...(holesData.length > 0 ? { holes: holesData.map(h => [...h.tags]) } : {}),
        },
      };

      const boundaryCurves = ringToWorldCurves3D(d.frame, d.reg.outer, id);

      results.push({
        id,
        sourceEntityIds: d.sourceEntityIds,
        plane: d.frame,
        area: d.area,
        centroid2D: d.centroid2D,
        centroid3D: d.centroid3D,
        outer: outerData.segments,
        outerSideTags: outerData.tags,
        holes: holesData.map(h => h.segments),
        holeSideTags: holesData.map(h => h.tags),
        sketchNode,
        boundaryCurves,
      });
    }
  }

  results.sort((a, b) => a.id.localeCompare(b.id));
  return results;
}
