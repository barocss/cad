// The cavity t inside a closed body whose faces all meet smoothly (a SubD body; R11.2a, D110): every face's surface
// offset by the wall along its normal, fitted, on the body's own topology — no Boolean (the offset sheets of smooth
// faces meet along the offsets of their shared edges). A NURBS offset is not a NURBS: each face's offset is
// interpolated at the Greville points of a cubic spline space — the face's own knots, each interior one once more (an
// offset is one order less continuous there), refined — on a grid of cells, each fitted on its own and refined, or the
// grid recut, until it is within the target of the exact offset everywhere it is measured; the kernel's cap of 16 × 16
// control points a surface is kept (cells are their own faces). The fit's deviation is reported and is every entity's
// tolerance. Refused by name: a face curving more tightly than the wall (`OFFSET_FOLDS`), a wall meeting another part of
// the body (`WALL_TOO_THIN`), a fit that does not reach the target (`APPROX_TOLERANCE_NOT_MET`), a body this is not for.
export { offsetSurface } from './offset-surface.js';
import { assertBrepShape, buildBrep, isFacetFace, lineCurve, nurbsOf, type Brep, type BrepFace, brepEdgeMaps, flipSense, brepInput, brepGeometry, senseSign, isForward, brepOuterLoop, brepUse } from '../brep/brep-core.js';
import { faceGeometry } from '../brep/analytic-boolean.js';
import { basis, bsplineBasisDersAtSpan, curveDomain, curveEvaluator, evaluateCurve, findSpan as findSpanCore, surfaceDomain, surfaceEvaluator, makeCurve, makeSurface } from '../core/math.js';
import { insertCurveKnotCoefficientsTrusted } from '../nurbs/curves/curve-knot-insertion.js';
import { splitSurfaceAtParameterGeometry } from '../nurbs/surfaces/surface-parameter-split.js';
import { tessellateBrepWithParameters } from '../brep/brep-tessellate.js';
import { evaluateSurfaceCurvature } from '../nurbs/surfaces/local-curvature.js';
import { add, cross, dot, len, scale, sub, unit, dist, addScaled, subScaled, dotSub, unitCross, dir3, div3, solveDenseLinearMulti, neg, reject3, clone3 } from '../core/vec3.js';
import type { Curve, Point, Surface } from '../types.js';
import { indexById, indexFieldById, appendToMapArray, addToMapSet, incMapCount } from '../core/kernel-ssot-utils.js';
import { SpatialVertexIndex27 } from '../core/spatial-vertex-welder.js';
import { pointTriangleDistance2 } from '../mesh/triangle-bvh.js';

const refuse = (detail: string): never => { brepGeometry(`CAPABILITY: shell: ${detail}`); };
/** An entity's id as a curve's or surface's (an identifier: letters, digits, _ and -). */
const ident = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, '_').replace(/^(?=[^A-Za-z_])/, '_');
/** Default per-cell pole cap in a surface direction; high-span source faces (e.g. rolling-ball fillets > 16 poles) scale up to 36 to avoid 10× cell explosion. */
const MAX_POLES = 16;
const HIGH_SPAN_MAX_POLES = 36;
const fitPoleCap = (F: Patch): number => {
  const cp = nurbsOf(F.face).controlPoints;
  return cp.length > MAX_POLES || cp[0].length > MAX_POLES ? HIGH_SPAN_MAX_POLES : MAX_POLES;
};
/**
 * Below this angle (rad) between two faces' normals along their edge, the edge is smooth: a fitted fillet meets its faces
 * within 1.5e-5 (the pipe tee's rolling ball, at its edges' middles); the offsets' gap there, t times the angle, is
 * counted in the deviation.
 */
const SMOOTH = 1e-4;

export interface OffsetCavityReport {
  /** The largest distance of a fitted face or edge from the exact offset, where measured (mm). */
  readonly deviationMM: number;
  /** The deviation allowed: 1e-6 of the body's size. */
  readonly targetMM: number;
  /** Faces of the cavity (the body's faces, cut into cells where the fit needs it). */
  readonly faces: number;
  /** The tightest convex curvature radius on the body (mm), against the wall. */
  readonly minRadiusMM: number;
}

/** Whether this route takes the body closed: every face an untrimmed NURBS patch or a plane or cylinder, every edge smooth. */
export function smoothClosedBody(body: Brep): boolean { return smoothOffsetBody(body, new Set()); }

/**
 * Whether this route takes the body with the faces named in `open` opened: one closed body; every kept face an untrimmed
 * NURBS patch (offset fitted) or a plane or a circular cylinder however trimmed (offset exactly, R11.2c-1, D112); every
 * edge between two kept faces smooth — the opening may take away the body's sharp edges, as a pipe's open ends do.
 */
export function smoothOffsetBody(body: Brep, open: ReadonlySet<string>): boolean {
  if (body.faces.some(isFacetFace) || body.bodies.length !== 1 || body.shells.some(s => !s.closed)) return false;
  const size = sizeOf(body), kept = new Map<string, Patch | Exact>();
  for (const f of body.faces) { if (f.name && open.has(f.name)) continue; const k = keptFace(body, f, size, true); if (!k) return false; kept.set(f.id, k); }
  if (!kept.size) return false;
  try { for (const m of meetsOf(body, kept)) if (m.angle > SMOOTH) return false; } catch { return false; }
  return true;
}
/** The largest angle between the kept faces' normals along their edges (smooth, below SMOOTH). */
function largestKink(body: Brep, open: ReadonlySet<string>, region?: ReadonlySet<string>): number {
  const size = sizeOf(body), kept = new Map<string, Patch | Exact>();
  for (const f of body.faces) if (region ? region.has(f.id) : !(f.name && open.has(f.name))) kept.set(f.id, keptFace(body, f, size, true)!);
  return Math.max(0, ...meetsOf(body, kept, true).map(m => m.angle));
}
/** The body's size: its largest coordinate (vertices and control points), at least 1. */
function sizeOf(body: Brep): number {
  let size = 1;
  for (const v of body.vertices) for (const x of v.point) size = Math.max(size, Math.abs(x));
  for (const f of body.faces) for (const row of nurbsOf(f).controlPoints) for (const p of row) for (const x of p) size = Math.max(size, Math.abs(x));
  return size;
}
/** A kept face as this route offsets it: a plane/cylinder/cone (exact), an untrimmed patch, or (when allowed) a single-loop trimmed bicubic patch. */
function keptFace(body: Brep, f: BrepFace, size: number, allowTrimmed = false): Patch | Exact | null {
  const exact = exactOf(f, size);
  if (exact) return exact;
  const { loops, coedges, edges } = brepEdgeMaps(body);
  const S = nurbsOf(f);
  if (f.loops.length === 1 && loops.get(f.loops[0])!.kind === 'outer' && S.degreeU <= 3 && S.degreeV <= 3) {
    const F = patchOf(f, size);
    const ces = loops.get(f.loops[0])!.coedges;
    if (ces.every(cid => trySideUse(F, edges.get(coedges.get(cid)!.edge)!.curve, coedges.get(cid)!.edge, size) !== null)) return F;
    if (allowTrimmed) return { ...F, trimmed: true, uvBox: trimUvBox(F, ces, coedges, edges, size) };
  }
  return null;
}

/** The cavity t inside `body` (its faces turned as the body's: `withCavities` turns them inside out). */
/** (Tests: a face's derivatives by this route's own evaluator.) */
export function derivativesForTest(f: BrepFace, u: number, v: number): { P: Point; Su: Point; Sv: Point; Suu: Point; Suv: Point; Svv: Point; convex: number } { const F = patchOf(f, 1), d = F.d2; d.at(u, v, 2); const out = { P: [...d.P] as Point, Su: [...d.Su] as Point, Sv: [...d.Sv] as Point, Suu: [...d.Suu] as Point, Suv: [...d.Suv] as Point, Svv: [...d.Svv] as Point }; return { ...out, convex: convexCurvature(F, u, v) }; }

export function offsetCavity(body: Brep, t: number, id: string, label = id): { cavity: Brep; report: OffsetCavityReport } {
  const made = offsetWall(body, t, id, label, new Set());
  return { cavity: made.brep, report: made.report };
}

/**
 * The shell of the body t thick with the faces named in `open` taken away (R11.2b, D111): its kept faces, their offset
 * (the cavity's cells, turned inside out) and, along each edge between a kept face and an opened one, the wall's end — the
 * band from the edge to its offset, square to the kept face (ruled along its normal): the wall is the union of the faces'
 * normal bands, so taking a face away takes its band. No Boolean.
 */
export function offsetShell(body: Brep, t: number, open: ReadonlySet<string>, id: string, label = id): { shell: Brep; report: OffsetCavityReport } {
  assertBrepShape(body, 'offsetShell: expected a valid B-rep object');
  if (!open || typeof open !== 'object' || typeof open.size !== 'number' || typeof open.has !== 'function') {
    brepInput('offsetShell: open must be a Set of face names');
  }
  if (!open.size) refuse('an opened shell needs a face to open');
  const made = offsetWall(body, t, id, label, open);
  return { shell: made.brep, report: made.report };
}

/**
 * A region's slab (R11.2c-2, D113): the faces whose ids `region` names — a smooth region of untrimmed patches, planes and
 * cylinders — offset t in (the inner sheet, turned inside out) and out by 1.37 t (or half the tightest concave radius),
 * closed along every edge of the region by bands ruled along its normals. Its reach out is reported as `reachMM`.
 */
export function regionSlab(
  body: Brep,
  region: ReadonlySet<string>,
  t: number,
  id: string,
  label = id,
  options?: { readonly rimExtend?: ReadonlyMap<string, number> },
): { slab: Brep; report: OffsetCavityReport } {
  const made = offsetWall(body, t, id, label, new Set(), { region, ...(options?.rimExtend?.size ? { rimExtend: options.rimExtend } : {}) });
  return { slab: made.brep, report: made.report };
}

/**
 * Refused where a surface thickened from `lo` to `hi` along its normal (∂S/∂u × ∂S/∂v) turns over (R11.3, D114): an
 * offset towards the side it curves to, deeper than its radius there (t·κ ≥ 1) — the same check as a shell's, each knot
 * span sampled with its edges and climbed (D110). Degrees above 3: sampled on a fine grid.
 */
export function thickenFoldCheck(surface: Surface, name: string, lo: number, hi: number): void {
  if (surface.degreeU <= 3 && surface.degreeV <= 3) {
    const F = patchOf({ id: name, name, surface, sense: 'forward', loops: [], shell: '' } as BrepFace, 1);
    if (hi > 0) foldCheck([F], hi, -1);
    if (lo < 0) foldCheck([F], -lo, 1);
    return;
  }
  const { u, v } = surfaceDomain(surface), n = 64;
  for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) {
    const uu = i === n ? u[1] : u[0] + (u[1] - u[0]) * i / n, vv = j === n ? v[1] : v[0] + (v[1] - v[0]) * j / n;
    let k: readonly number[];
    try { k = evaluateSurfaceCurvature(surface, uu, vv).principalCurvaturesPer; } catch { continue; }
    for (const x of k) {
      // (Positive bends towards the normal: an offset along it folds past 1/κ, one against it past −1/κ.)
      const t = x > 0 ? hi : -lo;
      if (t > 0 && t * Math.abs(x) >= 1) refuse(`[OFFSET_FOLDS] face ${name} curves more tightly than the wall at (${+uu.toFixed(6)}, ${+vv.toFixed(6)}): its radius there ${+(1 / Math.abs(x)).toPrecision(6)} mm, the wall ${t} mm — the offset turns over`);
    }
  }
}

/** The faces' smooth edges: each edge between two of the faces named by id, its largest angle between their normals. */
export function edgeAngles(body: Brep, faceIds: ReadonlySet<string>): Map<string, number> {
  const size = sizeOf(body), kept = new Map<string, Patch | Exact>();
  for (const f of body.faces) if (faceIds.has(f.id)) { const k = keptFace(body, f, size) ?? trimmedPatchOf(f, size); if (k) kept.set(f.id, k); }
  return new Map(meetsOf(body, kept, true).map(m => [m.edge, m.angle]));
}
/** Outward unit normal of any plane/cylinder/NURBS face at a 3D point on it (reused by `region-shell.ts`). */
export function faceNormalNear(f: BrepFace, p: Point, size: number): Point | null {
  try {
    const ex = exactOf(f, size);
    if (ex) return exactNormal(ex, p);
    const S = nurbsOf(f);
    if (S.degreeU <= 3 && S.degreeV <= 3) return normalNear(patchOf(f, size), p);
    return null;
  } catch { return null; }
}
/** Greville abscissae of a clamped B-spline knot vector `knots` of degree `deg`. */
export function grevilleAbscissae(knots: readonly number[], deg: number): number[] {
  const n = knots.length - deg - 1, lo = knots[deg], hi = knots[n];
  return Array.from({ length: n }, (_, i) => {
    if (i === 0) return lo;
    if (i === n - 1) return hi;
    let s = 0;
    for (let j = 1; j <= deg; j++) s += knots[i + j];
    return Math.min(hi, Math.max(lo, s / deg));
  });
}
/** Interpolate target points on a curve's exact degree, knot vector, and rational weights via Greville abscissae. */
export function interpolateRationalCurve(C: Curve, targetAt: (tau: number, i: number) => Point, q0: Point, q1: Point): Point[] {
  const m = C.controlPoints.length, deg = C.degree, taus = grevilleAbscissae(C.knots, deg);
  const targets = taus.map((tau, i) => i === 0 ? q0 : i === m - 1 ? q1 : targetAt(tau, i));
  const A = taus.map(tau => {
    const { start, values } = basis(C.knots, deg, m, tau), row = new Array<number>(m).fill(0);
    let wSum = 0;
    for (let j = 0; j <= deg; j++) {
      const col = start + j;
      if (col >= 0 && col < m) { const wv = values[j] * C.weights[col]; row[col] = wv; wSum += wv; }
    }
    if (wSum !== 0) for (let col = 0; col < m; col++) row[col] /= wSum;
    return row;
  });
  const poles = solveLinearPoints(A, targets);
  poles[0] = q0; poles[m - 1] = q1;
  return poles;
}
/**
 * Adjust adjacent control poles `(qA, qB)` around a shared `G1` junction `(pM, qM)` so `Q'_+ = lambda * Q'_-`
 * matches `P'_+ = lambda * P'_-` to machine precision (no-op when already aligned within `minRelErr`).
 */
export function alignG1DerivativePair(
  pA: Point, pM: Point, pB: Point, qA: Point, qM: Point, qB: Point, kA: number, kB: number, minRelErr = 0,
): [Point, Point] | null {
  if (!(kA > 0 && kB > 0 && Number.isFinite(kA) && Number.isFinite(kB))) return null;
  const pDA = scale(sub(pM, pA), kA), pDB = scale(sub(pB, pM), kB), lA = len(pDA), lB = len(pDB);
  if (!(lA > 1e-9 && lB > 1e-9 && Number.isFinite(lA) && Number.isFinite(lB) && dot(pDA, pDB) / (lA * lB) >= 1 - 1e-5)) return null;
  const qDA = scale(sub(qM, qA), kA), qDB = scale(sub(qB, qM), kB), lam = lB / lA, qL = len(qDA);
  if (!Number.isFinite(qL) || !Number.isFinite(len(qDB)) || !qM.every(Number.isFinite)) return null;
  if (minRelErr > 0 && qL > 1e-9 && len(sub(qDA, scale(qDB, 1 / lam))) <= minRelErr * qL) return null;
  const qSh = scale(add(qDA, scale(qDB, 1 / lam)), 0.5);
  return [subScaled(qM, qSh, 1 / kA), addScaled(qM, qSh, lam / kB)];
}
/** Whether a face is one this route offsets (an untrimmed patch, a plane or a cylinder, or when `allowTrimmed` a single-loop trimmed bicubic patch). */
export function offsetFace(body: Brep, f: BrepFace, allowTrimmed = false): boolean { return keptFace(body, f, sizeOf(body), allowTrimmed) !== null; }
/** Whether a face is a trimmed bicubic NURBS patch whose underlying untrimmed surface can be offset in a smooth region. */
export function isTrimmedPatchFace(body: Brep, f: BrepFace): boolean {
  const size = sizeOf(body);
  return keptFace(body, f, size) === null && trimmedPatchOf(f, size) !== null;
}
/**
 * Exact iso-box UV sub-patch clipping for trimmed NURBS faces (`degU, degV <= 3`) whose single outer loop
 * runs strictly along an axis-aligned UV sub-rectangle `[uLo, uHi] × [vLo, vHi]` (e.g. an elliptical or spline
 * extrusion wall shortened by a bottom/top fillet). Uses exact Boehm knot-insertion splitting so the resulting
 * face is an exact untrimmed NURBS patch with zero geometric approximation.
 */
const normKnots01 = (ks: readonly number[]): number[] => {
  const a = ks[0], b = ks[ks.length - 1], span = b - a;
  if (!(span > 0) || (Math.abs(a) < 1e-12 && Math.abs(b - 1) < 1e-12)) return [...ks];
  return ks.map(k => (k <= a ? 0 : k >= b ? 1 : (k - a) / span));
};
const gridNearestUV = (F: Patch, p: Point, n: number): [number, number] => {
  let bu = (F.U[0] + F.U[1]) / 2, bv = (F.V[0] + F.V[1]) / 2, bd = Infinity;
  for (let i = 0; i <= n; i++) {
    const uu = F.U[0] + (F.U[1] - F.U[0]) * i / n;
    for (let j = 0; j <= n; j++) {
      const vv = F.V[0] + (F.V[1] - F.V[0]) * j / n, d = dist(F.at(uu, vv), p);
      if (d < bd) { bd = d; bu = uu; bv = vv; }
    }
  }
  return nearestOn(F, p, bu, bv);
};

