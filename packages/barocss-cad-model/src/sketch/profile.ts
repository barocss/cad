// Sketch geometry shared by the viewport, the sketch panel and Finish sketch.
// An outline is a closed chain of points; segment i runs from point i to point i+1 and is a line
// (bulge 0) or a circular arc. Bulge is the DXF convention: tan(sweep / 4), positive = counter-clockwise.
import { diagnoseXYNumericalSketchMobility, solveXYNumericalSketchPoints, type XYNumericalSketchDocumentV0 } from '@barocss/cad';
import { ruleTerms, type SketchRule } from './terms';
import type { SketchLinearPattern } from './linearPattern';
import { rectilinearConflict } from './conflict';
import type { FixedTriangleSeed } from './fixedTriangleLength';
import { endpointPerpendicular, endpointRuleProblem } from './endpointPerpendicular';
import { bezierPoint, cubicBezierToNurbsSegment, wellFormedBezierSegment } from './bezier';
import type { SketchBezierSegment } from './types';
import { r6 as snap } from '../util/round';

export type P2 = [number, number];
export type LoopSegment =
  | { kind: 'line'; start: P2; end?: P2 }
  | { kind: 'arc'; start: P2; end?: P2; center: P2; direction: 'ccw' | 'cw' }
  | { kind: 'nurbs'; start: P2; degree: number; knots: number[]; controlPoints: P2[]; weights?: number[] };

const sub = (a: P2, b: P2): P2 => [a[0] - b[0], a[1] - b[1]];
const cross = (a: P2, b: P2) => a[0] * b[1] - a[1] * b[0];
/** v on the 1e-6 mm grid (never −0). */

/** Bulge of the arc from a to b that passes through p; 0 when p is (nearly) on the chord line. */
export function bulgeThrough(a: P2, b: P2, p: P2): number {
  const pa = sub(a, p), pb = sub(b, p);
  const chord = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (chord < 1e-9 || Math.abs(cross(sub(b, a), sub(p, a))) / chord < chord * 0.02) return 0;
  const inscribed = Math.acos(Math.max(-1, Math.min(1, (pa[0] * pb[0] + pa[1] * pb[1]) / (Math.hypot(...pa) * Math.hypot(...pb)))));
  // A counter-clockwise arc from a to b bulges to the right of the chord.
  const sign = cross(sub(b, a), sub(p, a)) < 0 ? 1 : -1;
  return sign / Math.tan(inscribed / 2);
}

export interface Arc { center: P2; radius: number; start: number; sweep: number }
/** Centre, radius and signed sweep of the arc a→b with this bulge. */
export function arcOf(a: P2, b: P2, bulge: number): Arc {
  const c = Math.hypot(b[0] - a[0], b[1] - a[1]); const m: P2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const n: P2 = [-(b[1] - a[1]) / c, (b[0] - a[0]) / c]; // left normal of the chord
  const d = (c / 2) * (1 - bulge * bulge) / (2 * bulge);
  const center: P2 = [m[0] + n[0] * d, m[1] + n[1] * d];
  return { center, radius: Math.hypot(a[0] - center[0], a[1] - center[1]), start: Math.atan2(a[1] - center[1], a[0] - center[0]), sweep: 4 * Math.atan(bulge) };
}
export function radiusToBulge(a: P2, b: P2, radius: number, sign: number): number | null {
  const halfChord = Math.hypot(b[0] - a[0], b[1] - a[1]) / 2;
  if (!Number.isFinite(halfChord) || halfChord <= 0 || !Number.isFinite(radius)
    || radius <= 0 || radius < halfChord - 1e-9) return null;
  const sagitta = radius - Math.sqrt(Math.max(0, radius * radius - halfChord * halfChord));
  const magnitude = sagitta / halfChord;
  // A cancelled sagitta is not a line edit. Never return zero or non-finite arc data.
  if (!(magnitude > 0 && magnitude <= 1)) return null;
  return sign < 0 ? -magnitude : magnitude;
}

