// First-Class 3D Spatial Curves (Cubic Bézier, Circular Arcs & 3D Corner Fillets)
// for 3D Skeleton Sketches, Sweep, Loft Guide Rails & Frames (#3564).
// 100% pure TypeScript, zero DOM/React/UI dependencies.
import type { Curve, Point } from '@barocss/cad';
import type { LoopSegment, SkeletonCurveTangentSymmetry, SkeletonSegmentCurve, SketchOutline, SweepCurvePath } from '../doc/nodeTypes';
import type { V3 } from '../doc/renderTypes';
import { cross, dot, sub } from './vec3';

const EPS = 1e-9;
const TWO_PI = Math.PI * 2;
const GL4_T: readonly number[] = Object.freeze([
  0.0694318442029737,
  0.3300094782075719,
  0.6699905217924281,
  0.9305681557970262,
]);
const GL4_W: readonly number[] = Object.freeze([
  0.1739274225687269,
  0.3260725774312731,
  0.3260725774312731,
  0.1739274225687269,
]);

export interface Skeleton3DCurveSketch {
  readonly points: readonly V3[];
  readonly segments: readonly [number, number][];
  /** Optional per-segment 3D curve metadata aligned 1-to-1 with `segments` (`null`/omitted = straight line). */
  readonly curves?: readonly (SkeletonSegmentCurve | null)[];
}

export interface CubicBezier3DSubdivision {
  readonly point: V3;
  readonly left: readonly [V3, V3, V3, V3];
  readonly right: readonly [V3, V3, V3, V3];
}

export interface Arc3D {
  readonly center: V3;
  readonly radius: number;
  readonly normal: V3;
  readonly eX: V3;
  readonly eY: V3;
  readonly startAngle: number;
  readonly sweep: number;
  readonly start: V3;
  readonly mid: V3;
  readonly end: V3;
}

export interface Arc3DSubdivision {
  readonly point: V3;
  readonly leftMid: V3;
  readonly rightMid: V3;
  readonly leftArc: Arc3D;
  readonly rightArc: Arc3D;
}

export interface Fillet3DCornerResult {
  readonly pIn: V3;
  readonly pOut: V3;
  readonly mid: V3;
  readonly center: V3;
  readonly normal: V3;
  readonly radius: number;
  readonly sweep: number;
  readonly setback: number;
  readonly curve: Extract<SkeletonSegmentCurve, { kind: 'arc' }>;
}

export interface Fillet3DSkeletonResult {
  readonly ok: true;
  readonly sketch: Skeleton3DCurveSketch;
  readonly fillet: Fillet3DCornerResult;
  readonly pInIndex: number;
  readonly pOutIndex: number;
  readonly arcSegmentIndex: number;
}

export type Fillet3DSkeletonOutcome =
  | Fillet3DSkeletonResult
  | { readonly ok: false; readonly reason: string };

export interface Bend3DWorkplaneOptions {
  /** Optional active workplane normal; when supplied, `dragPoint` is projected onto that workplane. */
  readonly planeNormal?: V3;
  /** Optional active workplane origin (defaults to midpoint of `start` and `end`). */
  readonly planeOrigin?: V3;
}

export interface Bend3DArcResult {
  readonly ok: true;
  readonly curve: SkeletonSegmentCurve;
  readonly arc: Arc3D | null;
}

export type Bend3DArcOutcome =
  | Bend3DArcResult
  | { readonly ok: false; readonly reason: string };

export interface Bend3DBezierResult {
  readonly ok: true;
  readonly curve: Extract<SkeletonSegmentCurve, { kind: 'cubic-bezier' }>;
}

export type Bend3DBezierOutcome =
  | Bend3DBezierResult
  | { readonly ok: false; readonly reason: string };

export interface InsertMidPath3DResult {
  readonly ok: true;
  readonly sketch: Skeleton3DCurveSketch;
  readonly insertedVertexIndex: number;
  readonly point: V3;
}

export type InsertMidPath3DOutcome =
  | InsertMidPath3DResult
  | { readonly ok: false; readonly reason: string };

export interface HealDelete3DResult {
  readonly ok: true;
  readonly sketch: Skeleton3DCurveSketch;
  readonly removedVertexIndex: number;
  readonly healedKind: 'trimmed' | 'line' | 'arc' | 'cubic-bezier';
}

export type HealDelete3DOutcome =
  | HealDelete3DResult
  | { readonly ok: false; readonly reason: string };

export interface SkeletonStartFrame3D {
  readonly origin: V3;
  readonly tangent: V3;
  readonly xAxis: V3;
  readonly yAxis: V3;
}

export interface SkeletonSweepCurveOptions {
  /** Optional curve ID for the emitted `@barocss/cad` `Curve` (default: `'skeleton_path'`). */
  readonly id?: string;
  /** Optional subset of segment indices (in order or unordered connected chain) to export. */
  readonly segmentIndices?: readonly number[];
}

export interface SkeletonSweepCurveResult {
  readonly ok: true;
  /** Native `@barocss/cad` clamped degree-3 rational NURBS `Curve` ready for `sweepSolid` / `evaluateCurve`. */
  readonly curve: Curve;
  /** Doc-level `SweepCurvePath` ready for `evaluateCadPart` (`sweep-curve`) and `StudioDoc` nodes. */
  readonly path: SweepCurvePath;
  /** Exact total 3D arc length in mm. */
  readonly totalLengthMm: number;
  /** Whether the exported chain forms a closed 3D loop. */
  readonly closed: boolean;
  /** Orthonormal 3D frame perpendicular to the path tangent at the start point (for orienting Sweep/Pipe sketches). */
  readonly startFrame: SkeletonStartFrame3D;
  /** Ordered segment indices traversed along the chain. */
  readonly traversedSegmentIndices: readonly number[];
}

export type SkeletonSweepCurveOutcome =
  | SkeletonSweepCurveResult
  | { readonly ok: false; readonly reason: string };

// ---- Vector Math Helpers -------------------------------------------------------------------------------

function cleanZero(v: number): number {
  return Object.is(v, -0) ? 0 : v;
}

function v3(x: number, y: number, z: number): V3 {
  return [cleanZero(x), cleanZero(y), cleanZero(z)];
}

function add3(a: readonly number[], b: readonly number[]): V3 {
  return v3(a[0] + b[0], a[1] + b[1], a[2] + b[2]);
}

function scale3(a: readonly number[], s: number): V3 {
  return v3(a[0] * s, a[1] * s, a[2] * s);
}

function lerp3(a: readonly number[], b: readonly number[], t: number): V3 {
  return v3(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t);
}

function len3(a: readonly number[]): number {
  return Math.hypot(a[0], a[1], a[2]);
}

function dist3(a: readonly number[], b: readonly number[]): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
}