export function retrimIsoBoxNurbsFaces(body: Brep): Brep {
  const size = sizeOf(body), near = 1e-5 * size, { loops, coedges, edges } = brepEdgeMaps(body);
  let changed = false;
  const faces = body.faces.map(f => {
    if (isFacetFace(f) || exactOf(f, size) || keptFace(body, f, size) !== null) return f;
    if (f.loops.length !== 1 || loops.get(f.loops[0])!.kind !== 'outer') return f;
    const S = nurbsOf(f);
    if (S.degreeU > 3 || S.degreeV > 3) return f;
    const F = patchOf(f, size), dU = F.U[1] - F.U[0], dV = F.V[1] - F.V[0];
    if (!(dU > 1e-12 && dV > 1e-12)) return f;
    const invUV = (p: Point): [number, number] | null => {
      const [u, v] = gridNearestUV(F, p, 6);
      return dist(F.at(u, v), p) <= near ? [u, v] : null;
    };
    const uTol = 1e-4 * dU, vTol = 1e-4 * dV;
    const edgeTags: { kind: 'u' | 'v'; val: number }[] = [];
    let uLo = Infinity, uHi = -Infinity, vLo = Infinity, vHi = -Infinity;
    for (const cid of loops.get(f.loops[0])!.coedges) {
      const curve = edges.get(coedges.get(cid)!.edge)!.curve, [t0, t1] = curveDomain(curve);
      let eULo = Infinity, eUHi = -Infinity, eVLo = Infinity, eVHi = -Infinity;
      for (let k = 0; k <= 4; k++) {
        const uv = invUV(evaluateCurve(curve, t0 + (t1 - t0) * k / 4));
        if (!uv) return f;
        eULo = Math.min(eULo, uv[0]); eUHi = Math.max(eUHi, uv[0]);
        eVLo = Math.min(eVLo, uv[1]); eVHi = Math.max(eVHi, uv[1]);
      }
      uLo = Math.min(uLo, eULo); uHi = Math.max(uHi, eUHi);
      vLo = Math.min(vLo, eVLo); vHi = Math.max(vHi, eVHi);
      const constU = eUHi - eULo <= uTol, constV = eVHi - eVLo <= vTol;
      if (!constU && !constV) return f;
      if (constU) edgeTags.push({ kind: 'u', val: 0.5 * (eULo + eUHi) });
      if (constV) edgeTags.push({ kind: 'v', val: 0.5 * (eVLo + eVHi) });
    }
    if (!(uHi - uLo > uTol && vHi - vLo > vTol)) return f;
    for (const tag of edgeTags) {
      if (tag.kind === 'u' && Math.abs(tag.val - uLo) > uTol && Math.abs(tag.val - uHi) > uTol) return f;
      if (tag.kind === 'v' && Math.abs(tag.val - vLo) > vTol && Math.abs(tag.val - vHi) > vTol) return f;
    }
    const epsU = 1e-6 * dU, epsV = 1e-6 * dV;
    const cutULo = uLo > F.U[0] + epsU, cutUHi = uHi < F.U[1] - epsU;
    const cutVLo = vLo > F.V[0] + epsV, cutVHi = vHi < F.V[1] - epsV;
    if (!cutULo && !cutUHi && !cutVLo && !cutVHi) return f;
    let cur = S, step = 0;
    const tag = ident(`${f.id}_iso`);
    try {
      if (cutULo) cur = splitSurfaceAtParameterGeometry(cur, { axis: 'u', parameter: uLo, lowerSurfaceId: `${tag}_${++step}l`, upperSurfaceId: `${tag}_${step}u` }).upper;
      if (cutUHi) cur = splitSurfaceAtParameterGeometry(cur, { axis: 'u', parameter: uHi, lowerSurfaceId: `${tag}_${++step}l`, upperSurfaceId: `${tag}_${step}u` }).lower;
      if (cutVLo) cur = splitSurfaceAtParameterGeometry(cur, { axis: 'v', parameter: vLo, lowerSurfaceId: `${tag}_${++step}l`, upperSurfaceId: `${tag}_${step}u` }).upper;
      if (cutVHi) cur = splitSurfaceAtParameterGeometry(cur, { axis: 'v', parameter: vHi, lowerSurfaceId: `${tag}_${++step}l`, upperSurfaceId: `${tag}_${step}u` }).lower;
    } catch { return f; }
    cur = makeSurface(cur.id, cur.degreeU, cur.degreeV, normKnots01(cur.knotsU), normKnots01(cur.knotsV), cur.controlPoints, cur.weights);
    const clipped: BrepFace = { ...f, surface: cur };
    if (keptFace(body, clipped, size) === null) return f;
    changed = true;
    return clipped;
  });
  return changed ? { ...body, faces } : body;
}
function trimmedPatchOf(f: BrepFace, size: number): Patch | null {
  if (isFacetFace(f) || exactOf(f, size)) return null;
  const S = nurbsOf(f);
  return S.degreeU <= 3 && S.degreeV <= 3 ? patchOf(f, size) : null;
}
/** Build an untrimmed B-Rep for a smooth region of bicubic NURBS patches (including trimmed patches) so `regionSlab` can offset it. */
export function untrimNurbsRegion(body: Brep, region: ReadonlySet<string>, id: string): Brep | null {
  const size = sizeOf(body), near = 1e-6 * size, { loops, coedges, edges } = brepEdgeMaps(body);
  const rFaces = body.faces.filter(f => region.has(f.id));
  if (!rFaces.length) return null;
  const reg = new Registry(near), ptOf = new Map<string, Point>();
  const regPt = (p: Point): string => { const k = reg.at(p); if (!ptOf.has(k)) ptOf.set(k, p); return k; };
  const addEnds = (c: Curve) => { const [t0, t1] = curveDomain(c); regPt(evaluateCurve(c, t0)); regPt(evaluateCurve(c, t1)); };
  const faceSegs: { face: BrepFace; segs: { curve: Curve; reversed: boolean }[] }[] = [];
  for (let fi = 0; fi < rFaces.length; fi++) {
    const f = rFaces[fi];
    if (isFacetFace(f) || exactOf(f, size)) return null;
    const S = nurbsOf(f);
    if (S.degreeU > 3 || S.degreeV > 3) return null;
    const F = patchOf(f, size), outerLid = f.loops.find(lid => loops.get(lid)!.kind === 'outer');
    let outerOnIso = !!outerLid;
    const rawOuter: { curve: Curve; reversed: boolean }[] = [];
    if (outerLid) for (const cid of loops.get(outerLid)!.coedges) {
      const c = coedges.get(cid)!, curve = edges.get(c.edge)!.curve;
      if (!trySideUse(F, curve, c.edge, size)) { outerOnIso = false; break; }
      rawOuter.push({ curve, reversed: !isForward(c) });
    }
    if (outerOnIso && rawOuter.length) {
      rawOuter.forEach(s => addEnds(s.curve));
      faceSegs.push({ face: f, segs: rawOuter });
    } else {
      const segs: { curve: Curve; reversed: boolean }[] = [];
      for (const [axis, end, rev, side] of [['v', 0, false, 0], ['u', 1, false, 1], ['v', 1, true, 2], ['u', 0, true, 3]] as const) {
        if (isCollapsedSide(F, side, size)) continue;
        const c = isoCurve(S, axis, end, ident(`${id}_f${fi}_s${side}`));
        addEnds(c);
        segs.push({ curve: c, reversed: rev });
      }
      faceSegs.push({ face: f, segs: F.sense > 0 ? segs : [...segs].reverse().map(s => ({ curve: s.curve, reversed: !s.reversed })) });
    }
  }
  const allPts = [...ptOf.values()], edgePool = new Map<string, { id: string; a: string; b: string; mid: Point }[]>();
  const edgeList: { id: string; curve: Curve; vertices: [string, string]; tolerance: number }[] = [], edgeUseCount = new Map<string, number>();
  const addEdge = (c: Curve, reversed: boolean): { edge: string; sense: 'forward' | 'reversed' } => {
    const [t0, t1] = curveDomain(c), a = regPt(evaluateCurve(c, t0)), b = regPt(evaluateCurve(c, t1)), pm = evaluateCurve(c, (t0 + t1) / 2);
    const key = a < b ? `${a}|${b}` : `${b}|${a}`, list = edgePool.get(key) ?? [];
    for (const ex of list) if (dist(ex.mid, pm) <= 1e-4 * size) {
      incMapCount(edgeUseCount, ex.id);
      return { edge: ex.id, sense: (ex.a === a && ex.b === b) !== reversed ? 'forward' : 'reversed' };
    }
    const eid = `${id}_e${edgeList.length}`;
    list.push({ id: eid, a, b, mid: pm }); edgePool.set(key, list);
    edgeList.push({ id: eid, curve: c, vertices: [a, b], tolerance: near });
    incMapCount(edgeUseCount, eid);
    return { edge: eid, sense: reversed ? 'reversed' : 'forward' };
  };
  const splitAtVerts = (c: Curve): Curve[] => {
    const [t0, t1] = curveDomain(c), eps = 1e-6 * (t1 - t0), kn = [...new Set(c.knots)], ts: number[] = [];
    for (const vp of allPts) {
      const t = curveParam(c, vp);
      if (t > t0 + eps && t < t1 - eps && dist(evaluateCurve(c, t), vp) <= near) ts.push(kn.find(k => Math.abs(k - t) <= eps) ?? t);
    }
    if (!ts.length) return [c];
    ts.sort((x, y) => x - y);
    const cuts = [t0];
    for (const t of ts) if (t - cuts[cuts.length - 1] > eps && t1 - t > eps) cuts.push(t);
    cuts.push(t1);
    return cuts.slice(0, -1).map((a, k) => curvePiece(c, a, cuts[k + 1], ident(`${c.id}_p${k}`)));
  };
  const builtFaces = faceSegs.map(({ face, segs }) => ({
    id: face.id, name: face.name, surface: face.surface as Surface, sense: face.sense,
    loops: [brepOuterLoop(segs.flatMap(seg => {
      const pcs = splitAtVerts(seg.curve);
      return (seg.reversed ? [...pcs].reverse() : pcs).map(pc => addEdge(pc, seg.reversed));
    }))],
  }));
  const closed = edgeList.every(e => edgeUseCount.get(e.id) === 2);
  return buildBrep({
    source: { family: 'shell', id },
    vertices: [...ptOf.entries()].map(([vid, point]) => ({ id: vid, point, tolerance: near })),
    edges: edgeList,
    tolerance: near,
    bodies: [{ id, kind: closed ? 'solid' : 'sheet', shells: [{ id: `${id}_s`, closed, faces: builtFaces }] }],
  });
}
/** The angle (rad) below which this route takes an edge as smooth. */
export const SMOOTH_EDGE = SMOOTH;

/**
 * The cavity (nothing opened), the opened shell, or a region's slab (`slab`: the faces whose ids it names offset t in and a
 * reach out, closed along the region's edges; R11.2c-2, D113).
 */