/** Points along one segment, excluding its end point. */
export function sampleSegment(
  a: P2,
  b: P2,
  bulge: number,
  perQuarter = 8,
  bezier?: SketchBezierSegment | null,
): P2[] {
  if (bezier && wellFormedBezierSegment(bezier)) {
    const poles: readonly P2[] = [a, bezier.cp1, bezier.cp2, b];
    const steps = Math.max(8, perQuarter * 2);
    return Array.from({ length: steps }, (_, i) => (i === 0 ? a : bezierPoint(poles, i / steps)));
  }
  if (!bulge) return [a];
  const arc = arcOf(a, b, bulge); const steps = Math.max(2, Math.ceil(Math.abs(arc.sweep) / (Math.PI / 2) * perQuarter));
  return Array.from({ length: steps }, (_, i) => {
    const t = arc.start + arc.sweep * i / steps; return [arc.center[0] + arc.radius * Math.cos(t), arc.center[1] + arc.radius * Math.sin(t)] as P2;
  });
}
export function sampleOutline(
  points: P2[],
  bulges: number[] | undefined,
  closed: boolean,
  beziers?: readonly (SketchBezierSegment | null)[],
): P2[] {
  const n = points.length, out: P2[] = [];
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    out.push(...sampleSegment(points[i], points[(i + 1) % n], bulges?.[i] ?? 0, 8, beziers?.[i] ?? null));
  }
  if (!closed && n) out.push(points[n - 1]);
  return out;
}
export { signedArea } from '../engine/geom2';

export function outlineSegments(
  points: P2[],
  bulges: number[] | undefined,
  beziers?: readonly (SketchBezierSegment | null)[],
): LoopSegment[] {
  return points.map((start, i) => {
    const end = points[(i + 1) % points.length];
    const bez = beziers?.[i];
    if (bez && wellFormedBezierSegment(bez)) {
      return cubicBezierToNurbsSegment(start, bez.cp1, bez.cp2, end);
    }
    const b = bulges?.[i] ?? 0; if (!b) return { kind: 'line', start };
    const arc = arcOf(start, end, b);
    // The centre is kept at full precision: the kernel requires both ends on one circle within 1e-7 mm.
    return { kind: 'arc', start, center: arc.center, direction: b > 0 ? 'ccw' : 'cw' };
  });
}

export function openOutlineSegments(
  points: P2[],
  bulges: number[] | undefined,
  beziers?: readonly (SketchBezierSegment | null)[],
): LoopSegment[] {
  const out: LoopSegment[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const start = points[i], end = points[i + 1], bez = beziers?.[i];
    if (bez && wellFormedBezierSegment(bez)) {
      out.push(cubicBezierToNurbsSegment(start, bez.cp1, bez.cp2, end));
      continue;
    }
    const b = bulges?.[i] ?? 0;
    if (!b) out.push({ kind: 'line', start, end });
    else {
      const arc = arcOf(start, end, b);
      out.push({ kind: 'arc', start, end, center: arc.center, direction: b > 0 ? 'ccw' : 'cw' });
    }
  }
  return out;
}

/** A straight slot: two centres, a width; semicircular ends. */
export function slotSegments(a: P2, b: P2, r: number): LoopSegment[] {
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]); const u: P2 = [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; const n: P2 = [-u[1], u[0]];
  const at = (c: P2, s: number): P2 => [c[0] + n[0] * r * s || 0, c[1] + n[1] * r * s || 0]; // unrounded: ends stay on their circles
  return [
    { kind: 'line', start: at(a, -1) }, { kind: 'arc', start: at(b, -1), center: b, direction: 'ccw' },
    { kind: 'line', start: at(b, 1) }, { kind: 'arc', start: at(a, 1), center: a, direction: 'ccw' },
  ];
}
export function sampleSlot(a: P2, b: P2, r: number, perQuarter = 12): P2[] {
  const segs = slotSegments(a, b, r), out: P2[] = [];
  segs.forEach((s, i) => {
    const end = segs[(i + 1) % segs.length].start;
    if (s.kind === 'line') out.push(s.start);
    else if (s.kind === 'arc') { const t0 = Math.atan2(s.start[1] - s.center[1], s.start[0] - s.center[0]); for (let k = 0; k < perQuarter * 2; k++) { const t = t0 + Math.PI * k / (perQuarter * 2); out.push([s.center[0] + r * Math.cos(t), s.center[1] + r * Math.sin(t)]); } }
    void end;
  });
  return out;
}