function unit3(a: readonly number[]): V3 | null {
  const l = Math.hypot(a[0], a[1], a[2]);
  if (!(l > EPS)) return null;
  return v3(a[0] / l, a[1] / l, a[2] / l);
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function isFiniteV3(p: unknown): p is V3 {
  return Array.isArray(p) && p.length === 3 && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Number.isFinite(p[2]);
}

function projectPointToPlane(p: V3, origin: V3, normal: V3): V3 {
  const n = unit3(normal);
  if (!n) return p;
  const d = dot(sub(p, origin), n);
  return v3(p[0] - n[0] * d, p[1] - n[1] * d, p[2] - n[2] * d);
}

function buildOrthonormalFrame(origin: V3, tangent: V3): SkeletonStartFrame3D {
  const t = unit3(tangent) ?? [0, 0, 1];
  const ref: V3 = Math.abs(t[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const xAxis = unit3(cross(ref, t)) ?? [1, 0, 0];
  const yAxis = unit3(cross(t, xAxis)) ?? [0, 1, 0];
  return { origin: [origin[0], origin[1], origin[2]], tangent: t, xAxis, yAxis };
}

// ---- 1. 3D Cubic Bézier Calculus & De Casteljau Subdivision -------------------------------------------

/** Evaluate a 3D cubic Bézier curve `[p0, c1, c2, p3]` at parameter `t ∈ [0, 1]`. */
export function evaluateCubicBezier3D(p0: V3, c1: V3, c2: V3, p3: V3, t: number): V3 {
  const mt = 1 - t;
  const b0 = mt * mt * mt;
  const b1 = 3 * mt * mt * t;
  const b2 = 3 * mt * t * t;
  const b3 = t * t * t;
  return v3(
    b0 * p0[0] + b1 * c1[0] + b2 * c2[0] + b3 * p3[0],
    b0 * p0[1] + b1 * c1[1] + b2 * c2[1] + b3 * p3[1],
    b0 * p0[2] + b1 * c1[2] + b2 * c2[2] + b3 * p3[2],
  );
}

/** Evaluate the exact first derivative `B'(t)` of a 3D cubic Bézier curve at parameter `t`. */
export function evaluateCubicBezierDerivative3D(p0: V3, c1: V3, c2: V3, p3: V3, t: number): V3 {
  const mt = 1 - t;
  const a0 = 3 * mt * mt;
  const a1 = 6 * mt * t;
  const a2 = 3 * t * t;
  return v3(
    a0 * (c1[0] - p0[0]) + a1 * (c2[0] - c1[0]) + a2 * (p3[0] - c2[0]),
    a0 * (c1[1] - p0[1]) + a1 * (c2[1] - c1[1]) + a2 * (p3[1] - c2[1]),
    a0 * (c1[2] - p0[2]) + a1 * (c2[2] - c1[2]) + a2 * (p3[2] - c2[2]),
  );
}

/**
 * Exact 3D De Casteljau subdivision of a cubic Bézier `[p0, c1, c2, p3]` at parameter `t ∈ (0, 1)`,
 * preserving exact 3D curve identity (`< 1e-12` mm error) across both child spans.
 */
export function splitCubicBezier3DDeCasteljau(
  p0: V3,
  c1: V3,
  c2: V3,
  p3: V3,
  t: number,
): CubicBezier3DSubdivision {
  const q0 = lerp3(p0, c1, t);
  const q1 = lerp3(c1, c2, t);
  const q2 = lerp3(c2, p3, t);
  const r0 = lerp3(q0, q1, t);
  const r1 = lerp3(q1, q2, t);
  const s = lerp3(r0, r1, t);
  return {
    point: s,
    left: [[p0[0], p0[1], p0[2]], q0, r0, s],
    right: [s, r1, q2, [p3[0], p3[1], p3[2]]],
  };
}

function cubicBezier3DArcLength(p0: V3, c1: V3, c2: V3, p3: V3): number {
  const subIntervals = 4;
  let total = 0;
  for (let s = 0; s < subIntervals; s++) {
    const t0 = s / subIntervals;
    const dt = 1 / subIntervals;
    for (let k = 0; k < GL4_T.length; k++) {
      const d = evaluateCubicBezierDerivative3D(p0, c1, c2, p3, t0 + dt * GL4_T[k]);
      total += GL4_W[k] * len3(d) * dt;
    }
  }
  return total;
}

// ---- 2. Exact 3D Circular Arc Geometry -----------------------------------------------------------------

/**
 * Construct an exact 3D circular arc passing from `start` through interior point `mid` to `end`
 * in the unique 3D plane spanned by those three non-collinear points.
 */
export function solve3DArcThroughPoints(start: V3, mid: V3, end: V3): Arc3D | null {
  const u = sub(mid, start);
  const v = sub(end, start);
  const nRaw = cross(u, v);
  const normal = unit3(nRaw);
  if (!normal) return null;

  const eX = unit3(u);
  if (!eX) return null;
  const eY = unit3(cross(normal, eX));
  if (!eY) return null;

  // Express start=(0,0), mid=(mx,0), end=(ex,ey) in local orthonormal 2D plane coordinates
  const mx = dot(u, eX);
  const ex = dot(v, eX);
  const ey = dot(v, eY);
  if (Math.abs(ey) < 1e-9 || Math.abs(mx) < 1e-9) return null;

  const cx2 = mx * 0.5;
  const cy2 = (ex * ex + ey * ey - ex * mx) / (2 * ey);
  const radius = Math.hypot(cx2, cy2);
  if (!Number.isFinite(radius) || !(radius > 1e-6)) return null;

  const center = add3(add3(start, scale3(eX, cx2)), scale3(eY, cy2));
  const aStart = Math.atan2(-cy2, -cx2);
  const aMid = Math.atan2(-cy2, mx - cx2);
  const aEnd = Math.atan2(ey - cy2, ex - cx2);

  const ccwMid = (((aMid - aStart) % TWO_PI) + TWO_PI) % TWO_PI;
  const ccwEnd = (((aEnd - aStart) % TWO_PI) + TWO_PI) % TWO_PI;
  // Since ey > 0 by construction of normal = unit(u x v), start -> mid -> end is CCW (+sweep)
  const sweep = ccwMid <= ccwEnd ? ccwEnd : ccwEnd - TWO_PI;
  if (!Number.isFinite(sweep) || Math.abs(sweep) < 1e-6) return null;

  return {
    center,
    radius,
    normal,
    eX,
    eY,
    startAngle: aStart,
    sweep,
    start: [start[0], start[1], start[2]],
    mid: [mid[0], mid[1], mid[2]],
    end: [end[0], end[1], end[2]],
  };
}

/** Resolve a `SkeletonSegmentCurve` of kind `'arc'` between `start` and `end` into an exact `Arc3D`. */
export function resolveSkeletonArc3D(
  start: V3,
  end: V3,
  curve: Extract<SkeletonSegmentCurve, { kind: 'arc' }>,
): Arc3D | null {
  if (curve.mid && isFiniteV3(curve.mid)) {
    return solve3DArcThroughPoints(start, curve.mid, end);
  }
  if (
    curve.center &&
    curve.normal &&
    isFiniteV3(curve.center) &&
    isFiniteV3(curve.normal) &&
    curve.sweep !== undefined &&
    Number.isFinite(curve.sweep) &&
    Math.abs(curve.sweep) > 1e-6
  ) {
    const normal = unit3(curve.normal);
    if (!normal) return null;
    const rVec = sub(start, curve.center);
    const radius = len3(rVec);
    if (!(radius > 1e-6)) return null;
    const eX = scale3(rVec, 1 / radius);
    const eY = unit3(cross(normal, eX));
    if (!eY) return null;
    const half = curve.sweep * 0.5;
    const mid = add3(curve.center, add3(scale3(eX, Math.cos(half) * radius), scale3(eY, Math.sin(half) * radius)));
    return {
      center: [curve.center[0], curve.center[1], curve.center[2]],
      radius,
      normal,
      eX,
      eY,
      startAngle: 0,
      sweep: curve.sweep,
      start: [start[0], start[1], start[2]],
      mid,
      end: [end[0], end[1], end[2]],
    };
  }
  return null;
}

/** Evaluate a 3D circular arc at parameter `t ∈ [0, 1]`. */
export function evaluate3DArc(arc: Arc3D, t: number): V3 {
  const ang = arc.startAngle + arc.sweep * t;
  const c = Math.cos(ang) * arc.radius;
  const s = Math.sin(ang) * arc.radius;
  return v3(
    arc.center[0] + arc.eX[0] * c + arc.eY[0] * s,
    arc.center[1] + arc.eX[1] * c + arc.eY[1] * s,
    arc.center[2] + arc.eX[2] * c + arc.eY[2] * s,
  );
}

/** Evaluate the exact unit forward tangent of a 3D circular arc at parameter `t ∈ [0, 1]`. */
export function evaluate3DArcTangent(arc: Arc3D, t: number): V3 {
  const ang = arc.startAngle + arc.sweep * t;
  const sign = arc.sweep >= 0 ? 1 : -1;
  const tx = -Math.sin(ang) * sign;
  const ty = Math.cos(ang) * sign;
  return v3(
    arc.eX[0] * tx + arc.eY[0] * ty,
    arc.eX[1] * tx + arc.eY[1] * ty,
    arc.eX[2] * tx + arc.eY[2] * ty,
  );
}

/** Exact subdivision of a 3D circular arc `(start, mid, end)` at parameter `t ∈ (0, 1)`. */
export function split3DArc(start: V3, mid: V3, end: V3, t: number): Arc3DSubdivision | null {
  const arc = solve3DArcThroughPoints(start, mid, end);
  if (!arc) return null;
  const clampedT = clamp(t, 0.01, 0.99);
  const point = evaluate3DArc(arc, clampedT);
  const leftMid = evaluate3DArc(arc, clampedT * 0.5);
  const rightMid = evaluate3DArc(arc, clampedT + (1 - clampedT) * 0.5);
  const leftArc = solve3DArcThroughPoints(start, leftMid, point);
  const rightArc = solve3DArcThroughPoints(point, rightMid, end);
  if (!leftArc || !rightArc) return null;
  return { point, leftMid, rightMid, leftArc, rightArc };
}

// ---- 3. Exact 3D Planar Tangent Corner Fillet ----------------------------------------------------------

/**
 * Compute an exact planar tangent circular arc fillet of radius `radius` in the 3D plane spanned
 * by `prev -> corner -> next` (critical for bent tubes, wire harnesses, and 3D structural frames).
 *
 * Guarantees exact G1 tangency (`dot(t_in, t_arc_start) === 1`, `dot(t_arc_end, t_out) === 1`)
 * and exact radius invariance (`|pIn - center| === |mid - center| === |pOut - center| === radius`).
 */
export function fillet3DCorner(
  prev: V3,
  corner: V3,
  next: V3,
  radius: number,
  opts: { readonly clampToMax?: boolean } = {},
): Fillet3DCornerResult | null {
  if (!Number.isFinite(radius) || radius <= 1e-5) return null;
  const v1 = sub(prev, corner);
  const v2 = sub(next, corner);
  const len1 = len3(v1);
  const len2 = len3(v2);
  if (len1 < 1e-5 || len2 < 1e-5) return null;

  const u1 = scale3(v1, 1 / len1);
  const u2 = scale3(v2, 1 / len2);
  const cosTheta = clamp(dot(u1, u2), -1, 1);
  if (Math.abs(cosTheta) >= 0.9998) return null;

  const theta = Math.acos(cosTheta);
  const halfTheta = theta * 0.5;
  const tanHalf = Math.tan(halfTheta);
  const sinHalf = Math.sin(halfTheta);
  if (tanHalf < 1e-6 || sinHalf < 1e-6) return null;

  const maxSetback = Math.min(len1, len2) * 0.98;
  let r = radius;
  let setback = r / tanHalf;
  if (setback >= maxSetback) {
    if (!opts.clampToMax) return null;
    setback = Math.min(len1, len2) * 0.48;
    r = setback * tanHalf;
    if (r <= 1e-5) return null;
  }

  const bis = unit3(add3(u1, u2));
  if (!bis) return null;
  // Incoming forward direction = -u1, outgoing forward direction = u2
  const normal = unit3(cross(scale3(u1, -1), u2));
  if (!normal) return null;

  const pIn = add3(corner, scale3(u1, setback));
  const pOut = add3(corner, scale3(u2, setback));
  const centerDist = r / sinHalf;
  const center = add3(corner, scale3(bis, centerDist));
  const mid = add3(center, scale3(bis, -r));
  const sweep = Math.PI - theta;

  return {
    pIn,
    pOut,
    mid,
    center,
    normal,
    radius: r,
    sweep,
    setback,
    curve: {
      kind: 'arc',
      mid,
      normal,
      center,
      radius: r,
      sweep,
    },
  };
}

/**
 * Apply an exact 3D planar corner fillet to a degree-2 corner vertex of a `Skeleton3DCurveSketch`,
 * replacing the sharp corner with tangency vertices `[pIn, pOut]` connected by an exact 3D circular arc.
 */
export function applyFillet3DCornerToSkeleton(
  sketch: Skeleton3DCurveSketch,
  vertexIndex: number,
  radius: number,
  opts: { readonly clampToMax?: boolean } = {},
): Fillet3DSkeletonOutcome {
  if (!Number.isInteger(vertexIndex) || vertexIndex < 0 || vertexIndex >= sketch.points.length) {
    return { ok: false, reason: 'Corner vertex index out of bounds.' };
  }

  const incident: number[] = [];
  for (let i = 0; i < sketch.segments.length; i++) {
    const [a, b] = sketch.segments[i];
    if (a === vertexIndex || b === vertexIndex) incident.push(i);
  }
  if (incident.length !== 2) {
    return { ok: false, reason: `3D corner fillet requires a degree-2 vertex (found degree ${incident.length}).` };
  }

  const [segAIdx, segBIdx] = incident;
  const segA = sketch.segments[segAIdx];
  const segB = sketch.segments[segBIdx];
  const curveA = sketch.curves?.[segAIdx];
  const curveB = sketch.curves?.[segBIdx];
  if ((curveA && curveA.kind !== 'line') || (curveB && curveB.kind !== 'line')) {
    return { ok: false, reason: '3D corner fillet currently requires two straight incident segments.' };
  }

  const otherA = segA[0] === vertexIndex ? segA[1] : segA[0];
  const otherB = segB[0] === vertexIndex ? segB[1] : segB[0];
  if (otherA === otherB) {
    return { ok: false, reason: 'Degenerate doubled corner cannot be filleted.' };
  }

  const fillet = fillet3DCorner(
    sketch.points[otherA],
    sketch.points[vertexIndex],
    sketch.points[otherB],
    radius,
    opts,
  );
  if (!fillet) {
    return { ok: false, reason: 'Fillet radius does not fit between the two adjacent 3D segments.' };
  }

  const nextPoints: V3[] = sketch.points.map(p => [p[0], p[1], p[2]]);
  // Reuse vertexIndex for pIn, append pOut at end
  const pInIndex = vertexIndex;
  const pOutIndex = nextPoints.length;
  nextPoints[pInIndex] = fillet.pIn;
  nextPoints.push(fillet.pOut);

  const nextSegments: [number, number][] = [];
  const nextCurves: (SkeletonSegmentCurve | null)[] = [];
  const origCurves = sketch.curves ?? sketch.segments.map(() => null);
  let arcSegmentIndex = -1;

  for (let i = 0; i < sketch.segments.length; i++) {
    const [a, b] = sketch.segments[i];
    if (i === segAIdx) {
      nextSegments.push([a, b]);
      nextCurves.push(origCurves[i] ?? null);
      arcSegmentIndex = nextSegments.length;
      nextSegments.push([pInIndex, pOutIndex]);
      nextCurves.push(fillet.curve);
    } else if (i === segBIdx) {
      nextSegments.push([a === vertexIndex ? pOutIndex : a, b === vertexIndex ? pOutIndex : b]);
      nextCurves.push(origCurves[i] ?? null);
    } else {
      nextSegments.push([a, b]);
      nextCurves.push(origCurves[i] ?? null);
    }
  }

  return {
    ok: true,
    fillet,
    pInIndex,
    pOutIndex,
    arcSegmentIndex,
    sketch: {
      points: nextPoints,
      segments: nextSegments,
      curves: nextCurves,
    },
  };
}

// ---- 4. 3D Direct Bend (`bend3DSegmentToArc` & `bend3DSegmentToBezier`) --------------------------------

/**
 * Directly bend a 3D segment `(start -> end)` into an exact 3D circular arc passing through
 * `dragPoint` (optionally projected onto an active 3D workplane). Returns `{ kind: 'line' }` when
 * `dragPoint` lies nearly on the straight chord.
 */
export function bend3DSegmentToArc(
  start: V3,
  end: V3,
  dragPoint: V3,
  opts: Bend3DWorkplaneOptions = {},
): Bend3DArcOutcome {
  const chord = dist3(start, end);
  if (chord < 1e-5) {
    return { ok: false, reason: 'Cannot bend a zero-length 3D segment.' };
  }
  const midChord = lerp3(start, end, 0.5);
  const through = opts.planeNormal
    ? projectPointToPlane(dragPoint, opts.planeOrigin ?? midChord, opts.planeNormal)
    : dragPoint;

  const chordDir = scale3(sub(end, start), 1 / chord);
  const rel = sub(through, start);
  const proj = dot(rel, chordDir);
  const perp = sub(rel, scale3(chordDir, proj));
  if (len3(perp) < Math.max(1e-4, chord * 1e-4)) {
    return { ok: true, curve: { kind: 'line' }, arc: null };
  }

  const arc = solve3DArcThroughPoints(start, through, end);
  if (!arc) {
    return { ok: false, reason: 'Drag point is collinear with segment endpoints.' };
  }

  return {
    ok: true,
    arc,
    curve: {
      kind: 'arc',
      mid: arc.mid,
      normal: arc.normal,
      center: arc.center,
      radius: arc.radius,
      sweep: arc.sweep,
    },
  };
}

/**
 * Directly bend a 3D segment `(start -> end)` into a smooth 3D cubic Bézier curve interpolating
 * `dragPoint` (with symmetric midpoint pull by default so `B(0.5) === dragPoint` exactly).
 */
export function bend3DSegmentToBezier(
  start: V3,
  end: V3,
  dragPoint: V3,
  opts: Bend3DWorkplaneOptions & { readonly symmetric?: boolean } = {},
): Bend3DBezierOutcome {
  const chord = dist3(start, end);
  if (chord < 1e-5) {
    return { ok: false, reason: 'Cannot bend a zero-length 3D segment.' };
  }
  const midChord = lerp3(start, end, 0.5);
  const target = opts.planeNormal
    ? projectPointToPlane(dragPoint, opts.planeOrigin ?? midChord, opts.planeNormal)
    : dragPoint;
  const symmetric = opts.symmetric ?? true;

  let c1: V3;
  let c2: V3;
  if (symmetric) {
    // B(0.5) = 0.125*p0 + 0.375*c1 + 0.375*c2 + 0.125*p3 = midChord + 0.75 * deflection
    // -> scaling deflection by 4/3 makes B(0.5) pass through `target` EXACTLY!
    const defl = sub(target, midChord);
    const pull = scale3(defl, 4 / 3);
    c1 = add3(lerp3(start, end, 1 / 3), pull);
    c2 = add3(lerp3(start, end, 2 / 3), pull);
  } else {
    const chordVec = sub(end, start);
    const tProj = clamp(dot(sub(target, start), chordVec) / (chord * chord), 0.15, 0.85);
    const baseAtT = lerp3(start, end, tProj);
    const defl = sub(target, baseAtT);
    const mt = 1 - tProj;
    const denom = 3 * mt * tProj;
    const w1 = (2 * mt) / denom;
    const w2 = (2 * tProj) / denom;
    c1 = add3(lerp3(start, end, 0.25), scale3(defl, w1 * 0.5));
    c2 = add3(lerp3(start, end, 0.75), scale3(defl, w2 * 0.5));
  }

  const tangentSymmetry: SkeletonCurveTangentSymmetry = symmetric ? 'mirror' : 'independent';
  return {
    ok: true,
    curve: {
      kind: 'cubic-bezier',
      c1,
      c2,
      tangentSymmetry,
    },
  };
}

// ---- 5. Mid-Path Insertion & Degree-2 Vertex Heal Delete in 3D -----------------------------------------

/**
 * Insert a mid-path vertex along any 3D skeleton segment (`line`, `arc`, or `cubic-bezier`)
 * at parameter `t ∈ (0.01, 0.99)` without altering the 3D curve geometry.
 */
export function insertMidPathVertex3D(
  sketch: Skeleton3DCurveSketch,
  segmentIndex: number,
  t: number,
): InsertMidPath3DOutcome {
  if (!Number.isInteger(segmentIndex) || segmentIndex < 0 || segmentIndex >= sketch.segments.length) {
    return { ok: false, reason: 'Segment index out of bounds.' };
  }
  if (!Number.isFinite(t)) return { ok: false, reason: 'Split parameter t must be finite.' };

  const clampedT = clamp(t, 0.01, 0.99);
  const [iA, iB] = sketch.segments[segmentIndex];
  const pA = sketch.points[iA];
  const pB = sketch.points[iB];
  if (!pA || !pB) return { ok: false, reason: 'Segment endpoints missing.' };

  const origCurves = sketch.curves ?? sketch.segments.map(() => null);
  const curCurve = origCurves[segmentIndex] ?? null;

  let splitPt: V3;
  let curve1: SkeletonSegmentCurve | null = null;
  let curve2: SkeletonSegmentCurve | null = null;

  if (curCurve?.kind === 'cubic-bezier') {
    const subBez = splitCubicBezier3DDeCasteljau(pA, curCurve.c1, curCurve.c2, pB, clampedT);
    splitPt = subBez.point;
    curve1 = { kind: 'cubic-bezier', c1: subBez.left[1], c2: subBez.left[2], tangentSymmetry: 'mirror' };
    curve2 = { kind: 'cubic-bezier', c1: subBez.right[1], c2: subBez.right[2], tangentSymmetry: 'mirror' };
  } else if (curCurve?.kind === 'arc') {
    const arc = resolveSkeletonArc3D(pA, pB, curCurve);
    if (!arc) return { ok: false, reason: 'Arc metadata is invalid.' };
    const subArc = split3DArc(pA, arc.mid, pB, clampedT);
    if (!subArc) return { ok: false, reason: 'Failed to subdivide 3D circular arc.' };
    splitPt = subArc.point;
    curve1 = {
      kind: 'arc',
      mid: subArc.leftMid,
      normal: subArc.leftArc.normal,
      center: subArc.leftArc.center,
      radius: subArc.leftArc.radius,
      sweep: subArc.leftArc.sweep,
    };
    curve2 = {
      kind: 'arc',
      mid: subArc.rightMid,
      normal: subArc.rightArc.normal,
      center: subArc.rightArc.center,
      radius: subArc.rightArc.radius,
      sweep: subArc.rightArc.sweep,
    };
  } else {
    splitPt = lerp3(pA, pB, clampedT);
  }

  const insertedVertexIndex = sketch.points.length;
  const nextPoints: V3[] = [...sketch.points.map(p => [p[0], p[1], p[2]] as V3), splitPt];
  const nextSegments: [number, number][] = [];
  const nextCurves: (SkeletonSegmentCurve | null)[] = [];

  for (let i = 0; i < sketch.segments.length; i++) {
    if (i === segmentIndex) {
      nextSegments.push([iA, insertedVertexIndex], [insertedVertexIndex, iB]);
      nextCurves.push(curve1, curve2);
    } else {
      nextSegments.push([sketch.segments[i][0], sketch.segments[i][1]]);
      nextCurves.push(origCurves[i] ?? null);
    }
  }

  return {
    ok: true,
    insertedVertexIndex,
    point: splitPt,
    sketch: {
      points: nextPoints,
      segments: nextSegments,
      curves: nextCurves,
    },
  };
}

function segmentLeavingTangent3D(
  anchor: V3,
  other: V3,
  startsAtAnchor: boolean,
  curve: SkeletonSegmentCurve | null,
): V3 {
  const va = startsAtAnchor ? anchor : other;
  const vb = startsAtAnchor ? other : anchor;
  if (curve?.kind === 'cubic-bezier') {
    const ctrl = startsAtAnchor ? curve.c1 : curve.c2;
    const t = unit3(sub(ctrl, anchor));
    if (t) return t;
  } else if (curve?.kind === 'arc') {
    const arc = resolveSkeletonArc3D(va, vb, curve);
    if (arc) {
      const tan = evaluate3DArcTangent(arc, startsAtAnchor ? 0 : 1);
      return startsAtAnchor ? tan : scale3(tan, -1);
    }
  }
  return unit3(sub(other, anchor)) ?? [1, 0, 0];
}

/**
 * Delete a vertex of a 3D skeleton sketch while healing the path continuously:
 * - Degree 1: trims the dangling open endpoint and its segment.
 * - Degree 2: bridges its two neighbors with a straight line, a merged single exact 3D circular arc
 *   (when both incident arcs are co-planar and co-circular), or a G1 tangent-continuous 3D cubic Bézier!
 */
export function healDelete3DVertex(
  sketch: Skeleton3DCurveSketch,
  vertexIndex: number,
): HealDelete3DOutcome {
  if (!Number.isInteger(vertexIndex) || vertexIndex < 0 || vertexIndex >= sketch.points.length) {
    return { ok: false, reason: 'Vertex index out of bounds.' };
  }

  const incident: number[] = [];
  for (let i = 0; i < sketch.segments.length; i++) {
    const [a, b] = sketch.segments[i];
    if (a === vertexIndex || b === vertexIndex) incident.push(i);
  }
  if (incident.length !== 1 && incident.length !== 2) {
    return { ok: false, reason: `Heal-delete requires a degree-1 or degree-2 vertex (found degree ${incident.length}).` };
  }

  const origCurves = sketch.curves ?? sketch.segments.map(() => null);
  const remap = (idx: number) => (idx > vertexIndex ? idx - 1 : idx);
  const nextPoints: V3[] = sketch.points
    .filter((_, i) => i !== vertexIndex)
    .map(p => [p[0], p[1], p[2]]);

  if (incident.length === 1) {
    const dropIdx = incident[0];
    const nextSegments: [number, number][] = [];
    const nextCurves: (SkeletonSegmentCurve | null)[] = [];
    for (let i = 0; i < sketch.segments.length; i++) {
      if (i === dropIdx) continue;
      nextSegments.push([remap(sketch.segments[i][0]), remap(sketch.segments[i][1])]);
      nextCurves.push(origCurves[i] ?? null);
    }
    return {
      ok: true,
      removedVertexIndex: vertexIndex,
      healedKind: 'trimmed',
      sketch: { points: nextPoints, segments: nextSegments, curves: nextCurves },
    };
  }

  const [segAIdx, segBIdx] = incident;
  const segA = sketch.segments[segAIdx];
  const segB = sketch.segments[segBIdx];
  const curveA = origCurves[segAIdx] ?? null;
  const curveB = origCurves[segBIdx] ?? null;

  const otherA = segA[0] === vertexIndex ? segA[1] : segA[0];
  const otherB = segB[0] === vertexIndex ? segB[1] : segB[0];
  if (otherA === otherB) {
    return { ok: false, reason: 'Cannot heal-delete a 2-vertex loop.' };
  }

  const pA = sketch.points[otherA];
  const pV = sketch.points[vertexIndex];
  const pB = sketch.points[otherB];

  let bridgedCurve: SkeletonSegmentCurve | null = null;
  let healedKind: 'line' | 'arc' | 'cubic-bezier' = 'line';

  // Attempt exact co-planar, co-circular 3D arc merge when both incident segments are arcs
  if (curveA?.kind === 'arc' && curveB?.kind === 'arc') {
    const arcA = resolveSkeletonArc3D(sketch.points[segA[0]], sketch.points[segA[1]], curveA);
    const arcB = resolveSkeletonArc3D(sketch.points[segB[0]], sketch.points[segB[1]], curveB);
    if (arcA && arcB) {
      const sameCenter = dist3(arcA.center, arcB.center) < 1e-3;
      const sameRadius = Math.abs(arcA.radius - arcB.radius) < 1e-3;
      const nDot = dot(arcA.normal, arcB.normal);
      const coplanar = Math.abs(Math.abs(nDot) - 1) < 1e-3;
      const totalAbsSweep = Math.abs(arcA.sweep) + Math.abs(arcB.sweep);
      if (sameCenter && sameRadius && coplanar && totalAbsSweep < Math.PI * 1.95) {
        const merged = solve3DArcThroughPoints(pA, pV, pB);
        if (merged && dist3(merged.center, arcA.center) < 1e-2 && Math.abs(merged.radius - arcA.radius) < 1e-2) {
          bridgedCurve = {
            kind: 'arc',
            mid: merged.mid,
            normal: merged.normal,
            center: merged.center,
            radius: merged.radius,
            sweep: merged.sweep,
          };
          healedKind = 'arc';
        }
      }
    }
  }

  if (healedKind === 'line' && ((curveA && curveA.kind !== 'line') || (curveB && curveB.kind !== 'line'))) {
    const dirA = segmentLeavingTangent3D(pA, pV, segA[0] === otherA, curveA);
    const dirB = segmentLeavingTangent3D(pB, pV, segB[0] === otherB, curveB);
    const chord = dist3(pA, pB);
    const handleLen = Math.max(0.5, chord / 3);
    bridgedCurve = {
      kind: 'cubic-bezier',
      c1: add3(pA, scale3(dirA, handleLen)),
      c2: add3(pB, scale3(dirB, handleLen)),
      tangentSymmetry: 'angle',
    };
    healedKind = 'cubic-bezier';
  }

  const nextSegments: [number, number][] = [];
  const nextCurves: (SkeletonSegmentCurve | null)[] = [];
  for (let i = 0; i < sketch.segments.length; i++) {
    if (i === segBIdx) continue;
    if (i === segAIdx) {
      nextSegments.push([remap(otherA), remap(otherB)]);
      nextCurves.push(bridgedCurve);
    } else {
      nextSegments.push([remap(sketch.segments[i][0]), remap(sketch.segments[i][1])]);
      nextCurves.push(origCurves[i] ?? null);
    }
  }

  return {
    ok: true,
    removedVertexIndex: vertexIndex,
    healedKind,
    sketch: {
      points: nextPoints,
      segments: nextSegments,
      curves: nextCurves,
    },
  };
}

// ---- 6. Validation & Exact Degree-3 Rational NURBS Export for Sweep / Loft / Frames --------------------

/** Validate optional 3D `curves` array aligned with `segments`; returns error string or `null`. */
export function validateSkeletonCurvesRefusal(
  points: readonly V3[],
  segments: readonly [number, number][],
  curves: readonly (SkeletonSegmentCurve | null)[] | undefined,
): string | null {
  if (curves === undefined) return null;
  if (!Array.isArray(curves) || curves.length !== segments.length) {
    return `curves must have the same length as segments (${segments.length})`;
  }
  for (let i = 0; i < curves.length; i++) {
    const c = curves[i];
    if (c === null || c === undefined || c.kind === 'line') continue;
    const [a, b] = segments[i];
    const pA = points[a];
    const pB = points[b];
    if (!pA || !pB) return `curve ${i}: references missing segment endpoints`;
    if (c.kind === 'cubic-bezier') {
      if (!isFiniteV3(c.c1) || !isFiniteV3(c.c2)) {
        return `curve ${i} (cubic-bezier): c1 and c2 must be finite [x, y, z] coordinates`;
      }
    } else if (c.kind === 'arc') {
      if (!resolveSkeletonArc3D(pA, pB, c)) {
        return `curve ${i} (arc): requires a valid non-collinear 3D mid point or center/normal/sweep`;
      }
    } else {
      return `curve ${i}: unsupported curve kind`;
    }
  }
  return null;
}

interface RationalCubicSpan3D {
  readonly p0: V3;
  readonly p1: V3;
  readonly p2: V3;
  readonly p3: V3;
  readonly w1: number;
  readonly w2: number;
  readonly length: number;
}

/**
 * Convert an exact 3D circular arc into `m = ceil(|sweep| / (π/2))` exact rational degree-3 Bézier
 * spans via Piegl & Tiller rational degree elevation from quadratic circular arcs (zero error!).
 */
function arc3DToRationalCubicSpans(arc: Arc3D): RationalCubicSpan3D[] {
  const count = Math.max(1, Math.ceil(Math.abs(arc.sweep) / (Math.PI * 0.5) - 1e-9));
  const dTheta = arc.sweep / count;
  const half = dTheta * 0.5;
  const wq = Math.cos(half);
  const rMid = arc.radius / wq;
  const segLen = arc.radius * Math.abs(dTheta);
  const spans: RationalCubicSpan3D[] = [];

  for (let k = 0; k < count; k++) {
    const a0 = arc.startAngle + dTheta * k;
    const a1 = a0 + dTheta;
    const am = (a0 + a1) * 0.5;

    const q0 = v3(
      arc.center[0] + (arc.eX[0] * Math.cos(a0) + arc.eY[0] * Math.sin(a0)) * arc.radius,
      arc.center[1] + (arc.eX[1] * Math.cos(a0) + arc.eY[1] * Math.sin(a0)) * arc.radius,
      arc.center[2] + (arc.eX[2] * Math.cos(a0) + arc.eY[2] * Math.sin(a0)) * arc.radius,
    );
    const q1 = v3(
      arc.center[0] + (arc.eX[0] * Math.cos(am) + arc.eY[0] * Math.sin(am)) * rMid,
      arc.center[1] + (arc.eX[1] * Math.cos(am) + arc.eY[1] * Math.sin(am)) * rMid,
      arc.center[2] + (arc.eX[2] * Math.cos(am) + arc.eY[2] * Math.sin(am)) * rMid,
    );
    const q2 = v3(
      arc.center[0] + (arc.eX[0] * Math.cos(a1) + arc.eY[0] * Math.sin(a1)) * arc.radius,
      arc.center[1] + (arc.eX[1] * Math.cos(a1) + arc.eY[1] * Math.sin(a1)) * arc.radius,
      arc.center[2] + (arc.eX[2] * Math.cos(a1) + arc.eY[2] * Math.sin(a1)) * arc.radius,
    );

    // Exact rational degree elevation from degree 2 (1, wq, 1) to degree 3 (1, w1, w2, 1):
    const denom = 1 + 2 * wq;
    const wElev = denom / 3;
    const p1 = v3(
      (q0[0] + 2 * wq * q1[0]) / denom,
      (q0[1] + 2 * wq * q1[1]) / denom,
      (q0[2] + 2 * wq * q1[2]) / denom,
    );
    const p2 = v3(
      (q2[0] + 2 * wq * q1[0]) / denom,
      (q2[1] + 2 * wq * q1[1]) / denom,
      (q2[2] + 2 * wq * q1[2]) / denom,
    );
    spans.push({ p0: q0, p1, p2, p3: q2, w1: wElev, w2: wElev, length: segLen });
  }
  return spans;
}

interface DirectedStep {
  readonly segIndex: number;
  readonly from: number;
  readonly to: number;
  readonly reversed: boolean;
}

function orderSkeletonChain(
  segments: readonly [number, number][],
  candidateIndices: readonly number[],
): DirectedStep[] | null {
  if (candidateIndices.length === 0) return null;
  const deg = new Map<number, number>();
  for (let i = 0; i < candidateIndices.length; i++) {
    const [a, b] = segments[candidateIndices[i]];
    deg.set(a, (deg.get(a) ?? 0) + 1);
    deg.set(b, (deg.get(b) ?? 0) + 1);
  }

  // Prefer the first degree-1 endpoint when open, otherwise start at first segment's start vertex
  let startVert = segments[candidateIndices[0]][0];
  for (let i = 0; i < candidateIndices.length; i++) {
    const [a, b] = segments[candidateIndices[i]];
    if (deg.get(a) === 1) {
      startVert = a;
      break;
    }
    if (deg.get(b) === 1) {
      startVert = b;
      break;
    }
  }

  const remaining = [...candidateIndices];
  const steps: DirectedStep[] = [];
  let cur = startVert;
  while (remaining.length > 0) {
    const pos = remaining.findIndex(idx => segments[idx][0] === cur || segments[idx][1] === cur);
    if (pos < 0) break;
    const segIndex = remaining.splice(pos, 1)[0];
    const [a, b] = segments[segIndex];
    if (a === cur) {
      steps.push({ segIndex, from: a, to: b, reversed: false });
      cur = b;
    } else {
      steps.push({ segIndex, from: b, to: a, reversed: true });
      cur = a;
    }
  }

  return steps.length > 0 ? steps : null;
}

/**
 * Export an ordered connected 3D skeleton path (any mix of straight lines, exact 3D circular arcs,
 * and 3D cubic Bézier curves) as a SINGLE continuous arc-length-parameterized rational degree-3
 * NURBS `Curve` & `SweepCurvePath` directly consumable by `sweepSolid`, `smoothSweepSolid`,
 * `evaluateCadPart` (`sweep-curve`), `surface-sweep`, `loft` guide rails, and `frame` members!
 */
export function skeletonPathToSweepCurve(
  sketch: Skeleton3DCurveSketch,
  opts: SkeletonSweepCurveOptions = {},
): SkeletonSweepCurveOutcome {
  if (sketch.segments.length === 0 || sketch.points.length < 2) {
    return { ok: false, reason: '3D skeleton path requires at least 2 points and 1 segment.' };
  }
  const curveErr = validateSkeletonCurvesRefusal(sketch.points, sketch.segments, sketch.curves);
  if (curveErr) return { ok: false, reason: curveErr };

  const indices = opts.segmentIndices
    ? opts.segmentIndices.filter(i => Number.isInteger(i) && i >= 0 && i < sketch.segments.length)
    : sketch.segments.map((_, i) => i);

  // Deduplicate identical overlapping segments (same unordered endpoints AND identical curve geometry)
  // so a duplicated open arc/line never creates a fold-back round-trip rail, while distinct arcs
  // sharing two endpoints (e.g. a closed two-arc circle/lens) are preserved.
  const dedupedIndices: number[] = [];
  for (const idx of indices) {
    const [a, b] = sketch.segments[idx];
    const cMeta = sketch.curves?.[idx] ?? null;
    const dup = dedupedIndices.some(prevIdx => {
      const [pa, pb] = sketch.segments[prevIdx];
      const sameOrder = pa === a && pb === b;
      const revOrder = pa === b && pb === a;
      if (!sameOrder && !revOrder) return false;
      const pMeta = sketch.curves?.[prevIdx] ?? null;
      if (!cMeta && !pMeta) return true;
      if (!cMeta || !pMeta || cMeta.kind !== pMeta.kind) return false;
      if (cMeta.kind === 'arc' && pMeta.kind === 'arc') {
        const arcA = resolveSkeletonArc3D(sketch.points[a], sketch.points[b], cMeta);
        const arcB = resolveSkeletonArc3D(sketch.points[pa], sketch.points[pb], pMeta);
        if (arcA && arcB) {
          const scaleTol = Math.max(1e-6, Math.min(1e-3, 1e-5 * Math.max(arcA.radius, arcB.radius)));
          return dist3(arcA.mid, arcB.mid) <= scaleTol;
        }
        const chordScale = Math.max(1e-6, 1e-5 * dist3(sketch.points[a], sketch.points[b]));
        return Boolean(cMeta.mid && pMeta.mid && dist3(cMeta.mid, pMeta.mid) <= chordScale);
      }
      if (cMeta.kind === 'cubic-bezier' && pMeta.kind === 'cubic-bezier') {
        const c1 = revOrder ? cMeta.c2 : cMeta.c1;
        const c2 = revOrder ? cMeta.c1 : cMeta.c2;
        const chordScale = Math.max(1e-6, 1e-5 * dist3(sketch.points[a], sketch.points[b]));
        return dist3(c1, pMeta.c1) <= chordScale && dist3(c2, pMeta.c2) <= chordScale;
      }
      return false;
    });
    if (!dup) dedupedIndices.push(idx);
  }

  const steps = orderSkeletonChain(sketch.segments, dedupedIndices);
  if (!steps || steps.length === 0) {
    return { ok: false, reason: 'Could not order 3D skeleton segments into a connected path.' };
  }

  const spans: RationalCubicSpan3D[] = [];
  let startTangent: V3 | null = null;

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const pFrom = sketch.points[step.from];
    const pTo = sketch.points[step.to];
    if (!pFrom || !pTo) return { ok: false, reason: 'Missing segment endpoint coordinates.' };
    const curveMeta = sketch.curves?.[step.segIndex] ?? null;

    if (curveMeta?.kind === 'cubic-bezier') {
      const c1 = step.reversed ? curveMeta.c2 : curveMeta.c1;
      const c2 = step.reversed ? curveMeta.c1 : curveMeta.c2;
      const segLen = Math.max(1e-4, cubicBezier3DArcLength(pFrom, c1, c2, pTo));
      if (!startTangent) {
        startTangent = unit3(evaluateCubicBezierDerivative3D(pFrom, c1, c2, pTo, 0)) ?? unit3(sub(pTo, pFrom));
      }
      spans.push({ p0: pFrom, p1: c1, p2: c2, p3: pTo, w1: 1, w2: 1, length: segLen });
    } else if (curveMeta?.kind === 'arc') {
      const rawA = sketch.points[sketch.segments[step.segIndex][0]];
      const rawB = sketch.points[sketch.segments[step.segIndex][1]];
      const rawArc = resolveSkeletonArc3D(rawA, rawB, curveMeta);
      if (!rawArc) return { ok: false, reason: `Segment ${step.segIndex} has invalid 3D arc data.` };
      const orientedArc = step.reversed ? solve3DArcThroughPoints(pFrom, rawArc.mid, pTo) : rawArc;
      if (!orientedArc) return { ok: false, reason: `Segment ${step.segIndex} reversed 3D arc failed.` };
      if (!startTangent) {
        startTangent = unit3(evaluate3DArcTangent(orientedArc, 0)) ?? unit3(sub(pTo, pFrom));
      }
      spans.push(...arc3DToRationalCubicSpans(orientedArc));
    } else {
      const segLen = dist3(pFrom, pTo);
      if (segLen < 1e-6) continue;
      if (!startTangent) {
        startTangent = scale3(sub(pTo, pFrom), 1 / segLen);
      }
      spans.push({
        p0: pFrom,
        p1: lerp3(pFrom, pTo, 1 / 3),
        p2: lerp3(pFrom, pTo, 2 / 3),
        p3: pTo,
        w1: 1,
        w2: 1,
        length: segLen,
      });
    }
  }

  if (spans.length === 0) {
    return { ok: false, reason: '3D skeleton path collapsed to zero length.' };
  }

  let totalLengthMm = 0;
  for (let i = 0; i < spans.length; i++) totalLengthMm += spans[i].length;
  if (!(totalLengthMm > 1e-6)) {
    return { ok: false, reason: '3D skeleton path has zero total length.' };
  }

  // Assemble clamped degree-3 rational NURBS curve. When consecutive polynomial spans meet with G1
  // tangent continuity (e.g. 3D splines), match knot interval widths to handle lengths so velocity
  // is exactly C1 across every interior knot without altering the 3D Bezier geometry (#5423).
  const spanWidths: number[] = spans.map(sp => sp.length);
  for (let i = 1; i < spans.length; i++) {
    const prev = spans[i - 1], curr = spans[i];
    if (prev.w1 !== 1 || prev.w2 !== 1 || curr.w1 !== 1 || curr.w2 !== 1) continue;
    const vL = sub(prev.p3, prev.p2);
    const vR = sub(curr.p1, curr.p0);
    const lenL = len3(vL), lenR = len3(vR);
    if (!(lenL > 1e-9 && lenR > 1e-9)) continue;
    const cos = (vL[0] * vR[0] + vL[1] * vR[1] + vL[2] * vR[2]) / (lenL * lenR);
    const ratio = lenR / lenL;
    if (cos > 1 - 1e-6 && ratio >= 0.01 && ratio <= 100) {
      spanWidths[i] = spanWidths[i - 1] * ratio;
    }
  }
  let totalSpanWidth = 0;
  for (let i = 0; i < spanWidths.length; i++) totalSpanWidth += spanWidths[i];

  const controlPoints: Point[] = [[spans[0].p0[0], spans[0].p0[1], spans[0].p0[2]]];
  const weights: number[] = [1];
  const knots: number[] = [0, 0, 0, 0];
  let accum = 0;

  for (let i = 0; i < spans.length; i++) {
    const sp = spans[i];
    controlPoints.push(
      [sp.p1[0], sp.p1[1], sp.p1[2]],
      [sp.p2[0], sp.p2[1], sp.p2[2]],
      [sp.p3[0], sp.p3[1], sp.p3[2]],
    );
    weights.push(sp.w1, sp.w2, 1);
    accum += spanWidths[i];
    const u = i === spans.length - 1 ? 1 : accum / totalSpanWidth;
    if (i === spans.length - 1) {
      knots.push(1, 1, 1, 1);
    } else {
      knots.push(u, u, u);
    }
  }

  const closed = dist3(spans[0].p0, spans[spans.length - 1].p3) < 1e-5;
  const startFrame = buildOrthonormalFrame(spans[0].p0, startTangent ?? [0, 0, 1]);
  const path: SweepCurvePath = {
    degree: 3,
    knots: [...knots],
    controlPoints: controlPoints.map(p => [p[0], p[1], p[2]]),
    weights: [...weights],
  };
  const curve: Curve = {
    kind: 'curve',
    id: opts.id ?? 'skeleton_path',
    degree: 3,
    knots,
    controlPoints,
    weights,
  };

  return {
    ok: true,
    curve,
    path,
    totalLengthMm,
    closed,
    startFrame,
    traversedSegmentIndices: steps.map(s => s.segIndex),
  };
}

export type SkeletonPatchCurvesOutcome =
  | { readonly ok: true; readonly curves: Curve[]; readonly closed: boolean; readonly traversedSegmentIndices: readonly number[] }
  | { readonly ok: false; readonly reason: string };

/**
 * Convert an ordered 3D skeleton loop (mix of straight lines, 3D circular arcs, and 3D cubic Béziers)
 * into individual `@barocss/cad` NURBS boundary `Curve[]` for live `surface-patch` evaluation (#5417).
 */
export function skeletonPathToPatchCurves(
  sketch: Skeleton3DCurveSketch,
  opts: { readonly segmentIndices?: readonly number[]; readonly idPrefix?: string } = {},
): SkeletonPatchCurvesOutcome {
  if (sketch.segments.length === 0 || sketch.points.length < 2) {
    return { ok: false, reason: '3D skeleton patch requires at least 2 points and 1 segment.' };
  }
  const curveErr = validateSkeletonCurvesRefusal(sketch.points, sketch.segments, sketch.curves);
  if (curveErr) return { ok: false, reason: curveErr };

  const indices = opts.segmentIndices
    ? opts.segmentIndices.filter(i => Number.isInteger(i) && i >= 0 && i < sketch.segments.length)
    : sketch.segments.map((_, i) => i);

  const steps = orderSkeletonChain(sketch.segments, indices);
  if (!steps || steps.length < 2) {
    return { ok: false, reason: 'Could not order 3D skeleton segments into a connected boundary loop.' };
  }

  const prefix = opts.idPrefix ?? 'skeleton_patch';
  const curves: Curve[] = [];
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const pFrom = sketch.points[step.from];
    const pTo = sketch.points[step.to];
    if (!pFrom || !pTo) return { ok: false, reason: 'Missing segment endpoint coordinates.' };
    const curveMeta = sketch.curves?.[step.segIndex] ?? null;

    if (curveMeta?.kind === 'cubic-bezier') {
      const c1 = step.reversed ? curveMeta.c2 : curveMeta.c1;
      const c2 = step.reversed ? curveMeta.c1 : curveMeta.c2;
      curves.push({
        kind: 'curve',
        id: `${prefix}_${i}`,
        degree: 3,
        knots: [0, 0, 0, 0, 1, 1, 1, 1],
        controlPoints: [
          [pFrom[0], pFrom[1], pFrom[2]],
          [c1[0], c1[1], c1[2]],
          [c2[0], c2[1], c2[2]],
          [pTo[0], pTo[1], pTo[2]],
        ],
        weights: [1, 1, 1, 1],
      });
    } else if (curveMeta?.kind === 'arc') {
      const rawA = sketch.points[sketch.segments[step.segIndex][0]];
      const rawB = sketch.points[sketch.segments[step.segIndex][1]];
      const rawArc = resolveSkeletonArc3D(rawA, rawB, curveMeta);
      if (!rawArc) return { ok: false, reason: `Segment ${step.segIndex} has invalid 3D arc data.` };
      const orientedArc = step.reversed ? solve3DArcThroughPoints(pFrom, rawArc.mid, pTo) : rawArc;
      if (!orientedArc) return { ok: false, reason: `Segment ${step.segIndex} reversed 3D arc failed.` };
      const spans = arc3DToRationalCubicSpans(orientedArc);
      let totalLen = 0;
      for (const sp of spans) totalLen += sp.length;
      const controlPoints: Point[] = [[spans[0].p0[0], spans[0].p0[1], spans[0].p0[2]]];
      const weights: number[] = [1];
      const knots: number[] = [0, 0, 0, 0];
      let acc = 0;
      for (let si = 0; si < spans.length; si++) {
        const sp = spans[si];
        controlPoints.push(
          [sp.p1[0], sp.p1[1], sp.p1[2]],
          [sp.p2[0], sp.p2[1], sp.p2[2]],
          [sp.p3[0], sp.p3[1], sp.p3[2]],
        );
        weights.push(sp.w1, sp.w2, 1);
        acc += sp.length;
        const u = si === spans.length - 1 ? 1 : acc / Math.max(1e-9, totalLen);
        if (si === spans.length - 1) knots.push(1, 1, 1, 1);
        else knots.push(u, u, u);
      }
      curves.push({
        kind: 'curve',
        id: `${prefix}_${i}`,
        degree: 3,
        knots,
        controlPoints,
        weights,
      });
    } else {
      if (dist3(pFrom, pTo) < 1e-6) continue;
      curves.push({
        kind: 'curve',
        id: `${prefix}_${i}`,
        degree: 1,
        knots: [0, 0, 1, 1],
        controlPoints: [[pFrom[0], pFrom[1], pFrom[2]], [pTo[0], pTo[1], pTo[2]]],
        weights: [1, 1],
      });
    }
  }

  if (curves.length < 2) {
    return { ok: false, reason: '3D skeleton patch requires at least 2 non-degenerate boundary curves.' };
  }
  const firstPt = curves[0].controlPoints[0];
  const lastCurve = curves[curves.length - 1];
  const lastPt = lastCurve.controlPoints[lastCurve.controlPoints.length - 1];
  const closed = dist3(
    [firstPt[0], firstPt[1], firstPt[2]],
    [lastPt[0], lastPt[1], lastPt[2]],
  ) < 1e-4;
  return { ok: true, curves, closed, traversedSegmentIndices: steps.map(s => s.segIndex) };
}

export type SkeletonPlanarProfileOutcome =
  | {
      readonly ok: true;
      readonly plane: { readonly origin: V3; readonly normal: V3; readonly xAxis: V3 };
      readonly segments: LoopSegment[];
      readonly outline: SketchOutline;
      readonly maxDeviationMm: number;
    }
  | {
      readonly ok: false;
      readonly code: 'NON_PLANAR_3D_LOOP' | 'INVALID_LOOP';
      readonly reason: string;
      readonly maxDeviationMm?: number;
    };

/**
 * Extract an exact analytic 2D planar sketch profile (`LoopSegment[]` + `SketchOutline`) from a closed
 * 3D skeleton loop, preserving planar 3D cubic Béziers (`kind: 'nurbs'`) and circular arcs (`kind: 'arc'`).
 * Refuses out-of-plane 3D Bézier/arc loops with `NON_PLANAR_3D_LOOP` instead of silently flattening them (#5417).
 */
export function skeletonLoopToPlanarSketchProfile(
  sketch: Skeleton3DCurveSketch,
  opts: { readonly segmentIndices?: readonly number[]; readonly planarityTolMm?: number } = {},
): SkeletonPlanarProfileOutcome {
  const tol = opts.planarityTolMm ?? 1e-2;
  if (!Number.isFinite(tol) || tol <= 0) {
    return { ok: false, code: 'INVALID_LOOP', reason: 'planarityTolMm must be a positive finite number.' };
  }
  const curveErr = validateSkeletonCurvesRefusal(sketch.points, sketch.segments, sketch.curves);
  if (curveErr) return { ok: false, code: 'INVALID_LOOP', reason: curveErr };

  const indices = opts.segmentIndices
    ? opts.segmentIndices.filter(i => Number.isInteger(i) && i >= 0 && i < sketch.segments.length)
    : sketch.segments.map((_, i) => i);
  const steps = orderSkeletonChain(sketch.segments, indices);
  if (!steps || steps.length < 2) {
    return { ok: false, code: 'INVALID_LOOP', reason: 'A closed 3D loop requires at least 2 connected segments.' };
  }
  const firstPt = sketch.points[steps[0].from];
  const lastPt = sketch.points[steps[steps.length - 1].to];
  if (!firstPt || !lastPt || dist3(firstPt, lastPt) > Math.max(1e-4, tol)) {
    return { ok: false, code: 'INVALID_LOOP', reason: '3D skeleton loop must be closed to extract an extrude profile.' };
  }

  // Collect ALL geometric witness points including Bézier control points and arc midpoints.
  const allPts: V3[] = [];
  const resolvedArcs = new Map<number, Arc3D>();
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const pFrom = sketch.points[step.from];
    const pTo = sketch.points[step.to];
    allPts.push(pFrom);
    const meta = sketch.curves?.[step.segIndex] ?? null;
    if (meta?.kind === 'cubic-bezier') {
      allPts.push(meta.c1, meta.c2);
    } else if (meta?.kind === 'arc') {
      const rawA = sketch.points[sketch.segments[step.segIndex][0]];
      const rawB = sketch.points[sketch.segments[step.segIndex][1]];
      const rawArc = resolveSkeletonArc3D(rawA, rawB, meta);
      if (!rawArc) return { ok: false, code: 'INVALID_LOOP', reason: `Segment ${step.segIndex} has invalid 3D arc data.` };
      const oriented = step.reversed ? solve3DArcThroughPoints(pFrom, rawArc.mid, pTo) : rawArc;
      if (!oriented) return { ok: false, code: 'INVALID_LOOP', reason: `Segment ${step.segIndex} reversed 3D arc failed.` };
      resolvedArcs.set(i, oriented);
      allPts.push(oriented.mid);
    }
  }

  if (allPts.length < 3) {
    return { ok: false, code: 'INVALID_LOOP', reason: 'Loop has fewer than 3 defining points.' };
  }
  let ox = 0, oy = 0, oz = 0;
  for (const p of allPts) { ox += p[0]; oy += p[1]; oz += p[2]; }
  const origin: V3 = [ox / allPts.length, oy / allPts.length, oz / allPts.length];

  // Find pair of vectors from origin with largest cross product to define the exact loop plane normal.
  let bestNormal: V3 | null = null;
  let bestArea2 = 0;
  for (let i = 0; i < allPts.length; i++) {
    const u = sub(allPts[i], origin);
    for (let j = i + 1; j < allPts.length; j++) {
      const cr = cross(u, sub(allPts[j], origin));
      const a2 = cr[0] * cr[0] + cr[1] * cr[1] + cr[2] * cr[2];
      if (a2 > bestArea2) {
        bestArea2 = a2;
        const l = Math.sqrt(a2);
        bestNormal = [cr[0] / l, cr[1] / l, cr[2] / l];
      }
    }
  }
  if (!bestNormal || bestArea2 < 1e-12) {
    return { ok: false, code: 'INVALID_LOOP', reason: '3D loop is degenerate (collinear points).' };
  }

  let maxDev = 0;
  for (const p of allPts) {
    const dev = Math.abs(dot(sub(p, origin), bestNormal));
    if (dev > maxDev) maxDev = dev;
  }
  if (maxDev > tol) {
    return {
      ok: false,
      code: 'NON_PLANAR_3D_LOOP',
      maxDeviationMm: maxDev,
      reason: `Non-planar 3D curve loop (max out-of-plane deviation ${maxDev.toFixed(3)} mm > ${tol} mm). Use Surface Patch + Thicken instead.`,
    };
  }

  const firstChord = sub(sketch.points[steps[0].to], sketch.points[steps[0].from]);
  const xProj: V3 = [
    firstChord[0] - dot(firstChord, bestNormal) * bestNormal[0],
    firstChord[1] - dot(firstChord, bestNormal) * bestNormal[1],
    firstChord[2] - dot(firstChord, bestNormal) * bestNormal[2],
  ];
  const xAxis = unit3(xProj) ?? buildOrthonormalFrame(origin, bestNormal).xAxis;
  const yAxis = unit3(cross(bestNormal, xAxis))!;
  const to2D = (p: V3): [number, number] => {
    const rel = sub(p, origin);
    return [dot(rel, xAxis), dot(rel, yAxis)];
  };

  const segments: LoopSegment[] = [];
  const outlinePts: [number, number][] = [];
  const bulges: number[] = [];
  const beziers: ({ cp1: [number, number]; cp2: [number, number] } | null)[] = [];
  let hasCurve = false;

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const pFrom = sketch.points[step.from];
    const pTo = sketch.points[step.to];
    const p0 = to2D(pFrom);
    const p1 = to2D(pTo);
    outlinePts.push(p0);
    const meta = sketch.curves?.[step.segIndex] ?? null;

    if (meta?.kind === 'cubic-bezier') {
      hasCurve = true;
      const c1 = to2D(step.reversed ? meta.c2 : meta.c1);
      const c2 = to2D(step.reversed ? meta.c1 : meta.c2);
      segments.push({
        kind: 'nurbs',
        start: p0,
        degree: 3,
        knots: [0, 0, 0, 0, 1, 1, 1, 1],
        controlPoints: [p0, c1, c2, p1],
        weights: [1, 1, 1, 1],
      });
      bulges.push(0);
      beziers.push({ cp1: c1, cp2: c2 });
    } else if (meta?.kind === 'arc') {
      hasCurve = true;
      const arc = resolvedArcs.get(i)!;
      const center = to2D(arc.center);
      const signedSweep = dot(arc.normal, bestNormal) >= 0 ? arc.sweep : -arc.sweep;
      const direction: 'ccw' | 'cw' = signedSweep >= 0 ? 'ccw' : 'cw';
      segments.push({ kind: 'arc', start: p0, end: p1, center, direction });
      bulges.push(Math.tan(signedSweep / 4));
      beziers.push(null);
    } else {
      segments.push({ kind: 'line', start: p0, end: p1 });
      bulges.push(0);
      beziers.push(null);
    }
  }

  const outline: SketchOutline = {
    points: outlinePts,
    ...(hasCurve ? { bulges } : {}),
    ...(beziers.some(Boolean) ? { beziers } : {}),
  };

  return {
    ok: true,
    plane: { origin, normal: bestNormal, xAxis },
    segments,
    outline,
    maxDeviationMm: maxDev,
  };
}