function offsetWall(body: Brep, t: number, id: string, label: string, open: ReadonlySet<string>, slab?: { readonly region: ReadonlySet<string>; readonly rimExtend?: ReadonlyMap<string, number> }): { brep: Brep; report: OffsetCavityReport } {
  assertBrepShape(body, 'offsetWall: expected a valid B-rep object');
  if (!Number.isFinite(t) || !(t > 0)) refuse('the wall must be positive');
  const opened = slab ? (f: BrepFace) => !slab.region.has(f.id) : (f: BrepFace) => !!f.name && open.has(f.name);
  if (body.faces.every(opened)) refuse('every face is opened');
  if (!slab && !smoothOffsetBody(body, open)) refuse('the offset route takes a closed body whose kept faces are untrimmed patches, planes or cylinders meeting smoothly');
  const size = sizeOf(body), target = 1e-6 * size, near = 1e-7 * size;
  // (Only the kept faces are offset; an opened face's band is gone, and with it what it could fold or meet.)
  const kept = body.faces.filter(f => !opened(f)).map(f => keptFace(body, f, size, true) ?? refuse(`face ${f.name ?? f.id} is not an untrimmed patch, a plane or a cylinder (the offset route's faces)`));
  const faces = kept.filter((k): k is Patch => isPatch(k) && !k.trimmed), trimmed = kept.filter((k): k is Patch => isPatch(k) && !!k.trimmed), exacts = kept.filter(isExact);
  const allPatches = [...faces, ...trimmed];
  const minRadius = Math.min(foldCheck(allPatches, t), exactFold(exacts, t));
  // A slab's outer sheet: 1.37 walls out (the slab route's reach), or half the tightest concave radius where that is less.
  const reach = slab ? Math.min(
    1.37 * t,
    0.5 * Math.min(
      foldCheck(allPatches, 0, -1),
      ...exacts.filter(X => X.cylinder && X.cylinder.out < 0).map(X => X.cylinder!.r),
      ...exacts.filter(X => X.cone && X.cone.out < 0).map(X => X.cone!.minPrincipalR),
    ),
  ) : 0;
  // Each face's grid of cells, fitted within the target; a slab's two sheets on one grid (each refitted only when its grid changes).
  const sameGrid = (a: { readonly cu: readonly number[]; readonly cv: readonly number[] }, b: { readonly cu: readonly number[]; readonly cv: readonly number[] }) =>
    a.cu.length === b.cu.length && a.cv.length === b.cv.length
    && a.cu.every((x, k) => x === b.cu[k]) && a.cv.every((x, k) => x === b.cv[k]);
  let fits = faces.map(F => fitFace(F, t, target)), outs: FaceFit[] = [];
  if (slab) for (let round = 0; ; round++) {
    const fitsNow = fits, prevOuts = outs;
    const outsNow = faces.map((F, i) => prevOuts[i] && sameGrid(prevOuts[i], fitsNow[i]) ? prevOuts[i] : fitFace(F, -reach, target, fitsNow[i]));
    outs = outsNow;
    if (outsNow.every((o, i) => o.cu.length === fitsNow[i].cu.length && o.cv.length === fitsNow[i].cv.length)) break;
    if (round === 4) refuse('[APPROX_TOLERANCE_NOT_MET] a slab\'s two sheets do not settle on one grid of cells');
    fits = faces.map((F, i) => sameGrid(fitsNow[i], outsNow[i]) ? fitsNow[i] : fitFace(F, t, target, outsNow[i]));
  }
  const trimmedFits = trimmed.map((T, ti) => fitTrimmedFace(T, t, target, ident(`${id}_ts${ti}`)));
  const trimmedOuts = slab ? trimmed.map((T, ti) => fitTrimmedFace(T, -reach, target, ident(`${id}_ots${ti}`))) : [];
  thinCheck(body, faces, fits, t, slab ? [] : body.faces.filter(opened).map(f => patchOf(f, size)), exacts, trimmed);
  // ---- Topology: the body's, its edges split where a face's grid line meets them ----
  const { loops, coedges, edges } = brepEdgeMaps(body);
  const faceOfEdge = new Map<string, Patch>(), exactOfEdge = new Map<string, Exact>(), trimmedOfEdge = new Map<string, Patch>();
  for (const F of faces) for (const cid of loops.get(F.face.loops[0])!.coedges) { const e = coedges.get(cid)!.edge; if (!faceOfEdge.has(e)) faceOfEdge.set(e, F); }
  for (const X of exacts) for (const lid of X.face.loops) for (const cid of loops.get(lid)!.coedges) { const e = coedges.get(cid)!.edge; if (!exactOfEdge.has(e)) exactOfEdge.set(e, X); }
  for (const T of trimmed) for (const lid of T.face.loops) for (const cid of loops.get(lid)!.coedges) { const e = coedges.get(cid)!.edge; if (!faceOfEdge.has(e) && !exactOfEdge.has(e) && !trimmedOfEdge.has(e)) trimmedOfEdge.set(e, T); }
  const vertices = new Registry(near);
  const cut = new Map<string, number[]>();
  for (const e of body.edges) cut.set(e.id, []);
  // Every original vertex; every point where a grid line of a face meets one of its sides.
  for (const v of body.vertices) vertices.at(v.point);
  const sides = new Map<Patch, SideUse[]>();
  for (const F of faces) {
    const uses = loops.get(F.face.loops[0])!.coedges.map(cid => { const c = coedges.get(cid)!; return sideUse(F, edges.get(c.edge)!.curve, c.edge, size); });
    sides.set(F, uses);
    const fit = fits[faces.indexOf(F)];
    for (const u of uses) {
      const lines = u.side === 0 || u.side === 2 ? fit.cu : fit.cv, lo = Math.min(u.s0, u.s1), hi = Math.max(u.s0, u.s1);
      for (const s of lines) if (s > lo + 1e-12 * (hi - lo) && s < hi - 1e-12 * (hi - lo)) {
        const p = sidePoint(F, u.side, s), curve = edges.get(u.edge)!.curve;
        cut.get(u.edge)!.push(curveParam(curve, p)); vertices.at(p);
      }
    }
  }
  // Each kept edge's cuts: snapped to its own knots within rounding, the same cut from two faces once; an edge of exact
  // or trimmed faces only in pieces of at most the kernel's poles (a band on each).
  const cutsOf = new Map<string, number[]>();
  for (const e of body.edges) {
    const [c0, c1] = curveDomain(e.curve);
    if (!faceOfEdge.has(e.id)) { if (exactOfEdge.has(e.id) || trimmedOfEdge.has(e.id)) cutsOf.set(e.id, chunksOf(e.curve)); continue; }
    const eps = 1e-9 * (c1 - c0), kn = [...new Set(e.curve.knots)], ts = [c0];
    for (const x0 of [...cut.get(e.id)!].sort((x, y) => x - y)) { const x = kn.find(k => Math.abs(k - x0) <= eps) ?? x0; if (x - ts[ts.length - 1] > eps && c1 - x > eps) ts.push(x); }
    ts.push(c1);
    cutsOf.set(e.id, ts);
  }
  // (Where two faces meet within SMOOTH but not exactly, their offsets part by the offset times the angle along the edge.)
  let deviation = Math.max(0, ...fits.map(f => f.deviation), ...outs.map(f => f.deviation), ...trimmedFits.map(c => c.deviation), ...trimmedOuts.map(c => c.deviation), Math.max(t, reach) * largestKink(body, open, slab?.region));
  type Use = { edge: string; sense: 'forward' | 'reversed' };
  type Piece = { id: string; curve: Curve; a: string; b: string; from: Point; to: Point };
  type FaceInput = { id: string; name: string; surface: Surface; sense: 'forward' | 'reversed'; loops: { kind: 'outer' | 'inner'; uses: Use[] }[] };
  /**
   * The faces' offset tt (inside for tt > 0) as one sheet on the body's topology: the edges' pieces (the exact offset of
   * the body's edge along its first face's normal, fitted; an exact face's map of it), the cells (their sides the pieces
   * along the face's boundary, or grid edges inside it), the exact faces mapped. Ids under `pre`, names under `as`.
   */
  const sheet = (tt: number, fitsT: readonly FaceFit[], trimmedFitsT: readonly Cell[], pre: string, as: string) => {
    const pieces: Piece[] = [], piecesOf = new Map<string, Piece[]>(), offsetAt = new Map<string, Point>();
    const vertexOffset = (key: string, p: Point, F: Patch) => { let q = offsetAt.get(key); if (!q) { const [u, v] = F.trimmed ? nearestPatchUV(F, p, size) : project(F, p); q = offsetPoint(F, tt, u, v); offsetAt.set(key, q); } return q; };
    for (const e of body.edges) {
      const F = faceOfEdge.get(e.id), X = exactOfEdge.get(e.id), T = trimmedOfEdge.get(e.id), ts = cutsOf.get(e.id), list: Piece[] = [];
      if (!ts || (!F && !X && !T)) continue;
      const tUse = T ? trySideUse(T, e.curve, e.id, size) : null;
      for (let k = 0; k + 1 < ts.length; k++) {
        const P0 = evaluateCurve(e.curve, ts[k]), P1 = evaluateCurve(e.curve, ts[k + 1]), a = vertices.at(P0), b = vertices.at(P1);
        let curve: Curve;
        if (F) {
          const q0 = vertexOffset(a, P0, F), q1 = vertexOffset(b, P1, F), use = sides.get(F)!.find(x => x.edge === e.id)!, sa = sideParam(F, use.side, P0).s, sb = sideParam(F, use.side, P1).s;
          const fitted = fitEdge(F, use.side, sa, sb, tt, q0, q1, target, ident(`${pre}_e_${e.id}_${k}`));
          deviation = Math.max(deviation, fitted.deviation); curve = fitted.curve;
        } else if (X) {
          if (!offsetAt.has(a)) offsetAt.set(a, mapExact(X, tt, P0));
          if (!offsetAt.has(b)) offsetAt.set(b, mapExact(X, tt, P1));
          const own = ts.length > 2 ? curvePiece(e.curve, ts[k], ts[k + 1], ident(`${pre}_o_${e.id}_${k}`)) : e.curve;
          curve = mapCurve(X, tt, own, ident(`${pre}_e_${e.id}_${k}`));
        } else {
          const q0 = vertexOffset(a, P0, T!), q1 = vertexOffset(b, P1, T!);
          const fitted = tUse
            ? fitEdge(T!, tUse.side, sideParam(T!, tUse.side, P0).s, sideParam(T!, tUse.side, P1).s, tt, q0, q1, target, ident(`${pre}_e_${e.id}_${k}`))
            : fitTrimEdge(T!, e.curve, ts[k], ts[k + 1], tt, q0, q1, target, size, ident(`${pre}_e_${e.id}_${k}`));
          deviation = Math.max(deviation, fitted.deviation); curve = fitted.curve;
        }
        const piece = { id: `${e.id}#${k}`, curve, a, b, from: P0, to: P1 };
        list.push(piece); pieces.push(piece);
      }
      piecesOf.set(e.id, list);
    }
    const gridEdges: { id: string; curve: Curve; a: string; b: string }[] = [], faceInputs: FaceInput[] = [];
    faces.forEach((F, fi) => {
      const fit = fitsT[fi], nu = fit.cu.length - 1, nv = fit.cv.length - 1, gid = (s: string) => `${pre}_g${fi}_${s}`;
      // The grid's nodes: on the face's boundary the registered points, inside it their own.
      const node = (i: number, j: number) => {
        const u = fit.cu[i], v = fit.cv[j], p = F.at(u, v), key = vertices.at(p);
        if (!offsetAt.has(key)) offsetAt.set(key, offsetPoint(F, tt, u, v));
        return key;
      };
      // Grid edges inside the face: along u at v = cv[j] (0 < j < nv), along v at u = cu[i] (0 < i < nu).
      for (let j = 1; j < nv; j++) for (let i = 0; i < nu; i++) gridEdges.push({ id: gid(`h${i}_${j}`), curve: fit.cells[i][j].iso('v', 0), a: node(i, j), b: node(i + 1, j) });
      for (let i = 1; i < nu; i++) for (let j = 0; j < nv; j++) gridEdges.push({ id: gid(`v${i}_${j}`), curve: fit.cells[i][j].iso('u', 0), a: node(i, j), b: node(i, j + 1) });
      const uses = sides.get(F)!;
      const sidePieces: { a: number; b: number; id: string }[][] = [[], [], [], []];
      for (const u of uses) {
        for (const p of piecesOf.get(u.edge)!) {
          sidePieces[u.side].push({ a: sideParam(F, u.side, p.from).s, b: sideParam(F, u.side, p.to).s, id: p.id });
        }
      }
      for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
        // Counter-clockwise in (u, v): along u at the bottom, along v at the right, back along u at the top, down at the left.
        const loop: Use[] = [];
        const along = (side: 0 | 1 | 2 | 3, s0: number, s1: number, inner: string | null) => {
          if (inner) { loop.push({ edge: inner, sense: side === 0 || side === 1 ? 'forward' : 'reversed' }); return; }
          if (isCollapsedSide(F, side, size)) return;
          loop.push(...boundaryRun(F, sidePieces[side], side, s0, s1));
        };
        along(0, fit.cu[i], fit.cu[i + 1], j > 0 ? gid(`h${i}_${j}`) : null);
        along(1, fit.cv[j], fit.cv[j + 1], i + 1 < nu ? gid(`v${i + 1}_${j}`) : null);
        along(2, fit.cu[i + 1], fit.cu[i], j + 1 < nv ? gid(`h${i}_${j + 1}`) : null);
        along(3, fit.cv[j + 1], fit.cv[j], i > 0 ? gid(`v${i}_${j}`) : null);
        // (A reversed face's loop runs the other way: counter-clockwise about its outward normal.)
        const ordered = F.sense > 0 ? loop : [...loop].reverse().map(x => ({ edge: x.edge, sense: (flipSense(x.sense)) as 'forward' | 'reversed' }));
        faceInputs.push({ id: `${pre}_f${fi}_${i}_${j}`, name: `${as}.${F.name}.c${i}_${j}`, surface: fit.cells[i][j].surface, sense: F.face.sense, loops: [brepOuterLoop(ordered)] });
      }
    });
    // The exact faces: the face's surface mapped, its loops through its edges' pieces (in order, or back for a reversed use).
    const piecesUse = (cid: string): Use[] => { const c = coedges.get(cid)!, list = piecesOf.get(c.edge)!; return (isForward(c) ? list : [...list].reverse()).map(x => ({ edge: x.id, sense: c.sense })); };
    exacts.forEach((X, xi) => faceInputs.push({ id: `${pre}_x${xi}`, name: `${as}.${X.name}`, surface: mapSurface(X, tt, nurbsOf(X.face), ident(`${pre}_xs${xi}`)), sense: X.face.sense,
      loops: X.face.loops.map(lid => { const l = loops.get(lid)!; return { kind: l.kind, uses: l.coedges.flatMap(piecesUse) }; }) }));
    trimmed.forEach((T, ti) => faceInputs.push({ id: `${pre}_t${ti}`, name: `${as}.${T.name}`, surface: trimmedFitsT[ti].surface, sense: T.face.sense,
      loops: T.face.loops.map(lid => { const l = loops.get(lid)!; return { kind: l.kind, uses: l.coedges.flatMap(piecesUse) }; }) }));
    const used = new Set([...pieces.flatMap(p => [p.a, p.b]), ...gridEdges.flatMap(g => [g.a, g.b])]);
    const verts = vertices.keys().filter(k => used.has(k)).map(k => ({ id: `${pre}_${k}`, point: offsetAt.get(k) ?? refuse(`a vertex of the offset was not placed (${k})`) }));
    const edgeInputs = [...pieces.map(p => ({ id: `${pre}_${p.id}`, curve: p.curve, vertices: [`${pre}_${p.a}`, `${pre}_${p.b}`] as [string, string] })), ...gridEdges.map(g => ({ id: `${pre}_${g.id}`, curve: g.curve, vertices: [`${pre}_${g.a}`, `${pre}_${g.b}`] as [string, string] }))];
    const prefixed = (uses: readonly Use[]) => uses.map(u => ({ edge: `${pre}_${u.edge}`, sense: u.sense }));
    return { piecesOf, offsetAt, faceInputs, verts, edgeInputs, prefixed };
  };
  const inner = sheet(t, fits, trimmedFits, id, `${label}.in`);
  const flip = (uses: readonly Use[]) => [...uses].reverse().map(u => ({ edge: u.edge, sense: (flipSense(u.sense)) as 'forward' | 'reversed' }));
  if (!open.size && !slab) {
    const tolerance = Math.max(2 * deviation, near), report = { deviationMM: deviation, targetMM: target, faces: inner.faceInputs.length, minRadiusMM: minRadius };
    const cavity = buildBrep({ source: { family: 'shell', id }, vertices: inner.verts.map(v => ({ ...v, tolerance: tolerance })), edges: inner.edgeInputs.map(e => ({ ...e, tolerance: tolerance })), tolerance: tolerance,
      bodies: [{ id, kind: 'solid', shells: [{ id: `${id}_s`, closed: true, faces: inner.faceInputs.map(f => ({ id: f.id, name: f.name, surface: f.surface, sense: f.sense, loops: f.loops.map(l => ({ kind: l.kind, uses: inner.prefixed(l.uses) })) })) }] }] });
    return { brep: cavity, report };
  }
  // ---- The wall's ends: a band at each edge between a kept face and another ----
  const facesOfEdge = new Map<string, { face: BrepFace; sense: 'forward' | 'reversed' }[]>();
  for (const f of body.faces) for (const lid of f.loops) for (const cid of loops.get(lid)!.coedges) { const c = coedges.get(cid)!; facesOfEdge.set(c.edge, [...(facesOfEdge.get(c.edge) ?? []), { face: f, sense: c.sense }]); }
  const keptEdges = body.edges.filter(e => (facesOfEdge.get(e.id) ?? []).some(x => !opened(x.face)));
  const rim = keptEdges.filter(e => { const u = facesOfEdge.get(e.id) ?? []; return u.length === 1 || u.some(x => opened(x.face)); });
  // A vertex the opening touches twice (kept and opened faces alternating round it more than once) would have its wall's
  // end meet itself along one radial: not a manifold.
  const rimAt = new Map<string, number>();
  for (const e of rim) for (const v of e.vertices) incMapCount(rimAt, v);
  for (const [v, n] of rimAt) if (n > 2) refuse(`[OPENING_AT_A_VERTEX] the ${slab ? 'region\'s faces meet the others' : 'opened faces meet the kept ones'} ${n / 2} times round the vertex at (${body.vertices.find(x => x.id === v)!.point.map(x => +x.toFixed(6)).join(', ')}): the wall's ends would touch there; ${slab ? 'not supported yet' : 'open the faces between, or neither'}`);
  if (slab) {
    /** A region's slab: its outer sheet, its inner one turned inside out, and bands from one to the other along its edges. */
    const outer = sheet(-reach, outs, trimmedOuts, `${id}_out`, `${label}.out`);
    const bands: FaceInput[] = [], radials = new Map<string, { id: string; curve: Curve; a: string; b: string }>();
    const extraVerts: { id: string; point: Point }[] = [];
    const extraEdges: { id: string; curve: Curve; vertices: [string, string] }[] = [];
    const radialAt = (key: string) => {
      let r = radials.get(key);
      if (!r) { const p = outer.offsetAt.get(key) ?? refuse(`a slab's vertex has no outer offset (${key})`), q = inner.offsetAt.get(key) ?? refuse(`a slab's vertex has no inner offset (${key})`); r = { id: `${id}_r_${key}`, curve: lineCurve(ident(`${id}_r_${key}`), p, q), a: `${id}_out_${key}`, b: `${id}_${key}` }; radials.set(key, r); }
      return r;
    };
    const rimExtend = slab?.rimExtend;
    // Helper: outward-from-region unit tangent perpendicular to edge tangent and face outward normal.
    const outwardTangentAt = (
      eCurve: Curve,
      keptSense: 'forward' | 'reversed',
      F: Patch | undefined,
      X: Exact | undefined,
      p: Point,
      uHint?: number,
    ): Point => {
      const [c0, c1] = curveDomain(eCurve);
      const u = uHint !== undefined ? Math.max(c0, Math.min(c1, uHint)) : curveParam(eCurve, p);
      const h = 1e-6 * (c1 - c0);
      const uLo = Math.max(c0, u - h), uHi = Math.min(c1, u + h);
      const tEdge = dir3(evaluateCurve(eCurve, uHi), evaluateCurve(eCurve, uLo));
      const tCcw = keptSense === 'forward' ? tEdge : scale(tEdge, -1);
      const N: Point = F
        ? (() => { const [su, sv] = F.trimmed ? nearestPatchUV(F, p, size) : project(F, p); return normalOf(F, su, sv); })()
        : X
          ? exactNormal(X, p)
          : refuse('rim extension requires a patch or exact face');
      return unitCross(tCcw, N);
    };
    // Precompute per-vertex extension shift & incidence count across all extended rim pieces so smooth
    // chains / split pieces share one shifted vertex & radial edge while corners against non-extended rims get an end cap.
    const extVertInc = new Map<string, number>();
    const extVertShiftAccum = new Map<string, { dirs: { dir: Point; d: number }[] }>();
    if (rimExtend && rimExtend.size) {
      for (const e of rim) {
        const d = rimExtend.get(e.id);
        if (!(d && d > 0)) continue;
        const keptUse = facesOfEdge.get(e.id)!.find(x => !opened(x.face))!;
        const F = allPatches.find(x => x.face === keptUse.face);
        const X = F ? undefined : exacts.find(x => x.face === keptUse.face);
        const out = outer.piecesOf.get(e.id)!;
        const ts = cutsOf.get(e.id)!;
        for (let k = 0; k < out.length; k++) {
          const po = out[k];
          incMapCount(extVertInc, po.a);
          incMapCount(extVertInc, po.b);
          for (const [key, pt, uVal] of [[po.a, po.from, ts[k]], [po.b, po.to, ts[k + 1]]] as const) {
            const dir = outwardTangentAt(e.curve, keptUse.sense, F, X, pt, uVal);
            let cur = extVertShiftAccum.get(key);
            if (!cur) { cur = { dirs: [] }; extVertShiftAccum.set(key, cur); }
            cur.dirs.push({ dir, d });
          }
        }
      }
    }
    const extNodes = new Map<string, { outId: string; inId: string; outPt: Point; inPt: Point; extOId: string; extIId: string; radExtId: string }>();
    const extNodeAt = (key: string) => {
      let node = extNodes.get(key);
      if (node) return node;
      const acc = extVertShiftAccum.get(key)!;
      let shift: Point;
      if (acc.dirs.length === 1) {
        shift = scale(acc.dirs[0].dir, acc.dirs[0].d);
      } else {
        const a = acc.dirs[0], b = acc.dirs[1];
        const c = dot(a.dir, b.dir);
        if (c > 0.99) {
          shift = scale(unit(add(a.dir, b.dir)), Math.max(a.d, b.d));
        } else {
          // Exact miter intersection of two non-parallel tangent extensions: shift · a.dir = a.d, shift · b.dir = b.d.
          const denom = Math.max(1e-6, 1 - c * c);
          const alpha = (a.d - c * b.d) / denom;
          const beta = (b.d - c * a.d) / denom;
          shift = addScaled(scale(a.dir, alpha), b.dir, beta);
        }
      }
      const pOut = outer.offsetAt.get(key) ?? refuse(`a slab's vertex has no outer offset (${key})`);
      const pIn = inner.offsetAt.get(key) ?? refuse(`a slab's vertex has no inner offset (${key})`);
      const outPt = add(pOut, shift), inPt = add(pIn, shift);
      const outId = `${id}_eo_${key}`, inId = `${id}_ei_${key}`;
      const extOId = `${id}_exo_${key}`, extIId = `${id}_exi_${key}`, radExtId = `${id}_exr_${key}`;
      extraVerts.push({ id: outId, point: outPt }, { id: inId, point: inPt });
      extraEdges.push(
        { id: extOId, curve: lineCurve(ident(extOId), pOut, outPt), vertices: [`${id}_out_${key}`, outId] },
        { id: extIId, curve: lineCurve(ident(extIId), pIn, inPt), vertices: [`${id}_${key}`, inId] },
        { id: radExtId, curve: lineCurve(ident(radExtId), outPt, inPt), vertices: [outId, inId] },
      );
      node = { outId, inId, outPt, inPt, extOId, extIId, radExtId };
      extNodes.set(key, node);
      return node;
    };
    const shiftCurveByTangent = (
      C: Curve,
      eCurve: Curve,
      u0: number,
      u1: number,
      keptSense: 'forward' | 'reversed',
      F: Patch | undefined,
      X: Exact | undefined,
      d: number,
      q0: Point,
      q1: Point,
      cid: string,
    ): Curve => {
      const m = C.controlPoints.length, deg = C.degree;
      if (m === 2 && deg === 1) return { ...C, id: cid, controlPoints: [q0, q1] };
      const [c0, c1] = curveDomain(C);
      const poles = interpolateRationalCurve(C, tau => {
        const uEdge = u0 + (u1 - u0) * (c1 > c0 ? (tau - c0) / (c1 - c0) : 0);
        return addScaled(evaluateCurve(C, tau), outwardTangentAt(eCurve, keptSense, F, X, evaluateCurve(eCurve, uEdge), uEdge), d);
      }, q0, q1);
      return { ...C, id: cid, controlPoints: poles };
    };
    for (const e of rim) {
      const keptUse = facesOfEdge.get(e.id)!.find(x => !opened(x.face))!, F = allPatches.find(x => x.face === keptUse.face), use = F ? (sides.get(F)?.find(x => x.edge === e.id) ?? trySideUse(F, e.curve, e.id, size)) : null;
      const X = F ? undefined : exacts.find(x => x.face === keptUse.face);
      const out = outer.piecesOf.get(e.id)!, inn = inner.piecesOf.get(e.id)!;
      const extD = rimExtend?.get(e.id) ?? 0;
      const ts = cutsOf.get(e.id)!;
      // eslint-disable-next-line no-loop-func -- run at once: each band's deviation is gathered into the slab's
      out.forEach((po, k) => {
        let band: { surface: Surface; deviation: number };
        if (F && use) { const sa = sideParam(F, use.side, po.from).s, sb = sideParam(F, use.side, po.to).s; band = fitBand(F, use.side, sa, sb, t, target, ident(`${id}_b_${e.id}_${k}`), -reach); }
        else band = { surface: ruledBetweenCompatible(po.curve, inn[k].curve, ident(`${id}_b_${e.id}_${k}`)), deviation: 0 };
        deviation = Math.max(deviation, band.deviation);
        const sense = flipSense(keptUse.sense);
        const pushBand = (bid: string, name: string, surface: Surface, s: 'forward' | 'reversed', lp: Use[]) => {
          bands.push({ id: bid, name, surface, sense: s, loops: [brepOuterLoop(s === 'forward' ? lp : flip(lp))] });
        };
        const quadLoop = (e0: string, e1: string, e2: string, e3: string): Use[] =>
          [brepUse(e0, 'forward'), brepUse(e1, 'forward'), brepUse(e2, 'reversed'), brepUse(e3, 'reversed')];
        if (!(extD > 0)) {
          const r0 = radialAt(po.a), r1 = radialAt(po.b);
          pushBand(`${id}_band_${ident(e.id)}_${k}`, `${label}.end.${e.name ?? e.id}${out.length > 1 ? `#${k + 1}` : ''}`, band.surface, sense, quadLoop(`${id}_out_${po.id}`, r1.id, `${id}_${inn[k].id}`, r0.id));
          return;
        }
        const n0 = extNodeAt(po.a), n1 = extNodeAt(po.b);
        const u0 = ts[k], u1 = ts[k + 1];
        const outExtEdgeId = `${id}_exo_e_${ident(e.id)}_${k}`, inExtEdgeId = `${id}_exi_e_${ident(e.id)}_${k}`;
        const outExtCurve = shiftCurveByTangent(po.curve, e.curve, u0, u1, keptUse.sense, F, X, extD, n0.outPt, n1.outPt, ident(outExtEdgeId));
        const inExtCurve = shiftCurveByTangent(inn[k].curve, e.curve, u0, u1, keptUse.sense, F, X, extD, n0.inPt, n1.inPt, ident(inExtEdgeId));
        extraEdges.push({ id: outExtEdgeId, curve: outExtCurve, vertices: [n0.outId, n1.outId] }, { id: inExtEdgeId, curve: inExtCurve, vertices: [n0.inId, n1.inId] });
        const suf = `${e.name ?? e.id}${out.length > 1 ? `#${k + 1}` : ''}`;
        pushBand(`${id}_os_${ident(e.id)}_${k}`, `${label}.out.ext.${suf}`, ruledBetween(po.curve, outExtCurve, ident(`${id}_os_${e.id}_${k}`)), sense, quadLoop(`${id}_out_${po.id}`, n1.extOId, outExtEdgeId, n0.extOId));
        pushBand(`${id}_is_${ident(e.id)}_${k}`, `${label}.in.ext.${suf}`, ruledBetween(inn[k].curve, inExtCurve, ident(`${id}_is_${e.id}_${k}`)), isForward(keptUse) ? 'forward' : 'reversed', quadLoop(`${id}_${inn[k].id}`, n1.extIId, inExtEdgeId, n0.extIId));
        const shiftedBandSurf = ruledBetweenCompatible(outExtCurve, inExtCurve, ident(`${id}_be_${e.id}_${k}`));
        pushBand(`${id}_band_${ident(e.id)}_${k}`, `${label}.end.${suf}`, shiftedBandSurf, sense, quadLoop(outExtEdgeId, n1.radExtId, inExtEdgeId, n0.radExtId));
        const emitEndCap = (key: string, node: typeof n0, isCcwEnd: boolean, tag: string) => {
          if ((extVertInc.get(key) ?? 0) !== 1) return;
          const capSurf = ruledBetween(lineCurve(ident(`${id}_co_${e.id}_${k}_${tag}`), outer.offsetAt.get(key)!, node.outPt), lineCurve(ident(`${id}_ci_${e.id}_${k}_${tag}`), inner.offsetAt.get(key)!, node.inPt), ident(`${id}_cap_${e.id}_${k}_${tag}`));
          pushBand(`${id}_cap_${ident(e.id)}_${k}_${tag}`, `${label}.cap.${e.name ?? e.id}.${tag}`, capSurf, isCcwEnd ? 'forward' : 'reversed', quadLoop(node.extOId, node.radExtId, node.extIId, radialAt(key).id));
        };
        emitEndCap(po.a, n0, !isForward(keptUse), 'a');
        emitEndCap(po.b, n1, isForward(keptUse), 'b');
      });
    }
    const tolerance = Math.max(2 * deviation, near), report = { deviationMM: deviation, targetMM: target, faces: inner.faceInputs.length + outer.faceInputs.length + bands.length, minRadiusMM: minRadius };
    const outerFaces = outer.faceInputs.map(f => ({ id: f.id, name: f.name, surface: f.surface, sense: f.sense, loops: f.loops.map(l => ({ kind: l.kind, uses: outer.prefixed(l.uses) })) }));
    const innerFaces = inner.faceInputs.map(f => ({ id: f.id, name: f.name, surface: f.surface, sense: (flipSense(f.sense)) as 'forward' | 'reversed', loops: f.loops.map(l => ({ kind: l.kind, uses: flip(inner.prefixed(l.uses)) })) }));
    const bandFaces = bands.map(b => ({ id: b.id, name: b.name, surface: b.surface, sense: b.sense, loops: b.loops }));
    const brep = buildBrep({
      source: { family: 'shell', id },
      vertices: [...outer.verts, ...inner.verts, ...extraVerts].map(v => ({ ...v, tolerance: tolerance })),
      edges: [...outer.edgeInputs, ...inner.edgeInputs, ...[...radials.values()].map(r => ({ id: r.id, curve: r.curve, vertices: [r.a, r.b] as [string, string] })), ...extraEdges].map(e => ({ ...e, tolerance: tolerance })),
      tolerance: tolerance,
      bodies: [{
        id,
        kind: 'solid',
        shells: bandFaces.length
          ? [{ id: `${id}_s`, closed: true, faces: [...outerFaces, ...innerFaces, ...bandFaces] }]
          : [{ id: `${id}_so`, closed: true, faces: outerFaces }, { id: `${id}_si`, closed: true, faces: innerFaces }],
      }],
    });
    return { brep, report };
  }

  /** The opened shell (D111): the kept faces as they are, the cells turned inside out, a band at each edge of the opening. */
  const keptVertices = new Set(keptEdges.flatMap(e => [...e.vertices])), vertexPoint = indexFieldById(body.vertices, 'point');
  const bands: FaceInput[] = [], radials = new Map<string, { id: string; curve: Curve; a: string; b: string }>();
  const radialAt = (v: string) => {
    let r = radials.get(v);
    if (!r) { const p = vertexPoint.get(v)!, key = vertices.at(p), q = inner.offsetAt.get(key) ?? refuse(`a rim vertex has no offset (${v})`); r = { id: `${id}_r_${ident(v)}`, curve: lineCurve(ident(`${id}_r_${v}`), p, q), a: `o_${v}`, b: `${id}_${key}` }; radials.set(v, r); }
    return r;
  };
  // Each rim edge in the pieces its offset was cut into (exact pieces of its curve), a band on each.
  const rimPieces = new Map<string, { id: string; curve: Curve; a: string; b: string; name?: string }[]>();
  const rimVertex = (e: string, k: number, ts: readonly number[], v: readonly [string, string]) => k === 0 ? v[0] : k === ts.length - 1 ? v[1] : `${e}@${k}`;
  for (const e of rim) {
    const keptUse = facesOfEdge.get(e.id)!.find(x => !opened(x.face))!, F = allPatches.find(x => x.face === keptUse.face), use = F ? (sides.get(F)?.find(x => x.edge === e.id) ?? trySideUse(F, e.curve, e.id, size)) : null;
    const ts = cutsOf.get(e.id)!, list = inner.piecesOf.get(e.id)!, own: { id: string; curve: Curve; a: string; b: string; name?: string }[] = [];
    for (let k = 0; k + 1 < ts.length; k++) {
      const va = rimVertex(e.id, k, ts, e.vertices), vb = rimVertex(e.id, k + 1, ts, e.vertices);
      for (const [v, x] of [[va, ts[k]], [vb, ts[k + 1]]] as const) if (!vertexPoint.has(v)) vertexPoint.set(v, evaluateCurve(e.curve, x));
      const piece = { id: ts.length > 2 ? `${e.id}@${k}_${k + 1}` : e.id, curve: ts.length > 2 ? curvePiece(e.curve, ts[k], ts[k + 1], ident(`${id}_o_${e.id}_${k}`)) : e.curve, a: va, b: vb, ...(e.name ? { name: ts.length > 2 ? `${e.name}#${k + 1}` : e.name } : {}) };
      own.push(piece);
      let band: { surface: Surface; deviation: number };
      if (F && use) { const sa = sideParam(F, use.side, vertexPoint.get(va)!).s, sb = sideParam(F, use.side, vertexPoint.get(vb)!).s; band = fitBand(F, use.side, sa, sb, t, target, ident(`${id}_b_${e.id}_${k}`)); }
      // (Along an exact or trimmed face, the ruled band between the piece and its offset curve.)
      else band = { surface: ruledBetweenCompatible(piece.curve, list[k].curve, ident(`${id}_b_${e.id}_${k}`)), deviation: 0 };
      deviation = Math.max(deviation, band.deviation);
      // Along the piece (u), from it to its offset (v): the piece, the radial at its end, its offset back, the radial at its start.
      const r0 = radialAt(va), r1 = radialAt(vb);
      const loop: Use[] = [brepUse(`o_${piece.id}`, 'forward'), brepUse(r1.id, 'forward'), brepUse(`${id}_${list[k].id}`, 'reversed'), brepUse(r0.id, 'reversed')];
      // Outward is towards the opening: across the edge from the kept face (its loop's left), so the band's du × dv,
      // the edge's direction × the inward normal, faces out where the kept face's loop runs against the edge.
      const sense = flipSense(keptUse.sense);
      bands.push({ id: `${id}_band_${ident(e.id)}_${k}`, name: `${label}.rim.${e.name ?? e.id}${ts.length > 2 ? `#${k + 1}` : ''}`, surface: band.surface, sense, loops: [brepOuterLoop(sense === 'forward' ? loop : flip(loop))] });
    }
    rimPieces.set(e.id, own);
  }
  const shellTolerance = Math.max(2 * deviation, near), report = { deviationMM: deviation, targetMM: target, faces: inner.faceInputs.length, minRadiusMM: minRadius };
  const rimVertexIds = new Set<string>();
  for (const list of rimPieces.values()) for (const p of list) { keptVertices.add(p.a); keptVertices.add(p.b); rimVertexIds.add(p.a); rimVertexIds.add(p.b); }
  const keptLoop = (lid: string) => loops.get(lid)!.coedges.flatMap(cid => {
    const c = coedges.get(cid)!, list = rimPieces.get(c.edge);
    if (!list) return [{ edge: `o_${c.edge}`, sense: c.sense }];
    return (isForward(c) ? list : [...list].reverse()).map(p => ({ edge: `o_${p.id}`, sense: c.sense }));
  });
  const shell = buildBrep({
    source: { family: 'shell', id },
    vertices: [...[...keptVertices].map(v => ({ id: `o_${v}`, point: vertexPoint.get(v)!, tolerance: Math.max(body.vertices.find(x => x.id === v)?.tolerance ?? 0, rimVertexIds.has(v) ? shellTolerance : 0) })), ...inner.verts.map(v => ({ ...v, tolerance: shellTolerance }))],
    edges: [...keptEdges.filter(e => !rimPieces.has(e.id)).map(e => ({ id: `o_${e.id}`, curve: e.curve, vertices: [`o_${e.vertices[0]}`, `o_${e.vertices[1]}`] as [string, string], tolerance: e.tolerance, ...(e.name ? { name: e.name } : {}) })),
      ...[...rimPieces.values()].flat().map(p => ({ id: `o_${p.id}`, curve: p.curve, vertices: [`o_${p.a}`, `o_${p.b}`] as [string, string], tolerance: shellTolerance, ...(p.name ? { name: p.name } : {}) })),
      ...inner.edgeInputs.map(e => ({ ...e, tolerance: shellTolerance })), ...[...radials.values()].map(r => ({ id: r.id, curve: r.curve, vertices: [r.a, r.b] as [string, string], tolerance: shellTolerance }))],
    bodies: [{ id, kind: 'solid', shells: [{ id: `${id}_s`, closed: true, faces: [
      ...body.faces.filter(f => !opened(f)).map(f => ({ id: `o_${ident(f.id)}`, surface: f.surface, sense: f.sense, ...(f.name ? { name: f.name } : {}), loops: f.loops.map(lid => ({ kind: loops.get(lid)!.kind, uses: keptLoop(lid) })) })),
      ...inner.faceInputs.map(f => ({ id: f.id, name: f.name, surface: f.surface, sense: (flipSense(f.sense)) as 'forward' | 'reversed', loops: f.loops.map(l => ({ kind: l.kind, uses: flip(inner.prefixed(l.uses)) })) })),
      ...bands.map(b => ({ id: b.id, name: b.name, surface: b.surface, sense: b.sense, loops: b.loops })),
    ] }] }],
  });
  return { brep: shell, report: { ...report, deviationMM: deviation } };
}

/**
 * The piece of a NURBS curve between parameters a < b, exactly: each knot inserted to the full multiplicity there
 * (Boehm, on the homogeneous points), the middle segment kept.
 */
export function curvePiece(curve: Curve, a: number, b: number, id: string): Curve {
  let K = [...curve.knots], P = curve.controlPoints.map((p, i) => [p[0] * curve.weights[i], p[1] * curve.weights[i], p[2] * curve.weights[i], curve.weights[i]]);
  const p = curve.degree;
  for (const x of [a, b]) {
    const have = K.filter(k => k === x).length;
    for (let r = have; r < p; r++) {
      const n = P.length - 1;
      let k = p; while (k + 1 < K.length && K[k + 1] <= x) k++;
      if (k > n) k = n;
      const Q: number[][] = [];
      for (let i = 0; i <= n + 1; i++) {
        if (i <= k - p) Q.push(P[i]);
        else if (i > k) Q.push(P[i - 1]);
        else { const al = (x - K[i]) / (K[i + p] - K[i]), here = P[i], before = P[i - 1]; Q.push(here.map((c, j) => al * c + (1 - al) * before[j])); }
      }
      K = [...K.slice(0, k + 1), x, ...K.slice(k + 1)]; P = Q;
    }
  }
  // a and b now have p knots inside (p + 1 at an end of the curve): the curve's point at a is control point
  // lastIndexOf(a) − p, at b indexOf(b) − 1; the knots between clamped p + 1 times at each end.
  const first = K.lastIndexOf(a) - p, last = K.indexOf(b) - 1, Kp = [...Array(p + 1).fill(a), ...K.filter(k => k > a && k < b), ...Array(p + 1).fill(b)];
  const pts = P.slice(first, last + 1);
  return makeCurve(id, p, Kp, pts.map(h => [h[0] / h[3], h[1] / h[3], h[2] / h[3]] as Point), pts.map(h => h[3]));
}

/**
 * The wall's end along an edge on side `side` of its face, from side parameter sa to sb: the ruled band from the face's
 * side to its offset there, cubic along the edge (w ∈ [0, 1], the side's knots each once more, refined until both rows are
 * within the target), linear across. Its deviation.
 */
function fitBand(F: Patch, side: 0 | 1 | 2 | 3, sa: number, sb: number, t: number, target: number, id: string, t0 = 0): { surface: Surface; deviation: number } {
  const k = side === 0 || side === 2 ? F.ku : F.kv, lo = Math.min(sa, sb), hi = Math.max(sa, sb), toW = (x: number) => (x - sa) / (sb - sa);
  const uvAt = (w: number) => sideUV(F, side, sa + (sb - sa) * w);
  for (let r = 2; ; r++) {
    const K = cellKnots(k, lo, hi, r).map(toW).sort((x, y) => x - y), g = greville(K);
    // (Row 0 the face's offset t0 — the face itself, or a slab's outer sheet — row 1 its offset t.)
    const P = interpolate(K, g.map(w => { const [u, v] = uvAt(w); return [t0 ? offsetPoint(F, t0, u, v) : F.at(u, v), offsetPoint(F, t, u, v)]; }));
    const surface: Surface = makeSurface(id, 3, 1, K, [0, 0, 1, 1], P, P.map(r2 => r2.map(() => 1)));
    const at = surfaceEvaluator(surface);
    let deviation = 0;
    for (const w of between(g)) { const [u, v] = uvAt(w); deviation = Math.max(deviation, dist(t0 ? offsetPoint(F, t0, u, v) : F.at(u, v), at(w, 0)), dist(offsetPoint(F, t, u, v), at(w, 1))); }
    if (deviation <= target || poles(K) >= MAX_POLES) return { surface, deviation };
  }
}

// ---- Faces offset exactly ----

/**
 * A kept face whose offset is exact (R11.2c-1, D112): a plane, moved along its normal, or a circular cylinder, scaled about
 * its axis (a convex one to r − t, a hole to r + t) — affine maps, so the face's own NURBS surface and its edges map onto
 * the offset exactly, and the face keeps whatever trims it (a Boolean's, a fillet's contact).
 */
interface ExactCone {
  /** Apex point of the cone. */
  readonly apex: Point;
  /** Unit axis pointing from apex toward increasing radius. */
  readonly a: Point;
  /** Half-angle in radians (0 < alpha < pi/2). */
  readonly alpha: number;
  readonly sinA: number;
  readonly cosA: number;
  readonly tanA: number;
  /** Mid-height from apex along `a` (for zero-drift affine offset). */
  readonly hMid: number;
  /** Minimum principal radius r_min / cos(alpha) on this face. */
  readonly minPrincipalR: number;
  /** +1 if outward normal points away from axis, -1 if inward (conical hole). */
  readonly out: number;
}
interface Exact { readonly kind: 'exact'; readonly face: BrepFace; readonly name: string; readonly plane?: { readonly n: Point; readonly o: Point }; readonly cylinder?: { readonly c: Point; readonly a: Point; readonly r: number; readonly out: number }; readonly cone?: ExactCone }
const isExact = (k: Patch | Exact): k is Exact => 'kind' in k && k.kind === 'exact';
const isPatch = (k: Patch | Exact): k is Patch => !isExact(k);
function exactOf(f: BrepFace, size: number): Exact | null {
  let g: ReturnType<typeof faceGeometry>;
  try { g = faceGeometry(f, size); } catch { return null; }
  const name = f.name ?? f.id;
  if (g.kind === 'plane') return { kind: 'exact', face: f, name, plane: { n: unit(g.n), o: g.o } };
  if (g.kind === 'cylinder') return { kind: 'exact', face: f, name, cylinder: { c: g.c, a: unit(g.a), r: g.r, out: g.out } };
  if (f.analytic?.kind === 'cone') {
    const c = f.analytic;
    const alpha = c.halfAngle;
    if (!(alpha > 1e-6 && alpha < Math.PI / 2 - 1e-6)) return null;
    const a = unit(c.axis);
    const sinA = Math.sin(alpha), cosA = Math.cos(alpha), tanA = Math.tan(alpha);
    const apex = subScaled(c.origin, a, c.radius / tanA);
    const S = nurbsOf(f);
    let hMin = Infinity, hMax = -Infinity;
    for (const row of S.controlPoints) {
      for (const p of row) {
        const h = dotSub(p, apex, a);
        if (h < hMin) hMin = h;
        if (h > hMax) hMax = h;
      }
    }
    if (!(hMin > 1e-6 * size && hMax >= hMin)) return null;
    const hMid = 0.5 * (hMin + hMax);
    const minPrincipalR = (hMin * tanA) / cosA;
    return {
      kind: 'exact',
      face: f,
      name,
      cone: { apex, a, alpha, sinA, cosA, tanA, hMid, minPrincipalR, out: c.outward },
    };
  }
  return null;
}
/** A point of the exact face's surface, t inside it. */
function mapExact(X: Exact, t: number, p: Point): Point {
  if (X.plane) return subScaled(p, X.plane.n, t);
  if (X.cylinder) {
    const { c, a, r, out } = X.cylinder, d = sub(p, c), h = dot(d, a);
    return addScaled(addScaled(c, a, h), subScaled(d, a, h), (r - t * out) / r);
  }
  const { apex, a, sinA, hMid, out } = X.cone!;
  // Exact affine offset of a circular cone: shift apex by dh = t*out/sin(alpha) along axis and
  // uniformly scale about the apex by lambda = 1 - dh/hMid so the offset cone is exact (0 deviation)
  // with zero axial drift at mid-height.
  const dh = (t * out) / sinA;
  const lambda = 1 - dh / hMid;
  const newApex = addScaled(apex, a, dh);
  return addScaled(newApex, sub(p, apex), lambda);
}
function exactNormal(X: Exact, p: Point): Point {
  if (X.plane) return X.plane.n;
  if (X.cylinder) {
    const { c, a, out } = X.cylinder, d = sub(p, c);
    return scale(unit(reject3(d, a)), out > 0 ? 1 : -1);
  }
  const { apex, a, sinA, cosA, out } = X.cone!;
  const d = sub(p, apex), h = dot(d, a), radial = subScaled(d, a, h);
  const uR = unit(radial);
  return scale(subScaled(scale(uR, cosA), a, sinA), out > 0 ? 1 : -1);
}
/** The point of the exact face's surface nearest q (along its normal). */
function exactFoot(X: Exact, q: Point): Point {
  if (X.plane) return subScaled(q, X.plane.n, dotSub(q, X.plane.o, X.plane.n));
  if (X.cylinder) {
    const { c, a, r } = X.cylinder, d = sub(q, c), h = dot(d, a), radial = subScaled(d, a, h), l = len(radial);
    return add(addScaled(c, a, h), l > 0 ? scale(radial, r / l) : scale(unitCross(a, Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]), r));
  }
  const { apex, a, sinA, cosA } = X.cone!;
  const d = sub(q, apex), h = dot(d, a), radial = subScaled(d, a, h), l = len(radial);
  const uR = l > 0 ? div3(radial, l) : unitCross(a, Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]);
  const s = Math.max(0, h * cosA + l * sinA);
  return add(apex, addScaled(scale(a, s * cosA), uR, s * sinA));
}
const mapCurve = (X: Exact, t: number, c: Curve, id: string): Curve => ({ ...c, id, controlPoints: c.controlPoints.map(p => mapExact(X, t, p)) });
const mapSurface = (X: Exact, t: number, S: Surface, id: string): Surface => ({ ...S, id, controlPoints: S.controlPoints.map(row => row.map(p => mapExact(X, t, p))) });
/** Refused where a convex cylinder or cone is no wider than the wall (its offset gone, or a line); its radius, against the wall. */
function exactFold(exacts: readonly Exact[], t: number): number {
  let min = Infinity;
  for (const X of exacts) {
    const info = X.cylinder && X.cylinder.out > 0 ? ['cylinder', 'radius', X.cylinder.r] as const : X.cone && X.cone.out > 0 ? ['cone', 'minimum principal radius', X.cone.minPrincipalR] as const : null;
    if (!info) continue;
    if (t >= info[2]) refuse(`[OFFSET_FOLDS] face ${X.name} (a ${info[0]}) curves more tightly than the wall: its ${info[1]} ${+info[2].toPrecision(6)} mm, the wall ${t} mm — the offset turns over`);
    min = Math.min(min, info[2]);
  }
  return min;
}
/** A curve's parameters cut so no piece has more control points than a surface may (a band on each). */
export function chunksOf(c: Curve): number[] {
  const [c0, c1] = curveDomain(c), ts = [c0];
  if (c.controlPoints.length <= MAX_POLES) return [c0, c1];
  // (A piece from knot a to b has degree + 1 poles and one more for each knot between, counted with multiplicity.)
  const inner = c.knots.slice(c.degree + 1, c.knots.length - c.degree - 1);
  let count = 0;
  for (let i = 0; i < inner.length; i++) {
    count++;
    const x = inner[i];
    if (count + c.degree + 1 >= MAX_POLES && x > ts[ts.length - 1] && x < c1 && (i + 1 >= inner.length || inner[i + 1] !== x)) { ts.push(x); count = 0; }
  }
  ts.push(c1);
  return ts;
}
/** Solve small n×n linear system A * X = B (each row of B is a 3D point) via Gaussian elimination with partial pivoting. */
function solveLinearPoints(A: number[][], B: Point[]): Point[] {
  const res = solveDenseLinearMulti(A, B, 1e-14);
  if (!res) refuse('singular rational curve interpolation while extending a concave region rim');
  return res as Point[];
}