// ---- Constraint solving ------------------------------------------------------------------------
// The kernel's numerical sketch solver works on points and straight segments. An arc becomes its
// centre point plus two radius segments (centre → start, centre → end) held equal; tangency is a
// ±90° angle between a line and a radius (0° / 180° between two radii); a radius lock is a length.

/** Arc pairs are [lower segment index, higher segment index]. */
export type ArcPair = [number, number];
export interface OutlineConstraints {
  lengths?: Record<number, number>; radii?: Record<number, number>; tangents?: number[];
  /** Same radius (radius segments held equal) and same centre (centre points coincident). */
  equalRadii?: ArcPair[]; concentric?: ArcPair[];
  /** Horizontal / vertical straight edges (default: as drawn, see inferredHV); explicit rules (see terms.ts). */
  hv?: { h: number[]; v: number[] }; rules?: SketchRule[];
  /** Centres of circles positioned by the rules (cdist / cdx / cdy), and their radii (for tangents). */
  circles?: P2[]; circleRadii?: number[];
  /** 1D linear patterns derived from attached seed circles (for pcdx / pcdy copy-driven constraints). */
  patterns?: SketchLinearPattern[];
}
/** Per-constraint maximum absolute residual from the kernel's final residual check. */
export interface ConstraintResidualSummary {
  maxAbs: number;
  unit: 'mm' | 'rad';
  tolerance: number;
}
/** Explicit solver profile, rank/DOF, residual, and tolerance diagnostics from the kernel report. */
export interface SolveDiagnostics {
  profile: XYNumericalSketchDocumentV0['profile'];
  unknowns: number;
  redundantRows: number;
  status: 'under-defined' | 'fully-defined' | 'redundant';
  maxLinearResidualMM: number;
  maxAngularResidualRad: number;
  objective: number;
  rankThreshold: number;
  iterations: number;
  evaluations: number;
  tolerances: { linear: number; angular: number; rankRelative: number };
  residualsByConstraint: Record<string, ConstraintResidualSummary>;
}
export type SolveFailureClassification = 'inconsistent' | 'unsolved' | 'invalid';
/** `rows`: scalar equations; more rows than `rank` means some constraints are redundant (over-defined). */
export interface SolveReport {
  ok: true;
  dof: number;
  rank: number;
  rows: number;
  points: P2[];
  bulges: number[];
  circles: P2[];
  recoveredFixedTriangle?: true;
  diagnostics?: SolveDiagnostics;
}
/** `conflict`: the constraints are provably contradictory, not merely unsolved. */
export type SolveResult = SolveReport | { ok: false; reason: string; conflict?: true; classification?: SolveFailureClassification };

/** Horizontal / vertical straight edges as drawn (exact coordinate equality on the 1 mm snap). */
export function inferredHV(
  points: P2[],
  bulges?: number[],
  beziers?: readonly (SketchBezierSegment | null)[],
): { h: number[]; v: number[] } {
  const h: number[] = [], v: number[] = [], n = points.length;
  for (let i = 0; i < n; i++) {
    if (bulges?.[i] || beziers?.[i]) continue;
    const a = points[i], b = points[(i + 1) % n]; if (a[1] === b[1]) h.push(i); else if (a[0] === b[0]) v.push(i);
  }
  return { h, v };
}

const angle = (v: P2) => Math.atan2(v[1], v[0]);
const wrap = (a: number) => { const w = Math.atan2(Math.sin(a), Math.cos(a)); return w === -Math.PI ? Math.PI : w; };

/** Directions meeting at joint j (segment j−1 in, segment j out) as solver segment ids and current vectors. */
function jointSides(points: P2[], bulges: number[], j: number) {
  const n = points.length, a = (j - 1 + n) % n, b = j;
  const centre = (i: number) => arcOf(points[i], points[(i + 1) % n], bulges[i]).center;
  const into = bulges[a] ? { id: 'rb' + a, v: sub(points[j], centre(a)), arc: true } : { id: 's' + a, v: sub(points[j], points[a]), arc: false };
  const out = bulges[b] ? { id: 'ra' + b, v: sub(points[j], centre(b)), arc: true } : { id: 's' + b, v: sub(points[(j + 1) % n], points[j]), arc: false };
  return { into, out };
}
/** Tangency target at a joint: line/arc → ±90°, arc/arc → 0 or 180°, whichever is nearest the drawing. */
function tangentTarget(points: P2[], bulges: number[], j: number) {
  const { into, out } = jointSides(points, bulges, j);
  if (!into.arc && !out.arc) return null;
  const current = wrap(angle(out.v) - angle(into.v));
  const options = into.arc && out.arc ? [0, Math.PI] : [Math.PI / 2, -Math.PI / 2];
  const target = options.reduce((best, o) => Math.abs(wrap(current - o)) < Math.abs(wrap(current - best)) ? o : best);
  return { a: into.id, b: out.id, target, deviation: Math.abs(wrap(current - target)) };
}
/** Joints next to an arc that are drawn within `toleranceRad` of tangent. */
export function inferTangents(points: P2[], bulges: number[] | undefined, toleranceRad = 12 * Math.PI / 180): number[] {
  if (!bulges?.some(Boolean)) return [];
  return points.flatMap((_, j) => { const t = tangentTarget(points, bulges, j); return t && t.deviation <= toleranceRad ? [j] : []; });
}
/** Every pair of arcs in an outline, lower index first. */
export function arcPairs(bulges: number[] | undefined): ArcPair[] {
  const arcs = (bulges ?? []).flatMap((b, i) => b ? [i] : []);
  return arcs.flatMap((a, k) => arcs.slice(k + 1).map(b => [a, b] as ArcPair));
}
export const samePair = (p: ArcPair, q: ArcPair) => p[0] === q[0] && p[1] === q[1];
/** Arc pairs drawn with nearly the same radius (within 3 % or 0.5 mm) or centre (within 5 % of the radius or 1.5 mm). */
export function inferArcRelations(points: P2[], bulges: number[] | undefined): { equalRadii: ArcPair[]; concentric: ArcPair[] } {
  const n = points.length, arc = (i: number) => arcOf(points[i], points[(i + 1) % n], bulges![i]);
  const equalRadii: ArcPair[] = [], concentric: ArcPair[] = [];
  for (const [a, b] of arcPairs(bulges)) {
    const A = arc(a), B = arc(b), r = Math.min(A.radius, B.radius);
    if (Math.abs(A.radius - B.radius) <= Math.max(0.5, 0.03 * r)) equalRadii.push([a, b]);
    if (Math.hypot(A.center[0] - B.center[0], A.center[1] - B.center[1]) <= Math.max(1.5, 0.05 * r)) concentric.push([a, b]);
  }
  return { equalRadii, concentric };
}
export const canBeTangent = (points: P2[], bulges: number[] | undefined, j: number) => !!bulges && tangentTarget(points, bulges, j) !== null;