/** Build an exact or Greville-matched ruled surface between two curves on possibly different knot vectors. */
function ruledBetweenCompatible(a: Curve, b: Curve, id: string): Surface {
  if (a.degree === b.degree && a.controlPoints.length === b.controlPoints.length && a.knots.length === b.knots.length
    && a.knots.every((k, i) => Math.abs(k - b.knots[i]) <= 1e-12) && a.weights.every((w, i) => Math.abs(w - b.weights[i]) <= 1e-12)) {
    return ruledBetween(a, b, id);
  }
  let ca: Curve = { ...a, knots: normKnots01(a.knots) }, cb: Curve = { ...b, knots: normKnots01(b.knots) };
  if (ca.degree === cb.degree && ca.weights.every(w => Math.abs(w - 1) <= 1e-12) && cb.weights.every(w => Math.abs(w - 1) <= 1e-12)) {
    const deg = ca.degree, findKey = (m: Map<number, number>, k: number) => [...m.keys()].find(x => Math.abs(x - k) <= 1e-10) ?? k;
    const countMult = (knots: readonly number[]) => {
      const m = new Map<number, number>();
      for (let i = deg + 1; i < knots.length - deg - 1; i++) incMapCount(m, findKey(m, knots[i]));
      return m;
    };
    const ma = countMult(ca.knots), mb = countMult(cb.knots), allKnots = new Map<number, number>(ma);
    for (const [k, cnt] of mb) { const key = findKey(allKnots, k); allKnots.set(key, Math.max(allKnots.get(key) ?? 0, cnt)); }
    const getMult = (m: Map<number, number>, k: number) => [...m].find(([x]) => Math.abs(x - k) <= 1e-10)?.[1] ?? 0;
    const plan = [...allKnots].map(([k, cnt]) => [k, Math.max(0, cnt - getMult(ma, k)), Math.max(0, cnt - getMult(mb, k))] as const);
    if (ca.controlPoints.length + plan.reduce((s, p) => s + p[1], 0) <= MAX_POLES && cb.controlPoints.length + plan.reduce((s, p) => s + p[2], 0) <= MAX_POLES) {
      for (const [k, ea, eb] of plan) {
        if (ea) ca = insertCurveKnotCoefficientsTrusted(ca, k, ea).candidate;
        if (eb) cb = insertCurveKnotCoefficientsTrusted(cb, k, eb).candidate;
      }
      if (ca.controlPoints.length === cb.controlPoints.length && ca.knots.length === cb.knots.length) return ruledBetween(ca, cb, id);
    }
  }
  // Fallback: interpolate both curves on the finer curve's knot vector (capped at MAX_POLES).
  const ref = ca.controlPoints.length >= cb.controlPoints.length ? ca : cb;
  const deg = ref.degree, m = ref.controlPoints.length, knots = ref.knots;
  const fitOnRef = (c: Curve): Point[] => {
    const [d0, d1] = curveDomain(c);
    return interpolateRationalCurve(ref, tau => evaluateCurve(c, d0 + (d1 - d0) * tau), c.controlPoints[0], c.controlPoints[c.controlPoints.length - 1]);
  };
  const pA = fitOnRef(ca), pB = fitOnRef(cb);
  return makeSurface(id, deg, 1, [...knots], [0, 0, 1, 1], pA.map((p, i) => [p, pB[i]]), Array.from({ length: m }, () => [1, 1]));
}