/** The same authored constraint system serves solving and read-only diagnosis. */
function outlineSystem(points: P2[], c: OutlineConstraints, bulgesIn?: number[]) {
  const n = points.length, bulges = points.map((_, i) => bulgesIn?.[i] ?? 0), arcs = bulges.flatMap((b, i) => b ? [i] : []);
  if (c.rules?.some(rule => endpointRuleProblem(rule, points, bulges))) return null;
  // Points = outline + one centre per arc; segments = lines + two radii per arc. Both are n + arcs.
  const extra = ruleTerms(c.rules ?? [], points, bulges, c.circles ?? [], c.circleRadii ?? [], c.patterns ?? []);
  // (The kernel's -v1 sketch profile: 64 points, 64 segments, 128 constraints.)
  if (n + arcs.length + extra.points.length > 64 || n + arcs.length + extra.segments.length > 64) return null;
  const centres = new Map(arcs.map(i => [i, arcOf(points[i], points[(i + 1) % n], bulges[i]).center]));
  const straight = (i: number) => i >= 0 && i < n && !bulges[i];
  const hv = c.hv ? { h: c.hv.h.filter(straight), v: c.hv.v.filter(straight) } : inferredHV(points, bulges);
  const segments = [
    ...points.flatMap((_, i) => bulges[i] ? [] : [{ id: 's' + i, startPointId: 'p' + i, endPointId: 'p' + ((i + 1) % n) }]),
    ...arcs.flatMap(i => [{ id: 'ra' + i, startPointId: 'c' + i, endPointId: 'p' + i }, { id: 'rb' + i, startPointId: 'c' + i, endPointId: 'p' + ((i + 1) % n) }]),
    ...extra.segments,
  ];
  type Constraint = XYNumericalSketchDocumentV0['constraints'][number];
  const constraints: Constraint[] = [
    { id: 'anchor', kind: 'fixed', pointId: 'p0', target: points[0] },
    ...hv.h.map((i): Constraint => ({ id: 'h' + i, kind: 'horizontal', segmentId: 's' + i })),
    ...hv.v.map((i): Constraint => ({ id: 'v' + i, kind: 'vertical', segmentId: 's' + i })),
    ...Object.entries(c.lengths ?? {}).filter(([i]) => !bulges[+i]).map(([i, length]): Constraint => ({ id: 'l' + i, kind: 'length', segmentId: 's' + i, length })),
    ...arcs.map((i): Constraint => ({ id: 'e' + i, kind: 'equal-length', segmentA: 'ra' + i, segmentB: 'rb' + i })),
    ...Object.entries(c.radii ?? {}).filter(([i]) => bulges[+i]).map(([i, length]): Constraint => ({ id: 'r' + i, kind: 'length', segmentId: 'ra' + i, length })),
    ...(c.equalRadii ?? []).filter(([a, b]) => bulges[a] && bulges[b]).map(([a, b]): Constraint => ({ id: `q${a}_${b}`, kind: 'equal-length', segmentA: 'ra' + a, segmentB: 'ra' + b })),
    ...(c.concentric ?? []).filter(([a, b]) => bulges[a] && bulges[b]).map(([a, b]): Constraint => ({ id: `o${a}_${b}`, kind: 'coincident', pointA: 'c' + a, pointB: 'c' + b })),
    ...(c.tangents ?? []).flatMap((j): Constraint[] => {
      const t = tangentTarget(points, bulges, j); return t ? [{ id: 't' + j, kind: 'signed-angle', segmentA: t.a, segmentB: t.b, angle: t.target }] : [];
    }),
    ...extra.constraints,
  ];
  const authoredPoints = points.map((position, i) => ({ id: 'p' + i, position }));
  const document: XYNumericalSketchDocumentV0 = {
    format: 'barocss-xy-numerical-sketch', version: 0, profile: 'bounded-length-angle-v1', id: 'studio_sketch', lengthUnit: 'mm', angleUnit: 'rad',
    points: [...authoredPoints, ...arcs.map(i => ({ id: 'c' + i, position: centres.get(i)! })), ...extra.points],
    segments, constraints, branchGuards: [],
  };
  return { authoredPoints, bulges, hv, document };
}