/** The ruled surface from curve a (v = 0) to curve b (v = 1), the two of one degree, knots and weights. */
function ruledBetween(a: Curve, b: Curve, id: string): Surface {
  return makeSurface(id, a.degree, 1, [...a.knots], [0, 0, 1, 1], a.controlPoints.map((p, i) => [p, b.controlPoints[i]]), a.weights.map(w => [w, w]));
}

// ---- Faces as patches ----

/** A face as a whole patch: its surface, its outward sign, its domain and its distinct knots with their multiplicities. */
interface Patch { readonly face: BrepFace; readonly name: string; readonly S: Surface; readonly sense: 1 | -1; readonly U: [number, number]; readonly V: [number, number]; readonly ku: Knots; readonly kv: Knots; readonly at: (u: number, v: number) => Point; readonly d2: Derivs; readonly trimmed?: true; readonly uvBox?: readonly [number, number, number, number] }
interface Knots { readonly at: number[]; readonly mult: number[] }
function knotsOf(K: readonly number[]): Knots {
  const at: number[] = [], mult: number[] = [];
  for (const x of K) { if (at.length && x === at[at.length - 1]) mult[mult.length - 1]++; else { at.push(x); mult.push(1); } }
  return { at, mult };
}
function patchOf(f: BrepFace, size: number): Patch {
  const S = nurbsOf(f), { u, v } = surfaceDomain(S);
  if (S.degreeU > 3 || S.degreeV > 3) refuse(`face ${f.name ?? f.id} is of degree above 3 (the offset is fitted cubic)`);
  void size;
  return { face: f, name: f.name ?? f.id, S, sense: senseSign(f.sense), U: [u[0], u[1]], V: [v[0], v[1]], ku: knotsOf(S.knotsU), kv: knotsOf(S.knotsV), at: surfaceEvaluator(S), d2: new Derivs(S) };
}

/**
 * A face's point and first and second derivatives at (u, v), the surface checked once (the kernel's evaluators check
 * it at every call — most of this route's time before): rational B-spline, derivative basis functions (Piegl & Tiller
 * A2.3), the quotient rule. Results in the instance's own arrays, read before the next call.
 */
class Derivs {
  readonly P: Point = [0, 0, 0]; readonly Su: Point = [0, 0, 0]; readonly Sv: Point = [0, 0, 0]; readonly Suu: Point = [0, 0, 0]; readonly Suv: Point = [0, 0, 0]; readonly Svv: Point = [0, 0, 0];
  private readonly nu: number; private readonly nv: number;
  private readonly du: number[][] = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]]; private readonly dv: number[][] = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
  private readonly A: number[] = new Array<number>(4 * 9).fill(0);
  private lastU = NaN; private lastOrderU = 0; private lastIu = 0;
  private lastV = NaN; private lastOrderV = 0; private lastIv = 0;
  constructor(private readonly S: Surface) { this.nu = S.controlPoints.length - 1; this.nv = S.controlPoints[0].length - 1; }
  /** Fills P and the derivatives at (u, v); `order` 1 skips the second ones. */
  at(u: number, v: number, order: 1 | 2 = 2): void {
    const S = this.S, pu = S.degreeU, pv = S.degreeV;
    let iu: number, iv: number;
    if (u === this.lastU && order <= this.lastOrderU) {
      iu = this.lastIu;
    } else {
      iu = findSpan(this.nu, pu, u, S.knotsU);
      dersBasis(iu, u, pu, order, S.knotsU, this.du);
      this.lastU = u; this.lastOrderU = order; this.lastIu = iu;
    }
    if (v === this.lastV && order <= this.lastOrderV) {
      iv = this.lastIv;
    } else {
      iv = findSpan(this.nv, pv, v, S.knotsV);
      dersBasis(iv, v, pv, order, S.knotsV, this.dv);
      this.lastV = v; this.lastOrderV = order; this.lastIv = iv;
    }
    if (order === 1) {
      let a0 = 0, a1 = 0, a2 = 0, a3 = 0, u0 = 0, u1 = 0, u2 = 0, u3 = 0, v0 = 0, v1 = 0, v2 = 0, v3 = 0;
      const du0 = this.du[0], du1 = this.du[1], dv0 = this.dv[0], dv1 = this.dv[1], cps = S.controlPoints, ws = S.weights;
      for (let a = 0; a <= pu; a++) {
        const cpRow = cps[iu - pu + a], wRow = ws[iu - pu + a], b0u = du0[a], b1u = du1[a];
        for (let b = 0; b <= pv; b++) {
          const cp = cpRow[iv - pv + b], w = wRow[iv - pv + b], X = cp[0] * w, Y = cp[1] * w, Z = cp[2] * w;
          const b0v = dv0[b], b1v = dv1[b], f00 = b0u * b0v, f10 = b1u * b0v, f01 = b0u * b1v;
          a0 += f00 * X; a1 += f00 * Y; a2 += f00 * Z; a3 += f00 * w;
          u0 += f10 * X; u1 += f10 * Y; u2 += f10 * Z; u3 += f10 * w;
          v0 += f01 * X; v1 += f01 * Y; v2 += f01 * Z; v3 += f01 * w;
        }
      }
      const invW = 1 / a3, px = a0 * invW, py = a1 * invW, pz = a2 * invW;
      this.P[0] = px; this.P[1] = py; this.P[2] = pz;
      this.Su[0] = (u0 - u3 * px) * invW; this.Su[1] = (u1 - u3 * py) * invW; this.Su[2] = (u2 - u3 * pz) * invW;
      this.Sv[0] = (v0 - v3 * px) * invW; this.Sv[1] = (v1 - v3 * py) * invW; this.Sv[2] = (v2 - v3 * pz) * invW;
      return;
    }
    // Homogeneous sums: A[(k·3 + l)·4 + c] for ∂^k u ∂^l v (k + l ≤ 2), c = x, y, z, w.
    const A = this.A; A.fill(0);
    for (let a = 0; a <= pu; a++) for (let b = 0; b <= pv; b++) {
      const cp = S.controlPoints[iu - pu + a][iv - pv + b], w = S.weights[iu - pu + a][iv - pv + b], X = cp[0] * w, Y = cp[1] * w, Z = cp[2] * w;
      for (let k = 0; k <= 2; k++) for (let l = 0; k + l <= 2; l++) {
        const f = this.du[k][a] * this.dv[l][b], o = (k * 3 + l) * 4;
        A[o] += f * X; A[o + 1] += f * Y; A[o + 2] += f * Z; A[o + 3] += f * w;
      }
    }
    const w = A[3], wu = A[3 * 4 + 3], wv = A[1 * 4 + 3];
    for (let c = 0; c < 3; c++) {
      const p = A[c] / w, su = (A[3 * 4 + c] - wu * p) / w, sv = (A[1 * 4 + c] - wv * p) / w;
      this.P[c] = p; this.Su[c] = su; this.Sv[c] = sv;
      const wuu = A[6 * 4 + 3], wuv = A[4 * 4 + 3], wvv = A[2 * 4 + 3];
      this.Suu[c] = (A[6 * 4 + c] - 2 * wu * su - wuu * p) / w;
      this.Suv[c] = (A[4 * 4 + c] - wu * sv - wv * su - wuv * p) / w;
      this.Svv[c] = (A[2 * 4 + c] - 2 * wv * sv - wvv * p) / w;
    }
  }
}
const findSpan = (n: number, p: number, u: number, K: readonly number[]): number =>
  u <= K[p] ? p : u >= K[n + 1] ? n : findSpanCore(K, p, n + 1, u, K[n + 1], p);
/** Basis functions and their derivatives up to `order` at u (Piegl & Tiller A2.3), into out[k][0 … p]. */
function dersBasis(i: number, u: number, p: number, order: number, K: readonly number[], out: number[][]): void {
  const ders = bsplineBasisDersAtSpan(i, u, p, K, order);
  for (let k = 0; k <= order; k++) {
    const row = ders[k];
    for (let j = 0; j <= p; j++) out[k][j] = row ? row[j] : 0;
  }
}
const cross3 = (a: Point, b: Point): Point => cross(a, b);
/** Step a boundary parameter slightly inward from domain edges for smooth pole normal/curvature limits. */
function stepInward(x: number, dom: readonly [number, number], frac: number): number {
  const span = dom[1] - dom[0];
  if (x <= dom[0] + 1e-12 * span) return dom[0] + frac * span;
  if (x >= dom[1] - 1e-12 * span) return dom[1] - frac * span;
  return x;
}
/** True when a patch domain side is collapsed to a single pole vertex (e.g., north/south pole of a scaled sphere/ellipsoid). */
function isCollapsedSide(F: Patch, side: 0 | 1 | 2 | 3, size: number): boolean {
  const [a0, a1] = side === 0 || side === 2 ? F.U : F.V;
  const p0 = sidePoint(F, side, a0);
  const tol = 1e-7 * Math.max(1, size);
  for (let k = 1; k <= 4; k++) {
    if (dist(sidePoint(F, side, a0 + (a1 - a0) * k / 4), p0) > tol) return false;
  }
  return true;
}
/** Evaluate the surface point and outward unit normal at (u, v) in a single derivative pass (exact L'Hôpital limit at poles). */
function evalPointAndNormal(F: Patch, u: number, v: number, outPt: Point | null, outN: Point): void {
  const d = F.d2;
  d.at(u, v, 1);
  if (outPt) { outPt[0] = d.P[0]; outPt[1] = d.P[1]; outPt[2] = d.P[2]; }
  let n = cross3(d.Su, d.Sv), l = len(n);
  const suL = len(d.Su), svL = len(d.Sv);
  const scaleRef = Math.max(1e-12, suL * svL, suL, svL);
  if (!(l > 1e-10 * scaleRef)) {
    // At a collapsed pole (Su = 0 at v-boundary or Sv = 0 at u-boundary), L'Hôpital's rule yields
    // the exact limiting normal direction: Suv × Sv (v-pole) or Su × Suv (u-pole), oriented by an interior probe.
    d.at(u, v, 2);
    let cand: Point = suL <= svL ? cross3(d.Suv, d.Sv) : cross3(d.Su, d.Suv);
    const cl = len(cand);
    if (cl > 1e-12) {
      // Match sign to the smooth interior normal just inside the domain boundary.
      const uu = stepInward(u, F.U, 1e-4), vv = stepInward(v, F.V, 1e-4);
      d.at(uu, vv, 1);
      const refN = cross3(d.Su, d.Sv);
      if (dot(cand, refN) < 0) cand = neg(cand);
      n = cand;
      l = cl;
    } else {
      for (const frac of [1e-4, 1e-3, 5e-3]) {
        const uu = stepInward(u, F.U, frac), vv = stepInward(v, F.V, frac);
        d.at(uu, vv, 1);
        n = cross3(d.Su, d.Sv);
        l = len(n);
        if (l > 1e-12) break;
      }
    }
  }
  const signed = l * F.sense;
  if (!(Math.abs(signed) > 1e-300)) refuse(`face ${F.name} has no normal at (${u}, ${v})`);
  const inv = 1 / signed;
  outN[0] = n[0] * inv; outN[1] = n[1] * inv; outN[2] = n[2] * inv;
}
function normalUnitAt(F: Patch, u: number, v: number): Point {
  const n: Point = [0, 0, 0];
  evalPointAndNormal(F, u, v, null, n);
  return n;
}
const _tmpPt: Point = [0, 0, 0];
const _tmpN: Point = [0, 0, 0];
function offsetPointInto(F: Patch, t: number, u: number, v: number, out: Point): void {
  evalPointAndNormal(F, u, v, _tmpPt, _tmpN);
  out[0] = _tmpPt[0] - t * _tmpN[0];
  out[1] = _tmpPt[1] - t * _tmpN[1];
  out[2] = _tmpPt[2] - t * _tmpN[2];
}
/** The point t inside the face at (u, v), along its outward normal (with exact inward limit at surface poles). */
function offsetPoint(F: Patch, t: number, u: number, v: number): Point {
  const out: Point = [0, 0, 0];
  offsetPointInto(F, t, u, v, out);
  return out;
}
/** The outward unit normal of the face at (u, v). */
function normalOf(F: Patch, u: number, v: number): Point {
  return normalUnitAt(F, u, v);
}
/** A point of a side of the face's domain: 0 v = V0 (along u), 1 u = U1 (along v), 2 v = V1, 3 u = U0. */
function sidePoint(F: Patch, side: number, s: number): Point {
  return side === 0 ? F.at(s, F.V[0]) : side === 1 ? F.at(F.U[1], s) : side === 2 ? F.at(s, F.V[1]) : F.at(F.U[0], s);
}
const sideUV = (F: Patch, side: number, s: number): [number, number] => side === 0 ? [s, F.V[0]] : side === 1 ? [F.U[1], s] : side === 2 ? [s, F.V[1]] : [F.U[0], s];
function minDistParam1D(a0: number, a1: number, N: number, maxIt: number, evalAt: (s: number) => Point, p: Point): { s: number; d: number } {
  let best = a0, bd = Infinity;
  for (let i = 0; i <= N; i++) { const s = a0 + (a1 - a0) * i / N, d = dist(evalAt(s), p); if (d < bd) { bd = d; best = s; } }
  if (bd <= 1e-14) return { s: best, d: bd };
  let lo = Math.max(a0, best - (a1 - a0) / N), hi = Math.min(a1, best + (a1 - a0) / N);
  const g = (Math.sqrt(5) - 1) / 2, tol = 1e-15 * (a1 - a0);
  let x1 = hi - g * (hi - lo), x2 = lo + g * (hi - lo);
  let f1 = dist(evalAt(x1), p), f2 = dist(evalAt(x2), p);
  for (let it = 0; it < maxIt && hi - lo > tol; it++) {
    if (f1 < f2) {
      hi = x2; x2 = x1; f2 = f1;
      x1 = hi - g * (hi - lo); f1 = dist(evalAt(x1), p);
    } else {
      lo = x1; x1 = x2; f1 = f2;
      x2 = lo + g * (hi - lo); f2 = dist(evalAt(x2), p);
    }
  }
  const s = (lo + hi) / 2, ds = dist(evalAt(s), p);
  return bd < ds ? { s: best, d: bd } : { s, d: ds };
}
/** The parameter on a side of the face nearest a point (sampled, then golden section). */
function sideParam(F: Patch, side: number, p: Point): { s: number; d: number } {
  const [a0, a1] = side === 0 || side === 2 ? F.U : F.V;
  return minDistParam1D(a0, a1, 32, 80, s => sidePoint(F, side, s), p);
}
/** Where a point on the face's boundary lies, as (u, v). */
function project(F: Patch, p: Point): [number, number] {
  let best: [number, number] = [F.U[0], F.V[0]], bd = Infinity;
  for (let k = 0; k < 4; k++) { const { s, d } = sideParam(F, k, p); if (d < bd) { bd = d; best = sideUV(F, k, s); } }
  return best;
}
/** A coedge's edge as a run along one side of the face: the side, and its parameters at the edge's start and end. */
interface SideUse { readonly edge: string; readonly side: 0 | 1 | 2 | 3; readonly s0: number; readonly s1: number }
function trySideUse(F: Patch, curve: Curve, edge: string, size: number): SideUse | null {
  const [c0, c1] = curveDomain(curve), a = evaluateCurve(curve, c0), m = evaluateCurve(curve, (c0 + c1) / 2), b = evaluateCurve(curve, c1);
  for (const side of [0, 1, 2, 3] as const) {
    const pa = sideParam(F, side, a), pm = sideParam(F, side, m), pb = sideParam(F, side, b);
    if (Math.max(pa.d, pm.d, pb.d) < 1e-7 * size) return { edge, side, s0: pa.s, s1: pb.s };
  }
  return null;
}
function sideUse(F: Patch, curve: Curve, edge: string, size: number): SideUse {
  return trySideUse(F, curve, edge, size) ?? refuse(`face ${F.name}: an edge of it does not run along its patch's boundary (a trimmed face is not supported yet)`);
}
function nearestPatchUV(F: Patch, p: Point, size: number): [number, number] {
  const [bu, bv] = project(F, p);
  if (dist(F.at(bu, bv), p) <= 1e-5 * Math.max(1, size)) return [bu, bv];
  return gridNearestUV(F, p, 6);
}
function trimUvBox(
  F: Patch,
  coedgeIds: readonly string[],
  coedges: ReadonlyMap<string, Brep['coedges'][number]>,
  edges: ReadonlyMap<string, Brep['edges'][number]>,
  size: number,
): readonly [number, number, number, number] {
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const cid of coedgeIds) {
    const curve = edges.get(coedges.get(cid)!.edge)!.curve, [t0, t1] = curveDomain(curve);
    for (let k = 0; k <= 6; k++) {
      const [u, v] = nearestPatchUV(F, evaluateCurve(curve, t0 + (t1 - t0) * k / 6), size);
      if (u < u0) u0 = u; if (u > u1) u1 = u;
      if (v < v0) v0 = v; if (v > v1) v1 = v;
    }
  }
  const padU = 1e-3 * (F.U[1] - F.U[0]), padV = 1e-3 * (F.V[1] - F.V[0]);
  return [
    Math.max(F.U[0], u0 - padU),
    Math.min(F.U[1], u1 + padU),
    Math.max(F.V[0], v0 - padV),
    Math.min(F.V[1], v1 + padV),
  ];
}
/** An edge curve's parameter at a point on it (sampled, then golden section). */
function curveParam(curve: Curve, p: Point): number {
  const [c0, c1] = curveDomain(curve);
  return minDistParam1D(c0, c1, 64, 90, curveEvaluator(curve), p).s;
}
/**
 * The run of edge pieces along a side of the face from s0 to s1 (side parameters), as coedges going that way: the
 * pieces of the face's edges on that side whose ends lie within the run.
 */
function boundaryRun(F: Patch, sidePieces: readonly { readonly a: number; readonly b: number; readonly id: string }[], side: 0 | 1 | 2 | 3, s0: number, s1: number): { edge: string; sense: 'forward' | 'reversed' }[] {
  const lo = Math.min(s0, s1), hi = Math.max(s0, s1), eps = 1e-9 * Math.max(1, Math.abs(hi - lo)), up = s1 > s0, out: { at: number; edge: string; sense: 'forward' | 'reversed' }[] = [];
  for (let i = 0; i < sidePieces.length; i++) {
    const p = sidePieces[i], a = p.a, b = p.b;
    if (Math.min(a, b) < lo - eps || Math.max(a, b) > hi + eps) continue;
    out.push({ at: Math.min(a, b), edge: p.id, sense: (b > a) === up ? 'forward' : 'reversed' });
  }
  out.sort((x, y) => up ? x.at - y.at : y.at - x.at);
  if (!out.length) refuse(`face ${F.name}: no edge runs along its side ${side} between ${s0} and ${s1}`);
  return out.map(x => ({ edge: x.edge, sense: x.sense }));
}

/** Points the same within `near` are one vertex (delegates to shared 27-neighbor welder). */
class Registry {
  private readonly idx: SpatialVertexIndex27;
  constructor(near: number) { this.idx = new SpatialVertexIndex27(near); }
  at(p: Point): string { return `v${this.idx.getOrInsertPoint(p)}`; }
  keys(): string[] { return Array.from({ length: this.idx.size }, (_, i) => `v${i}`); }
}

// ---- Edges between faces ----

/** Every edge between two kept faces: the largest angle between their outward normals, at its middle and quarters (and ends with `ends`). */
function meetsOf(body: Brep, kept: ReadonlyMap<string, Patch | Exact>, ends = false): { edge: string; angle: number }[] {
  const loops = indexById(body.loops), coedges = indexById(body.coedges), uses = new Map<string, BrepFace[]>();
  for (const f of body.faces) for (const lid of f.loops) for (const cid of loops.get(lid)!.coedges) { const e = coedges.get(cid)!.edge; uses.set(e, [...(uses.get(e) ?? []), f]); }
  const out: { edge: string; angle: number }[] = [];
  for (const e of body.edges) {
    const fs = uses.get(e.id) ?? [];
    if (fs.length === 1) continue;
    if (fs.length !== 2) throw new Error('an edge with other than two faces');
    if (fs[0] === fs[1]) continue;
    const A = kept.get(fs[0].id), B = kept.get(fs[1].id);
    if (!A || !B) continue;
    const [c0, c1] = curveDomain(e.curve);
    let angle = 0;
    for (const x of ends ? [0, 0.25, 0.5, 0.75, 1] : [0.25, 0.5, 0.75]) {
      const t = x <= 0 ? c0 : x >= 1 ? c1 : Math.min(c1, Math.max(c0, c0 + (c1 - c0) * x));
      const p = evaluateCurve(e.curve, t), na = normalNear(A, p), nb = normalNear(B, p);
      angle = Math.max(angle, Math.atan2(len(cross(na, nb)), dot(na, nb)));
    }
    out.push({ edge: e.id, angle });
  }
  return out;
}
/** A kept face's outward unit normal at a point on its boundary (or interior trim curve). */
function normalNear(k: Patch | Exact, p: Point): Point {
  if (isExact(k)) return exactNormal(k, p);
  const [u, v] = nearestPatchUV(k, p, len(p));
  return normalOf(k, u, v);
}

// ---- Folding and thin walls ----

/** The face's largest convex principal curvature at (u, v); NaN where the second derivatives are not defined. */
function convexCurvature(F: Patch, u: number, v: number, sign: 1 | -1 = 1): number {
  // (From the fundamental forms against the unit normal Su × Sv; convex towards the inside, positive, for the outward one.)
  const d = F.d2;
  let uu = u, vv = v;
  d.at(uu, vv, 2);
  let E = dot(d.Su, d.Su), Fm = dot(d.Su, d.Sv), G = dot(d.Sv, d.Sv), det = E * G - Fm * Fm;
  // At a collapsed surface pole (e.g. north/south pole of a scaled sphere/ellipsoid), |Su| or |Sv| vanishes
  // while the true limiting curvature is finite: step slightly inward from the pole boundary.
  if (!(det > 1e-10 * Math.max(1e-20, E * G)) || E <= 1e-10 * G || G <= 1e-10 * E) {
    uu = stepInward(u, F.U, 1e-3);
    vv = stepInward(v, F.V, 1e-3);
    d.at(uu, vv, 2);
    E = dot(d.Su, d.Su); Fm = dot(d.Su, d.Sv); G = dot(d.Sv, d.Sv); det = E * G - Fm * Fm;
  }
  const N = cross3(d.Su, d.Sv), l = len(N);
  if (!(l > 1e-300) || !(det > 1e-20 * Math.max(1e-20, E * G))) return NaN;
  const n: Point = div3(N, l), L = dot(n, d.Suu), M = dot(n, d.Suv), Nn = dot(n, d.Svv);
  const H = (E * Nn - 2 * Fm * M + G * L) / (2 * det), K = (L * Nn - M * M) / det, root = Math.sqrt(Math.max(0, H * H - K));
  // (sign −1: the largest concave one, for an offset outwards.)
  return Math.max(-sign * F.sense * (H - root), -sign * F.sense * (H + root));
}
/** A knot span's end moved inside it by rounding where it is an interior knot (C¹ there: the second derivatives one-sided). */
const inside = (x: number, lo: number, hi: number, k: Knots) => x === lo && lo > k.at[0] ? lo + 1e-9 * (hi - lo) : x === hi && hi < k.at[k.at.length - 1] ? hi - 1e-9 * (hi - lo) : x;
/**
 * Refused where t·κ ≥ 1 for a convex principal curvature κ (the offset turns over there). Each knot span sampled on a
 * 9 × 9 grid with its edges — the tightest curvature of a SubD cap lies on its boundary, beside its extraordinary corner
 * (1.480 mm on the cube's, where interior points gave 1.509) — and from the largest samples, a climb (each parameter in
 * turn, golden section, the step halving) to the local largest. The tightest radius.
 */