/** Read endpoint and arc-center participation from the same residual-checked authored system. */
export function settledOutlineMobility(points: P2[], c: OutlineConstraints, bulges?: number[]) {
  const system = outlineSystem(points, c, bulges);
  if (!system) return null;
  const mobility = diagnoseXYNumericalSketchMobility(system.document);
  if (!mobility) return null;
  const movable = new Set(mobility.movablePointIds);
  const directions = system.authoredPoints.flatMap((point, i) => {
    if (!movable.has(point.id)) return [];
    const local = mobility.pointDirections.find(item => item.pointId === point.id);
    return [{ point: i, motion: local?.dimension === 1
      ? { dimension: 1 as const, direction: local.direction }
      : local?.dimension === 2 ? { dimension: 2 as const } : null }];
  });
  const movingArcEdges = system.bulges.flatMap((bulge, i) => bulge && movable.has('c' + i) ? [i] : []);
  const circleDirections = (c.circles ?? []).flatMap((_, circle) => {
    if (!movable.has('k' + circle)) return [];
    const local = mobility.pointDirections.find(item => item.pointId === 'k' + circle);
    return [{ circle, motion: local?.dimension === 1
      ? { dimension: 1 as const, direction: local.direction }
      : local?.dimension === 2 ? { dimension: 2 as const } : null }];
  });
  return { directions, movingArcEdges, circleDirections };
}

/** Read movement only for authored points, excluding solver helper centers. */
export function settledOutlinePointMobility(points: P2[], c: OutlineConstraints, bulges?: number[]) {
  return settledOutlineMobility(points, c, bulges)?.directions ?? null;
}

/** Compatibility helper: same movable indices, independent of direction availability. */
export function settledOutlineMovablePoints(points: P2[], c: OutlineConstraints, bulges?: number[]): number[] | null {
  return settledOutlinePointMobility(points, c, bulges)?.map(item => item.point) ?? null;
}

function mixedProfileConflict(points: P2[], c: OutlineConstraints, bulges: number[]): string | null {
  const n = points.length;
  // 1. Equal-radius arc pair with incompatible explicit radii (3 linear equations: r_a, r_b, equal-length => margin 6e-7).
  for (const [a, b] of c.equalRadii ?? []) {
    if (!bulges[a] || !bulges[b]) continue;
    const ra = c.radii?.[a], rb = c.radii?.[b];
    if (ra !== undefined && rb !== undefined && Number.isFinite(ra) && Number.isFinite(rb)
      && Math.abs(ra - rb) > 6e-7) {
      return `Conflict: arc ${a + 1} (R${ra}) and arc ${b + 1} (R${rb}) are constrained to equal radius.`;
    }
  }
  // 2. Concentric circles with a positive centre-to-centre distance (coincident + distance => margin 8e-7).
  const rules = c.rules ?? [];
  for (const r of rules) {
    if (r.kind !== 'cconc') continue;
    for (const other of rules) {
      if ((other.kind !== 'ccdist' && other.kind !== 'ccdx' && other.kind !== 'ccdy') || !Number.isFinite(other.value)) continue;
      if (!((other.a === r.a && other.b === r.b) || (other.a === r.b && other.b === r.a))) continue;
      if (other.value > 8e-7) {
        return `Conflict: circles ${r.a + 1} and ${r.b + 1} are concentric and cannot be ${other.value} mm apart.`;
      }
    }
  }
  // 3. Circular arc whose endpoints are fixed at a chord exceeding 2 * radius.
  const fixedPoint = (idx: number): P2 | null => {
    if (idx === 0) return points[0] ?? null;
    const matches = rules.filter((r): r is Extract<SketchRule, { kind: 'fix' }> => r.kind === 'fix' && r.point === idx);
    if (matches.length !== 1) return null;
    const at = matches[0].at;
    return at.length === 2 && at.every(v => Number.isFinite(v) && Math.abs(v) <= 10000) ? at : null;
  };
  for (const [key, rad] of Object.entries(c.radii ?? {})) {
    const i = Number(key);
    if (!Number.isInteger(i) || i < 0 || i >= n || !bulges[i] || !Number.isFinite(rad) || rad <= 0) continue;
    const pA = fixedPoint(i), pB = fixedPoint((i + 1) % n);
    if (!pA || !pB) continue;
    const chord = Math.hypot(pB[0] - pA[0], pB[1] - pA[1]);
    const margin = 8e-7 + 16 * Number.EPSILON * 10000;
    if (chord - 2 * rad > margin) {
      return `Conflict: arc ${i + 1} radius R${rad} is smaller than half the ${Number(chord.toPrecision(12))} mm fixed chord.`;
    }
  }
  return null;
}