function foldCheck(faces: readonly Patch[], t: number, sign: 1 | -1 = 1): number {
  const climbSeed = (s: { F: Patch; k: number; u: number; v: number; u0: number; u1: number; v0: number; v1: number; sign: 1 | -1 }) => {
    let { u, v } = s, h = Math.max(s.u1 - s.u0, s.v1 - s.v0) / 8;
    for (let round = 0; round < 20; round++, h /= 2) {
      u = climb(s.F, u, v, Math.max(s.u0, u - h), Math.min(s.u1, u + h), true, s);
      v = climb(s.F, u, v, Math.max(s.v0, v - h), Math.min(s.v1, v + h), false, s);
    }
    const k = Math.max(s.k, convexCurvature(s.F, u, v, sign) || 0);
    if (t * k >= 1) refuse(`[OFFSET_FOLDS] face ${s.F.name} curves more tightly than the wall at (${+u.toFixed(6)}, ${+v.toFixed(6)}): its radius there ${+(1 / k).toPrecision(6)} mm, the wall ${t} mm — the offset turns over`);
    return k;
  };
  const seeds: { F: Patch; k: number; u: number; v: number; u0: number; u1: number; v0: number; v1: number; sign: 1 | -1 }[] = [];
  for (const F of faces) {
    const [bU0, bU1, bV0, bV1] = F.uvBox ?? [F.U[0], F.U[1], F.V[0], F.V[1]];
    const nSpan = Math.max(1, F.ku.at.length - 1) * Math.max(1, F.kv.at.length - 1);
    const stepN = nSpan > 8 ? 4 : 8;
    for (let a = 0; a + 1 < F.ku.at.length; a++) for (let c = 0; c + 1 < F.kv.at.length; c++) {
      const u0 = Math.max(F.ku.at[a], bU0), u1 = Math.min(F.ku.at[a + 1], bU1), v0 = Math.max(F.kv.at[c], bV0), v1 = Math.min(F.kv.at[c + 1], bV1);
      if (!(u1 > u0 + 1e-12 && v1 > v0 + 1e-12)) continue;
      for (let i = 0; i <= stepN; i++) for (let j = 0; j <= stepN; j++) {
        const u = inside(u0 + (u1 - u0) * i / stepN, u0, u1, F.ku), v = inside(v0 + (v1 - v0) * j / stepN, v0, v1, F.kv), k = convexCurvature(F, u, v, sign);
        if (k > 0) {
          const seed = { F, k, u, v, u0, u1, v0, v1, sign };
          if (t > 0 && t * k >= 1) climbSeed(seed);
          seeds.push(seed);
        }
      }
    }
  }
  // (The six largest samples climbed: only the largest curvature decides.)
  seeds.sort((x, y) => y.k - x.k);
  let kmax = 0;
  for (const s of seeds.slice(0, 6)) {
    const k = climbSeed(s);
    if (k > kmax) kmax = k;
  }
  return kmax > 0 ? 1 / kmax : Infinity;
}
/** Golden section for the largest convex curvature along u (or v) on [lo, hi], the other parameter held. */
function climb(F: Patch, u: number, v: number, lo: number, hi: number, alongU: boolean, s: { u0: number; u1: number; v0: number; v1: number; sign: 1 | -1 }): number {
  const g = (Math.sqrt(5) - 1) / 2, kOf = (x: number) => { const y = alongU ? inside(x, s.u0, s.u1, F.ku) : inside(x, s.v0, s.v1, F.kv), k = alongU ? convexCurvature(F, y, v, s.sign) : convexCurvature(F, u, y, s.sign); return Number.isNaN(k) ? -Infinity : k; };
  let a = lo, b = hi, x1 = b - g * (b - a), x2 = a + g * (b - a), f1 = kOf(x1), f2 = kOf(x2);
  for (let it = 0; it < 24; it++) { if (f1 > f2) { b = x2; x2 = x1; f2 = f1; x1 = b - g * (b - a); f1 = kOf(x1); } else { a = x1; x1 = x2; f1 = f2; x2 = a + g * (b - a); f2 = kOf(x2); } }
  // The ends too: the largest is often at the span's edge.
  const best = [[(a + b) / 2, kOf((a + b) / 2)], [lo, kOf(lo)], [hi, kOf(hi)], [alongU ? u : v, kOf(alongU ? u : v)]].sort((p, q) => q[1] - p[1])[0][0];
  return alongU ? inside(best, s.u0, s.u1, F.ku) : inside(best, s.v0, s.v1, F.kv);
}

/**
 * Refused where an offset point (each fitted cell's interpolation points) comes nearer than the wall to another part of
 * the body — a wall thinner than twice the wall there, where the offsets of its two sides would cross. Candidates from
 * the body's tessellation within the wall, then the nearest point on that face's own surface (Newton from the
 * triangle's parameters).
 */
function thinCheck(body: Brep, faces: readonly Patch[], fits: readonly FaceFit[], t: number, openedFaces: readonly Patch[] = [], exacts: readonly Exact[] = [], trimmed: readonly Patch[] = []): void {
  const { mesh, parameters } = tessellateBrepWithParameters(body, { segmentsPerQuarter: 16 }), P = mesh.positions, I = mesh.indices;
  const faceOfTri = new Int32Array(I.length / 3), uvOf = new Float64Array(2 * P.length / 3), patchOfFace = new Map([...faces, ...trimmed].map(F => [F.face.id, F])), trimmedOfFace = new Map(trimmed.map(T => [T.face.id, T])), openedOf = new Map(openedFaces.map(F => [F.face.id, F])), exactOfFace = new Map(exacts.map(X => [X.face.id, X]));
  mesh.faces.forEach((mf, k) => { for (let i = mf.indexOffset / 3; i < (mf.indexOffset + mf.indexCount) / 3; i++) faceOfTri[i] = k; const par = parameters.get(mf.faceId); if (par) par.uv.forEach((uv, j) => { uvOf[2 * (mf.vertexOffset + j)] = uv[0]; uvOf[2 * (mf.vertexOffset + j) + 1] = uv[1]; }); });
  // Triangles by grid cell of at least the wall's size, bounded below by bodyScale/32 so
  // thin walls (t <= 0.01 mm) never allocate billions of grid cells and OOM (#4357).
  let gx0 = Infinity, gy0 = Infinity, gz0 = Infinity, gx1 = -Infinity, gy1 = -Infinity, gz1 = -Infinity;
  for (let p = 0; p < P.length; p += 3) {
    if (P[p] < gx0) gx0 = P[p]; if (P[p] > gx1) gx1 = P[p];
    if (P[p + 1] < gy0) gy0 = P[p + 1]; if (P[p + 1] > gy1) gy1 = P[p + 1];
    if (P[p + 2] < gz0) gz0 = P[p + 2]; if (P[p + 2] > gz1) gz1 = P[p + 2];
  }
  const meshSpan = Math.max(1e-3, gx1 - gx0, gy1 - gy0, gz1 - gz0);
  const h = Math.max(t, meshSpan / 32), nTri = I.length / 3;
  const ox = Math.floor(gx0 / h), oy = Math.floor(gy0 / h), oz = Math.floor(gz0 / h);
  const nx = Math.floor(gx1 / h) - ox + 1, ny = Math.floor(gy1 / h) - oy + 1, nz = Math.floor(gz1 / h) - oz + 1;
  const useFlatGrid = nx > 0 && ny > 0 && nz > 0 && nx * ny * nz <= 131072;
  const flatGrid: (number[] | undefined)[] | null = useFlatGrid ? new Array<number[] | undefined>(nx * ny * nz) : null;
  const sparseGrid: Map<string, number[]> | null = useFlatGrid ? null : new Map<string, number[]>();
  const pushCell = (a: number, b: number, c: number, i: number) => {
    if (flatGrid) {
      const idx = ((a - ox) * ny + (b - oy)) * nz + (c - oz), list = flatGrid[idx];
      if (list) list.push(i); else flatGrid[idx] = [i];
    } else appendToMapArray(sparseGrid!, `${a},${b},${c}`, i);
  };
  for (let i = 0; i < nTri; i++) {
    const q0 = 3 * I[3 * i], q1 = 3 * I[3 * i + 1], q2 = 3 * I[3 * i + 2];
    const ax0 = Math.floor(Math.min(P[q0], P[q1], P[q2]) / h), ax1 = Math.floor(Math.max(P[q0], P[q1], P[q2]) / h);
    const by0 = Math.floor(Math.min(P[q0 + 1], P[q1 + 1], P[q2 + 1]) / h), by1 = Math.floor(Math.max(P[q0 + 1], P[q1 + 1], P[q2 + 1]) / h);
    const cz0 = Math.floor(Math.min(P[q0 + 2], P[q1 + 2], P[q2 + 2]) / h), cz1 = Math.floor(Math.max(P[q0 + 2], P[q1 + 2], P[q2 + 2]) / h);
    for (let a = ax0; a <= ax1; a++) for (let b = by0; b <= by1; b++) for (let c = cz0; c <= cz1; c++) pushCell(a, b, c, i);
  }
  // Track face-to-face shared-edge adjacency for (a) opened-face rim overhang (#4316) and
  // (b) right/obtuse convex sharp corners between kept faces whose inward offsets naturally approach 0 mm at the corner (#5287).
  const openedAdjacent = new Map<string, Set<string>>();
  const keptAdjacent = new Map<string, Set<string>>();
  const keptEdgeAdjacent = new Map<string, Set<string>>();
  {
    const faceOfLoop = indexFieldById(body.loops, 'face');
    const edgeFaces = new Map<string, string[]>();
    const edgeById = indexById(body.edges);
    const vertFaces = new Map<string, Set<string>>();
    for (const c of body.coedges) {
      const fid = faceOfLoop.get(c.loop);
      if (!fid) continue;
      appendToMapArray(edgeFaces, c.edge, fid);
      if (exactOfFace.has(fid) || patchOfFace.has(fid)) {
        const ed = edgeById.get(c.edge);
        if (ed) {
          for (const vid of ed.vertices) {
            addToMapSet(vertFaces, vid, fid);
          }
        }
      }
    }
    for (const list of edgeFaces.values()) {
      if (list.length < 2) continue;
      for (const a of list) {
        if (openedOf.has(a)) {
          for (const b of list) if (b !== a) addToMapSet(openedAdjacent, a, b);
        } else {
          for (const b of list) if (b !== a && !openedOf.has(b)) addToMapSet(keptEdgeAdjacent, a, b);
        }
      }
    }
    for (const vf of vertFaces.values()) if (vf.size >= 2) for (const a of vf) for (const b of vf) if (b !== a) addToMapSet(keptAdjacent, a, b);
  }
  // The offset points to check: the cells' interpolation points (with source normals); an exact face's tessellation points, mapped.
  const samples: { faceId: string; name: string; q: Point; p?: Point; n?: Point }[] = [];
  faces.forEach((F, fi) => {
    for (const row of fits[fi].cells) for (const cell of row) {
      for (let si = 0; si < cell.samples.length; si++) {
        samples.push({ faceId: F.face.id, name: F.name, q: cell.samples[si], n: cell.normals[si] });
      }
    }
  });
  for (const mf of mesh.faces) {
    const X = exactOfFace.get(mf.faceId), T = trimmedOfFace.get(mf.faceId);
    if (X) for (let j = 0; j < mf.vertexCount; j++) {
      const k = 3 * (mf.vertexOffset + j), p: Point = [P[k], P[k + 1], P[k + 2]];
      samples.push({ faceId: X.face.id, name: X.name, p, q: mapExact(X, t, p) });
    } else if (T) for (let j = 0; j < mf.vertexCount; j++) {
      const vIdx = mf.vertexOffset + j, u = uvOf[2 * vIdx], v = uvOf[2 * vIdx + 1], k = 3 * vIdx, p: Point = [P[k], P[k + 1], P[k + 2]];
      const n = normalOf(T, u, v);
      samples.push({ faceId: T.face.id, name: T.name, p, n, q: subScaled(T.at(u, v), n, t) });
    }
  }
  // (The tessellation's chord on a cylinder: a foot within it of a triangle lies on that face.)
  const chord = 2e-3 * Math.max(t, ...exacts.map(X => X.cylinder?.r ?? 0)), chord2 = chord * chord;
  const hitThresh = t * (1 - 1e-3), hitThresh2 = hitThresh * hitThresh, seenStamp = new Int32Array(nTri);
  const faceFootStamp = new Int32Array(mesh.faces.length);
  const faceFootX = new Float64Array(mesh.faces.length), faceFootY = new Float64Array(mesh.faces.length), faceFootZ = new Float64Array(mesh.faces.length);
  const faceFootD2 = new Float64Array(mesh.faces.length);
  const faceFootRad2 = 0.25 * t * t;
  const unitFromTo = (from: Point, to: Point): Point | null => { const dv = sub(from, to), l = len(dv); return l > 1e-12 ? div3(dv, l) : null; };
  let stamp = 0;
  {
    const visitTri = (i: number, Fid: string, Fname: string, srcP: Point | undefined, srcN: Point | undefined, q: Point): void => {
      if (seenStamp[i] === stamp) return;
      seenStamp[i] = stamp;
      const triD2 = pointTriangleDistance2(P, I, i, q[0], q[1], q[2]);
      if (!(triD2 < hitThresh2)) return;
      // The face's own surface there: the nearest point from the triangle's parameters.
      const fIdx = faceOfTri[i], mf = mesh.faces[fIdx], G = patchOfFace.get(mf.faceId), j0 = I[3 * i], X = exactOfFace.get(mf.faceId);
      if (X) {
        // An exact face: the foot of q on its surface, if that lies on this triangle (else another triangle's foot decides).
        if (X.face.id === Fid) return;
        const foot = exactFoot(X, q);
        if (pointTriangleDistance2(P, I, i, foot[0], foot[1], foot[2]) > chord2) return;
        if (keptAdjacent.get(Fid)?.has(X.face.id)) {
          const nF = srcN ?? (srcP ? unitFromTo(srcP, q) : null);
          const nX = exactNormal(X, foot);
          if (nF && dot(nF, nX) >= -1e-6) {
            if (dotSub(q, foot, nX) <= 1e-6 * t) return;
            if (
              keptEdgeAdjacent.get(Fid)?.has(X.face.id) &&
              X.cylinder &&
              X.cylinder.out > 0 &&
              X.cylinder.r > t * (1 + 1e-6) &&
              dot(nF, nX) > 1e-4 &&
              srcP &&
              dotSub(srcP, foot, nX) >= -1e-5 * t
            ) {
              return;
            }
          }
        }
        const d = dist(q, foot);
        if (d < t * (1 - 1e-6)) refuse(`[WALL_TOO_THIN] the wall of ${t} mm inside face ${Fname} comes ${+d.toPrecision(6)} mm from face ${X.name}: the body is thinner than twice the wall there`);
        return;
      }
      if (!G) {
        // An opened face is no wall: the wall may come near it (what is between runs out through the opening), not cross it.
        // (A face neither kept nor opened — another region's, in a slab — is not this check's: the slabs' union takes it.)
        const O = openedOf.get(mf.faceId);
        if (!O) return;
        const [u, v] = nearestOn(O, q, uvOf[2 * j0], uvOf[2 * j0 + 1]), oPt = O.at(u, v), r = sub(q, oPt), nO = normalOf(O, u, v);
        const past = dot(r, nO);
        if (past > 1e-6 * t) {
          // A side face adjacent to opened face O meeting it at an obtuse angle 90° + θ (e.g. drafted housing wall
          // or drafted corner fillet) has its untrimmed inward offset q = p − t·nF naturally overhang past O by up to
          // t·sin(θ) along the rim strip before the cavity is clipped by O's opening (#4316).
          if (openedAdjacent.get(O.face.id)?.has(Fid)) {
            const Fpatch = patchOfFace.get(Fid);
            const nF = srcP
              ? unitFromTo(srcP, q)
              : (Fpatch ? (() => { const [fu, fv] = nearestOn(Fpatch, q, (Fpatch.U[0] + Fpatch.U[1]) / 2, (Fpatch.V[0] + Fpatch.V[1]) / 2); return normalOf(Fpatch, fu, fv); })() : null);
            if (nF) {
              const sinTheta = -dot(nF, nO);
              if (sinTheta > 1e-6 && sinTheta < 0.95 && past <= t * sinTheta + 1e-5 * t) return;
            }
          }
          refuse(`[WALL_TOO_THIN] the wall of ${t} mm inside face ${Fname} runs out through the opened face ${O.name}, ${+len(r).toPrecision(6)} mm past it: the body is thinner than the wall there`);
        }
        return;
      }
      if (G.face.id === Fid && srcN) {
        // Same sheet: skip local chord triangles already cleared by foldCheck, while still checking
        // self-facing folds (where the triangle normal turns away from the sample normal).
        const ia = 3 * I[3 * i], ib = 3 * I[3 * i + 1], ic = 3 * I[3 * i + 2];
        const abx = P[ib] - P[ia], aby = P[ib + 1] - P[ia + 1], abz = P[ib + 2] - P[ia + 2];
        const acx = P[ic] - P[ia], acy = P[ic + 1] - P[ia + 1], acz = P[ic + 2] - P[ia + 2];
        const nxT = aby * acz - abz * acy, nyT = abz * acx - abx * acz, nzT = abx * acy - aby * acx;
        const nlT = Math.hypot(nxT, nyT, nzT);
        if (nlT > 1e-30 && (nxT * srcN[0] + nyT * srcN[1] + nzT * srcN[2]) > 0.2 * nlT) return;
      }
      if (faceFootStamp[fIdx] === stamp && triD2 >= faceFootD2[fIdx] * 0.998) {
        const j0o = 3 * j0;
        const fx = P[j0o] - faceFootX[fIdx], fy = P[j0o + 1] - faceFootY[fIdx], fz = P[j0o + 2] - faceFootZ[fIdx];
        if (fx * fx + fy * fy + fz * fz <= faceFootRad2) return;
      }
      const [gu, gv] = nearestOn(G, q, uvOf[2 * j0], uvOf[2 * j0 + 1]);
      const footG = G.at(gu, gv), d = dist(footG, q);
      if (G.face.id !== Fid && keptAdjacent.get(Fid)?.has(G.face.id)) {
        const nF = srcN ?? (srcP ? unitFromTo(srcP, q) : null);
        const nG = normalOf(G, gu, gv);
        if (nF && dot(nF, nG) >= -1e-6 && dotSub(q, footG, nG) <= 1e-6 * t) return;
      }
      if (d < t * (1 - 1e-6)) refuse(`[WALL_TOO_THIN] the wall of ${t} mm inside face ${Fname} comes ${+d.toPrecision(6)} mm from face ${G.name}: the body is thinner than twice the wall there`);
      faceFootStamp[fIdx] = stamp;
      faceFootX[fIdx] = footG[0]; faceFootY[fIdx] = footG[1]; faceFootZ[fIdx] = footG[2];
      faceFootD2[fIdx] = d * d;
    };
    for (const { faceId: Fid, name: Fname, p: srcP, n: srcN, q } of samples) {
      stamp++;
      const cx = Math.floor(q[0] / h), cy = Math.floor(q[1] / h), cz = Math.floor(q[2] / h);
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) {
        const ga = cx + a - ox, gb = cy + b - oy, gc = cz + c - oz;
        const list = flatGrid
          ? (ga >= 0 && ga < nx && gb >= 0 && gb < ny && gc >= 0 && gc < nz ? flatGrid[(ga * ny + gb) * nz + gc] : undefined)
          : sparseGrid!.get(`${cx + a},${cy + b},${cz + c}`);
        if (list) for (let li = 0; li < list.length; li++) visitTri(list[li], Fid, Fname, srcP, srcN, q);
      }
    }
  }
}
/** The face's nearest point to q, by Newton from (u, v) (kept in the domain). */
function nearestOn(F: Patch, q: Point, u0: number, v0: number): [number, number] {
  let u = Math.min(F.U[1], Math.max(F.U[0], u0)), v = Math.min(F.V[1], Math.max(F.V[0], v0));
  const stopTol = 1e-11 * (F.U[1] - F.U[0] + F.V[1] - F.V[0]);
  for (let it = 0; it < 24; it++) {
    const d = F.d2; d.at(u, v, 1);
    const rx = d.P[0] - q[0], ry = d.P[1] - q[1], rz = d.P[2] - q[2];
    const sux = d.Su[0], suy = d.Su[1], suz = d.Su[2], svx = d.Sv[0], svy = d.Sv[1], svz = d.Sv[2];
    const a = sux * sux + suy * suy + suz * suz, b = sux * svx + suy * svy + suz * svz, c = svx * svx + svy * svy + svz * svz;
    const g1 = rx * sux + ry * suy + rz * suz, g2 = rx * svx + ry * svy + rz * svz, det = a * c - b * b;
    if (!(Math.abs(det) > 1e-300)) break;
    const du = (c * g1 - b * g2) / det, dv = (a * g2 - b * g1) / det;
    u = Math.min(F.U[1], Math.max(F.U[0], u - du)); v = Math.min(F.V[1], Math.max(F.V[0], v - dv));
    if (Math.abs(du) + Math.abs(dv) < stopTol) break;
  }
  return [u, v];
}