function buildSolveDiagnostics(
  profile: XYNumericalSketchDocumentV0['profile'],
  report: {
    numericalRank: number;
    rankThreshold: number;
    localDegreesOfFreedom: number;
    unknownCount: number;
    scalarResidualCount: number;
    residuals: readonly { constraintId: string; residual: number; unit: 'mm' | 'rad'; tolerance: number }[];
    objective: number;
    iterations: number;
    evaluations: number;
    tolerances: { linear: number; angular: number; rankRelative: number };
  },
): SolveDiagnostics {
  let maxLinearResidualMM = 0;
  let maxAngularResidualRad = 0;
  const residualsByConstraint: Record<string, ConstraintResidualSummary> = {};
  for (const item of report.residuals) {
    const abs = Math.abs(item.residual);
    if (item.unit === 'mm') {
      if (abs > maxLinearResidualMM) maxLinearResidualMM = abs;
    } else if (abs > maxAngularResidualRad) {
      maxAngularResidualRad = abs;
    }
    const existing = residualsByConstraint[item.constraintId];
    if (!existing || abs > existing.maxAbs) {
      residualsByConstraint[item.constraintId] = { maxAbs: abs, unit: item.unit, tolerance: item.tolerance };
    }
  }
  const redundantRows = Math.max(0, report.scalarResidualCount - report.numericalRank);
  const status: SolveDiagnostics['status'] = redundantRows > 0
    ? 'redundant'
    : report.localDegreesOfFreedom === 0
      ? 'fully-defined'
      : 'under-defined';
  return {
    profile,
    unknowns: report.unknownCount,
    redundantRows,
    status,
    maxLinearResidualMM,
    maxAngularResidualRad,
    objective: report.objective,
    rankThreshold: report.rankThreshold,
    iterations: report.iterations,
    evaluations: report.evaluations,
    tolerances: { ...report.tolerances },
    residualsByConstraint,
  };
}

/**
 * Solves a closed outline with the kernel's numerical sketch solver: point 1 anchored, drawn H/V edges
 * kept, locked lengths and radii held, tangent joints kept tangent. Arcs keep their turning direction.
 */
export function solveOutline(points: P2[], c: OutlineConstraints = {}, bulgesIn?: number[],
  recoverFixedTriangle?: () => FixedTriangleSeed | null): SolveResult {
  for (const rule of c.rules ?? []) {
    const problem = endpointRuleProblem(rule, points, bulgesIn ?? []);
    if (problem) return { ok: false, reason: problem, classification: 'invalid' };
    if (rule.kind === 'perpendicular' && rule.at === 'shared-endpoint' && c.tangents?.length) {
      const pair = endpointPerpendicular(points, bulgesIn ?? [], rule.a, rule.b);
      if (pair && c.tangents.includes(pair.joint))
        return { ok: false, conflict: true, classification: 'inconsistent', reason: 'Conflict: the same line and arc cannot be tangent and perpendicular at their shared endpoint.' };
    }
  }
  const system = outlineSystem(points, c, bulgesIn);
  if (!system) return { ok: false, classification: 'invalid', reason: 'Too many points, arcs and point dimensions for the sketch solver (64 points / 64 segments)' };
  const { bulges, hv, document } = system, n = points.length;
  const solveFrom = (seed: { id: string; position: P2 }[], ccw = false) => solveXYNumericalSketchPoints({
    ...document, points: seed, branchGuards: ccw
      ? [{ id: 'triangle-branch', kind: 'oriented-triplet', pointA: 'p0', pointB: 'p1', pointC: 'p2', orientation: 'ccw' }]
      : [],
  });
  let result = solveFrom(document.points);
  let recovered = false;
  if (!result.ok && (result.diagnostics[0]?.code === 'NONCONVERGENCE' || result.diagnostics[0]?.code === 'DEGENERATE_GEOMETRY')) {
    const mixedConflict = mixedProfileConflict(points, c, bulges);
    if (mixedConflict)
      return { ok: false, reason: mixedConflict, conflict: true, classification: 'inconsistent' };
  }
  if (!result.ok && result.diagnostics[0]?.code === 'NONCONVERGENCE') {
    if (rectilinearConflict(points, { ...c, hv }, bulges).proven)
      return { ok: false, reason: 'Conflict: no shape meets all of these constraints (proven for horizontal and vertical edges, their lengths, axis distances and fixed points)', conflict: true, classification: 'inconsistent' };
    const seed = recoverFixedTriangle?.();
    if (seed) {
      const exact = solveFrom(seed.map((position, i) => ({ id: 'p' + i, position })), true);
      if (exact.ok && exact.report.iterations === 0 && exact.report.numericalRank === 6 && exact.report.scalarResidualCount === 6) {
        result = exact;
        recovered = true;
      }
    }
  }
  // (The solver stops once every residual is within its tolerance, a few 1e-8 mm off the exact answer: a width of 60
  // came back 59.999999964 and a typed rectangle no longer read as one. The solution on the 1e-6 mm grid is taken
  // instead when the solver's own check accepts it as it is — a solve from it takes no step — and the solver's own
  // values are kept otherwise: an off-grid anchor or a driving 10.0000004 is never moved. CAD review 2215, D284.)
  if (result.ok && !recovered) {
    const first = result.solution.points, snapped = first.map(p => ({ id: p.id, position: [snap(p.position[0]), snap(p.position[1])] as P2 }));
    if (snapped.some((p, i) => p.position[0] !== first[i].position[0] || p.position[1] !== first[i].position[1])) {
      const again = solveFrom(snapped);
      if (again.ok && again.report.iterations === 0) result = again;
    }
  }
  if (!result.ok) {
    const code = result.diagnostics[0]?.code;
    return {
      ok: false,
      classification: code === 'NONCONVERGENCE' ? 'unsolved' : 'invalid',
      reason: code === 'LIMIT' || code === 'BUDGET' ? 'The sketch is too large for the solver (at most 128 constraints)'
        : code === 'DEGENERATE_GEOMETRY' ? 'These constraints would collapse an edge to a point' : result.diagnostics[0]?.message ?? 'The solver refused this sketch',
    };
  }
  const byId = new Map(result.solution.points.map(p => [p.id, p.position]));
  // The coefficients accepted by the solver's final residual check (snapped only where it accepted them so).
  const solved = points.map((_, i) => { const p = byId.get('p' + i)!; return [p[0], p[1]] as P2; });
  // Rebuild each bulge from the solved ends and centre, keeping the arc's turning direction.
  const solvedBulges = bulges.map((b, i) => {
    if (!b) return 0;
    const cc = byId.get('c' + i)!, s0 = sub(solved[i], cc), s1 = sub(solved[(i + 1) % n], cc);
    let sweep = Math.atan2(cross(s0, s1), s0[0] * s1[0] + s0[1] * s1[1]);
    if (b > 0 && sweep <= 0) sweep += 2 * Math.PI; if (b < 0 && sweep >= 0) sweep -= 2 * Math.PI;
    return Math.tan(sweep / 4);
  });
  const circles = (c.circles ?? []).map((p, j) => { const q = byId.get('k' + j); return q ? [q[0], q[1]] as P2 : p; });
  return {
    ok: true,
    dof: result.report.localDegreesOfFreedom,
    rank: result.report.numericalRank,
    rows: result.report.scalarResidualCount,
    points: solved,
    bulges: solvedBulges,
    circles,
    diagnostics: buildSolveDiagnostics(document.profile, result.report),
    ...(recovered ? { recoveredFixedTriangle: true } : {}),
  };
}