// ---- Fitting ----

/** A fitted cell: its surface, the points it interpolates (offset points) with source normals, and its boundary as a curve. */
interface Cell { readonly surface: Surface; readonly samples: readonly Point[]; readonly normals: readonly Point[]; readonly deviation: number; iso(axis: 'u' | 'v', end: 0 | 1): Curve }
interface FaceFit { readonly cu: number[]; readonly cv: number[]; readonly cells: Cell[][]; readonly deviation: number }

/** A cubic knot vector on [a, b]: the face's knots inside it, each once more (C⁰ at most), each span cut in r. */
function cellKnots(k: Knots, a: number, b: number, r: number): number[] {
  const breaks: { at: number; mult: number }[] = [];
  // (A knot within rounding of an end is that end: a span of 1e-16 would make the fit singular.)
  const eps = 1e-9 * (b - a);
  k.at.forEach((x, i) => { if (x > a + eps && x < b - eps) breaks.push({ at: x, mult: Math.min(3, k.mult[i] + 1) }); });
  const pts = [a, ...breaks.map(x => x.at), b], out = [a, a, a, a];
  for (let i = 0; i + 1 < pts.length; i++) {
    for (let j = 1; j < r; j++) out.push(pts[i] + (pts[i + 1] - pts[i]) * j / r);
    if (i + 1 < pts.length - 1) for (let m = 0; m < breaks[i].mult; m++) out.push(pts[i + 1]);
  }
  out.push(b, b, b, b);
  return out;
}
const poles = (K: readonly number[]) => K.length - 4;
const greville = (K: readonly number[]) => grevilleAbscissae(K, 3);
/** Interpolation at the Greville points of K: rows of points (each row its own columns) → control rows. */
function interpolate(K: number[], rows: readonly (readonly Point[])[]): Point[][] {
  const g = greville(K), count = g.length, A = g.map(u => {
    const row = new Array<number>(count).fill(0), { start, values } = basis(K, 3, count, u);
    for (let k = 0; k <= 3; k++) if (start + k >= 0 && start + k < count) row[start + k] = values[k];
    return row;
  });
  const m = rows[0].length, solved = solveDenseLinearMulti(A, rows.map(r => r.flatMap(clone3)), 1e-300);
  if (!solved) refuse('an offset fit is singular (a degenerate face)');
  return solved!.map(r => Array.from({ length: m }, (_, j) => [r[3 * j], r[3 * j + 1], r[3 * j + 2]] as Point));
}
/** The cell [a, b] × [c, d] of the face's offset, interpolated at the Greville points of (KU, KV); its deviation on a grid between them. */
function fitCell(F: Patch, t: number, KU: number[], KV: number[], id: string, earlyExitTarget?: number): Cell {
  const gu = greville(KU), gv = greville(KV);
  const normals: Point[] = [];
  const pts = gu.map(u => gv.map(v => {
    const n: Point = [0, 0, 0], pt: Point = [0, 0, 0];
    evalPointAndNormal(F, u, v, pt, n);
    normals.push(n);
    return [pt[0] - t * n[0], pt[1] - t * n[1], pt[2] - t * n[2]] as Point;
  }));
  const a = interpolate(KU, pts), b = interpolate(KV, gv.map((_, j) => a.map(r => r[j]))), cp = a.map((_, i) => b.map(r => r[i]));
  const surface: Surface = makeSurface(id, 3, 3, KU, KV, cp, cp.map(r => r.map(() => 1)));
  // Measured between the interpolation points (where the error is largest) and at the spans' quarters.
  // Precompute cubic B-spline bases along u and v once and evaluate the non-rational tensor product inline.
  const mu = between(gu), mv = between(gv);
  const prepBasis = (K: number[], n: number, xs: number[]) => {
    const starts = new Int32Array(xs.length), vals = new Float64Array(xs.length * 4);
    for (let i = 0; i < xs.length; i++) {
      const b = basis(K, 3, n, xs[i]);
      starts[i] = b.start; vals.set(b.values, i * 4);
    }
    return [starts, vals] as const;
  };
  const [startU, buVals] = prepBasis(KU, cp.length, mu);
  const [startV, bvVals] = prepBasis(KV, cp[0].length, mv);
  const exitD2 = earlyExitTarget !== undefined ? earlyExitTarget * earlyExitTarget : Infinity;
  let maxD2 = 0;
  const offPt: Point = [0, 0, 0];
  const checkPt = (i: number, j: number): boolean => {
    const su = startU[i], bo = i * 4, sv = startV[j], vo = j * 4;
    let cx = 0, cy = 0, cz = 0;
    for (let a = 0; a < 4; a++) {
      const row = cp[su + a], bua = buVals[bo + a];
      for (let b = 0; b < 4; b++) {
        const w = bua * bvVals[vo + b], p = row[sv + b];
        cx += w * p[0]; cy += w * p[1]; cz += w * p[2];
      }
    }
    offsetPointInto(F, t, mu[i], mv[j], offPt);
    const dx = offPt[0] - cx, dy = offPt[1] - cy, dz = offPt[2] - cz;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > maxD2) {
      maxD2 = d2;
      if (maxD2 > exitD2) return false;
    }
    return true;
  };
  // Pass 1 (when early-exit is active): check span midpoints (1/9th of grid) first to reject coarse r quickly.
  if (earlyExitTarget !== undefined) {
    mid: for (let i = 1; i < mu.length; i += 3) {
      for (let j = 1; j < mv.length; j += 3) if (!checkPt(i, j)) break mid;
    }
  }
  if (maxD2 <= exitD2) {
    outer: for (let i = 0; i < mu.length; i++) {
      const iMid = earlyExitTarget !== undefined && (i % 3) === 1;
      for (let j = 0; j < mv.length; j++) {
        if (iMid && (j % 3) === 1) continue;
        if (!checkPt(i, j)) break outer;
      }
    }
  }
  const deviation = Math.sqrt(maxD2);
  return { surface, samples: pts.flat(), normals, deviation, iso: (axis, end) => isoCurve(surface, axis, end, `${id}_${axis}${end}`) };
}
/** Parameters between consecutive ones, and a quarter in from each. */
function between(g: readonly number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < g.length; i++) out.push(g[i] + (g[i + 1] - g[i]) * 0.25, (g[i] + g[i + 1]) / 2, g[i] + (g[i + 1] - g[i]) * 0.75);
  return out;
}
/** A cubic surface's boundary at u = u0 (axis 'u', end 0) or u1, or at v = v0 / v1, as a curve along the other parameter. */
function isoCurve(S: Surface, axis: 'u' | 'v', end: 0 | 1, id: string): Curve {
  if (axis === 'u') {
    const i = end ? S.controlPoints.length - 1 : 0;
    return makeCurve(id, S.degreeV, [...S.knotsV], S.controlPoints[i].map(clone3), [...S.weights[i]]);
  }
  const j = end ? S.controlPoints[0].length - 1 : 0;
  return makeCurve(id, S.degreeU, [...S.knotsU], S.controlPoints.map(r => clone3(r[j])), S.weights.map(r => r[j]));
}

/**
 * A face's offset on a grid of cells, each within the target: the grid starts at the knot spans grouped so a cell
 * fits the pole cap; a cell refines its spans (2 to as many as the cap allows) until within the target; where the cap
 * is reached first, the grid is cut through that cell's middle (both ways) and the face fitted again.
 */
function fitFace(F: Patch, t: number, target: number, start?: { readonly cu: readonly number[]; readonly cv: readonly number[] }): FaceFit {
  const maxP = fitPoleCap(F);
  const groups = (k: Knots, lo: number, hi: number) => {
    // Spans together while (the spans · 3 + 2) poles fit the cap at 2 a span.
    const cuts = [lo]; let n = 0;
    for (let i = 1; i < k.at.length; i++) { n++; if (k.at[i] < hi && (n + 1) * 3 + 2 > maxP) { cuts.push(k.at[i]); n = 0; } }
    cuts.push(hi); return [...new Set(cuts)];
  };
  // (From a grid given — another offset's of the same face, so the two share their cuts — or the face's spans grouped.)
  let cu = start ? [...start.cu] : groups(F.ku, F.U[0], F.U[1]), cv = start ? [...start.cv] : groups(F.kv, F.V[0], F.V[1]);
  for (let round = 0; round < 12; round++) {
    const cells: Cell[][] = [], worse: [number, number][] = [];
    let deviation = 0;
    for (let i = 0; i + 1 < cu.length; i++) {
      const col: Cell[] = [];
      for (let j = 0; j + 1 < cv.length; j++) {
        const cid = ident(`${F.face.id}_c${i}_${j}`);
        let best: Cell | null = null;
        // Clamp per-axis subdivision independently against maxP so anisotropic faces (e.g. rolling-ball
        // fillets with 1 span across the circular arc in u and many spans along the sweep in v) refine u cleanly
        // without aborting early on v's pole cap and triggering needless 2D cell splitting (#6231, #6232).
        const maxRFor = (k: Knots, lo: number, hi: number): number => {
          let mr = 0;
          for (let rr = 1; rr <= maxP; rr++) {
            if (poles(cellKnots(k, lo, hi, rr)) <= maxP) mr = rr; else break;
          }
          return mr;
        };
        const maxRu = maxRFor(F.ku, cu[i], cu[i + 1]), maxRv = maxRFor(F.kv, cv[j], cv[j + 1]);
        const rCap = Math.max(maxRu, maxRv);
        // When one axis is already densely knotted (maxR <= 2) while the other is coarse (e.g. rolling-ball fillet),
        // try keeping the dense axis at r = 1 first to avoid doubling pole counts and downstream cell sample cost.
        const denseV = maxRv <= 2 && maxRu > 2, denseU = maxRu <= 2 && maxRv > 2;
        for (let r = 2; r <= rCap; ) {
          const ru = denseU && r < rCap ? 1 : Math.min(r, maxRu);
          const rv = denseV && r < rCap ? 1 : Math.min(r, maxRv);
          if (ru < 1 || rv < 1) break;
          const KU = cellKnots(F.ku, cu[i], cu[i + 1], ru), KV = cellKnots(F.kv, cv[j], cv[j + 1], rv);
          best = fitCell(F, t, KU, KV, cid, target);
          if (best.deviation <= target) break;
          const nextR = r < 4 ? r + 1 : r < 8 ? Math.min(rCap, r + 2) : Math.min(rCap, r * 2);
          if (nextR <= r) break;
          r = nextR;
        }
        if (best && best.deviation > target && (denseU || denseV) && maxRu >= 1 && maxRv >= 1) {
          best = fitCell(F, t, cellKnots(F.ku, cu[i], cu[i + 1], maxRu), cellKnots(F.kv, cv[j], cv[j + 1], maxRv), cid, target);
        }
        if (!best) best = fitCell(F, t, cellKnots(F.ku, cu[i], cu[i + 1], 1), cellKnots(F.kv, cv[j], cv[j + 1], 1), cid);
        if (best.deviation > target) worse.push([i, j]);
        deviation = Math.max(deviation, best.deviation); col.push(best);
      }
      cells.push(col);
    }
    if (!worse.length) return { cu, cv, cells, deviation };
    // Cut the grid through the middle of every cell that did not fit.
    const nu = new Set(cu), nv = new Set(cv);
    for (const [i, j] of worse) { nu.add((cu[i] + cu[i + 1]) / 2); nv.add((cv[j] + cv[j + 1]) / 2); }
    cu = [...nu].sort((x, y) => x - y); cv = [...nv].sort((x, y) => x - y);
    if (cu.length > 65 || cv.length > 65) break;
  }
  return refuse(`[APPROX_TOLERANCE_NOT_MET] face ${F.name}: its offset does not fit within ${target.toPrecision(3)} mm (1e-6 of the body's size) on a grid of up to 64 × 64 cells`);
}

/**
 * An edge piece's offset, fitted cubic through its ends' vertices: the piece runs along side `side` of its face from
 * side parameter sa to sb, so its offset is the face's offset along that side — fitted in w ∈ [0, 1] (s = sa + (sb − sa) w)
 * on the side's knots, each once more, refined until within the target. Its deviation.
 */
function fitTrimmedFace(F: Patch, t: number, target: number, id: string): Cell {
  const [u0, u1, v0, v1] = F.uvBox ?? [F.U[0], F.U[1], F.V[0], F.V[1]];
  const maxP = 48;
  let best: Cell | null = null;
  for (let r = 2; r <= 32; r *= 2) {
    let ru = r, rv = r;
    while (ru > 1 && poles(cellKnots(F.ku, u0, u1, ru)) > maxP) ru--;
    while (rv > 1 && poles(cellKnots(F.kv, v0, v1, rv)) > maxP) rv--;
    const KU = cellKnots(F.ku, u0, u1, ru), KV = cellKnots(F.kv, v0, v1, rv);
    if (poles(KU) > maxP || poles(KV) > maxP) break;
    best = fitCell(F, t, KU, KV, id, target);
    if (best.deviation <= target) break;
    if (ru < r && rv < r) break;
  }
  if (!best || best.deviation > target) refuse(`[APPROX_TOLERANCE_NOT_MET] face ${F.name}: trimmed offset exceeds ${target.toPrecision(3)} mm`);
  const s = best!.surface;
  return { ...best!, surface: makeSurface(s.id, s.degreeU, s.degreeV, normKnots01(s.knotsU), normKnots01(s.knotsV), s.controlPoints, s.weights) };
}

function fitCurveSamples(at: (w: number) => Point, knotsAt: (r: number) => number[], q0: Point, q1: Point, target: number, maxP: number, id: string): { curve: Curve; deviation: number } {
  for (let r = 2; ; r++) {
    const K = knotsAt(r), g = greville(K);
    const cp = interpolate(K, g.map((w, i) => [i === 0 ? q0 : i === g.length - 1 ? q1 : at(w)])).map(r2 => r2[0]);
    const curve = makeCurve(id, 3, K, cp), curveAt = curveEvaluator(curve);
    let deviation = 0;
    for (const w of between(g)) deviation = Math.max(deviation, dist(at(w), curveAt(w)));
    if (deviation <= target || poles(K) >= maxP) return { curve, deviation };
  }
}

const UNIT_CUBIC_KNOTS: Knots = { at: [0, 1], mult: [4, 4] };
function fitTrimEdge(F: Patch, curve: Curve, t0: number, t1: number, t: number, q0: Point, q1: Point, target: number, size: number, id: string): { curve: Curve; deviation: number } {
  const ev = curveEvaluator(curve);
  return fitCurveSamples(w => { const [u, v] = nearestPatchUV(F, ev(t0 + (t1 - t0) * w), size); return offsetPoint(F, t, u, v); }, r => cellKnots(UNIT_CUBIC_KNOTS, 0, 1, r), q0, q1, target, MAX_POLES, id);
}

/**
 * An edge piece's offset, fitted cubic through its ends' vertices: the piece runs along side `side` of its face from
 * side parameter sa to sb, so its offset is the face's offset along that side — fitted in w ∈ [0, 1] (s = sa + (sb − sa) w)
 * on the side's knots, each once more, refined until within the target. Its deviation.
 */
function fitEdge(F: Patch, side: 0 | 1 | 2 | 3, sa: number, sb: number, t: number, q0: Point, q1: Point, target: number, id: string): { curve: Curve; deviation: number } {
  const k = side === 0 || side === 2 ? F.ku : F.kv, lo = Math.min(sa, sb), hi = Math.max(sa, sb), toW = (x: number) => (x - sa) / (sb - sa);
  return fitCurveSamples(w => { const [u, v] = sideUV(F, side, sa + (sb - sa) * w); return offsetPoint(F, t, u, v); }, r => cellKnots(k, lo, hi, r).map(toW).sort((x, y) => x - y), q0, q1, target, 60, id);
}
