// Shared geometry, surface intersection, canonical edge graph, and B-spline fitting utilities
// for freeform surface completion (Surface Patch, Ruled Surface, Trim/Extend, Boundary Fill).
// Layer 2 (brep): imports only from core, numeric-policy, nurbs, intersect, and brep siblings.
import { Bvh3, SpatialHash3 } from '../core/bvh.js';
import {
  averagedKnots, curveDomain, curveEvaluator, evalBsplineBasisRow, evaluateCurve, evaluateSurface,
  surfaceD1Into, surfaceDomain, validateCurve, validateSurface,
} from '../core/math.js';
import { add, cross, dot, len, scale, solveDenseLinearMulti, solveFlatLinear, sub, unit, dist, addScaled, subScaled, dotSub, clamp, dir3, neg } from '../core/vec3.js';
import { booleanTolerancesFromBase, geometryScaleMM, linearToleranceMM } from '../numeric-policy.js';
import { curvePiece, curveReversed } from '../nurbs/curves/curve-segment.js';
import { closestPointOnSurface } from '../nurbs/surfaces/surface-closest.js';
import { traceSurfaceScalarZero } from '../nurbs/surfaces/surface-isocline.js';
import { intersectPatches, type Patch } from '../intersect/surface-intersection.js';
import type { Curve, Point, Surface } from '../types.js';
import {
  arcAt, canonicalFrame, normalOut, nurbsParam, paramAt, surfaceOf,
  to2, to3, to3Extended, TWO_PI, wrap,
  type Curve3, type Cylinder, type GFace, type Nurbs, type P3, type Plane, type Surf,
} from './analytic-surface.js';
import { analyticCylinder, analyticPlane } from './analytic-descriptor.js';
import {
  BrepError, buildBrep, checkBrep, lineCurve, nurbsOf as surfaceOfFace,
  type AnalyticSurfaceDescriptor, type Brep, type BrepBuildInput,
  type BrepFace, type BrepFaceInput,
} from './brep-core.js';

export type BrepBodyInput = BrepBuildInput['bodies'][number];
export type BrepEdgeInput = BrepBuildInput['edges'][number];
export type BrepVertexInput = BrepBuildInput['vertices'][number];
export { curveEvaluator };

function reverseCopy<T>(arr: readonly T[]): T[] {
  const out = new Array<T>(arr.length);
  for (let i = 0; i < arr.length; i++) out[i] = arr[arr.length - 1 - i];
  return out;
}
import { circleOf } from './brep-tessellate.js';
import { curveFaceRegions, intersectSegments, locateInRegion, paramOf as paramOfCurve, regionArea, regionInteriorPoint, segAt as segAtAny, segDistance, segReverse, type CurveRegion2, type CurveSegment2, type XY, regionRings } from './curved-arrangement.js';
import { indexById } from '../core/kernel-ssot-utils.js';

export type { P3, XY, GFace, Surf, Plane, Cylinder, Nurbs, Curve3 };

const _d1 = new Float64Array(9);
const QUARTER_SAMPLES: readonly number[] = [0, 0.25, 0.5, 0.75, 1];
const FALLBACK_DIR_X: P3 = [1, 0, 0];
/** Preserves exact original NURBS Curve identity across CurveSegment2 <-> Curve3 round-trips. */
const curveSrcMap = new WeakMap<(t: number) => readonly [number, number, number], Curve>();

function ternaryMin(f: (x: number) => number, lo: number, hi: number, iters = 16): number {
  for (let it = 0; it < iters; it++) {
    const m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3;
    if (f(m1) < f(m2)) hi = m2; else lo = m1;
  }
  return 0.5 * (lo + hi);
}

/** Find closest parameter `t` and 3D distance from `pt` to `curve`. */
export function closestPointOnCurve(curve: Curve, pt: P3, samples = 16): { t: number; point: P3; dist: number } {
  const [t0, t1] = curveDomain(curve), at = curveEvaluator(curve);
  const dAt = (t: number) => dist(at(t), pt);
  let bestT = t0, bestD = Infinity;
  for (let i = 0; i <= samples; i++) {
    const t = t0 + ((t1 - t0) * i) / samples, d = dAt(t);
    if (d < bestD) { bestD = d; bestT = t; }
  }
  const dt = (t1 - t0) / samples;
  const t = ternaryMin(dAt, Math.max(t0, bestT - dt), Math.min(t1, bestT + dt), 16);
  const point = at(t);
  return { t, point, dist: dist(point, pt) };
}

/** Partition sheet faces into edge-connected open shells for strict B-rep validity. */
export function partitionSheetShells(faces: readonly BrepFaceInput[], id: string): BrepBodyInput['shells'][number][] {
  const edgeToFaces = new Map<string, number[]>();
  faces.forEach((f, idx) => {
    for (const lp of f.loops) for (const u of lp.uses) {
      const arr = edgeToFaces.get(u.edge);
      if (arr) arr.push(idx); else edgeToFaces.set(u.edge, [idx]);
    }
  });
  const visited = new Uint8Array(faces.length);
  const shells: BrepBodyInput['shells'][number][] = [];
  for (let start = 0; start < faces.length; start++) {
    if (visited[start]) continue;
    const comp: BrepFaceInput[] = [], q = [start];
    visited[start] = 1;
    while (q.length) {
      const cur = q.shift()!;
      comp.push(faces[cur]);
      for (const lp of faces[cur].loops) for (const u of lp.uses) {
        for (const nb of edgeToFaces.get(u.edge) ?? []) {
          if (!visited[nb]) { visited[nb] = 1; q.push(nb); }
        }
      }
    }
    shells.push({ id: shells.length === 0 ? `${id}_shell` : `${id}_shell_${shells.length}`, closed: false, faces: comp });
  }
  return shells;
}

function buildFaceInput(
  id: string,
  name: string,
  surface: Surface,
  sense: 'forward' | 'reversed',
  analytic: AnalyticSurfaceDescriptor | undefined,
  loops: BrepFaceInput['loops'],
): BrepFaceInput {
  return analytic ? { id, name, surface, sense, analytic, loops } : { id, name, surface, sense, loops };
}

// ---- B-spline math & dense SPD / general linear solver -----------------------------------------

/** Clamped uniform knot vector over [t0, t1] with `count` control points and `degree`. */
export function clampedUniformKnots(count: number, degree: number, t0 = 0, t1 = 1): number[] {
  const m = count + degree + 1;
  const knots = new Array<number>(m);
  const interior = count - degree;
  for (let i = 0; i <= degree; i++) knots[i] = t0;
  for (let i = 1; i < interior; i++) knots[degree + i] = t0 + ((t1 - t0) * i) / interior;
  for (let i = count; i < m; i++) knots[i] = t1;
  return knots;
}

/** Chord-length normalized parameters in [0, 1] for an ordered point sequence. */
export function normalizedChordParams(points: readonly Point[]): number[] {
  const n = points.length;
  if (n <= 1) return [0];
  const cum = new Array<number>(n);
  cum[0] = 0;
  for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + dist(points[i], points[i - 1]);
  const total = cum[n - 1];
  if (total <= 1e-12) return points.map((_, i) => i / (n - 1));
  return cum.map(c => c / total);
}

/** Find B-spline knot span index for parameter `u` in [knots[degree], knots[count]]. */
export function findKnotSpan(count: number, degree: number, u: number, knots: readonly number[]): number {
  const uMax = knots[count];
  if (u >= uMax) return count - 1;
  if (u <= knots[degree]) return degree;
  let lo = degree;
  let hi = count;
  let mid = (lo + hi) >> 1;
  while (u < knots[mid] || u >= knots[mid + 1]) {
    if (u < knots[mid]) hi = mid;
    else lo = mid;
    mid = (lo + hi) >> 1;
  }
  return mid;
}

/** Non-zero B-spline basis values and optional 1st/2nd derivatives at `u` (ders[order][0..degree]). */
export function bsplineBasisDers(
  knots: readonly number[],
  degree: number,
  count: number,
  u: number,
  maxOrder = 0,
): { span: number; ders: number[][] } {
  const span = findKnotSpan(count, degree, u, knots);
  const ndu: number[][] = Array.from({ length: degree + 1 }, () => new Array<number>(degree + 1).fill(0));
  const left = new Array<number>(degree + 1).fill(0);
  const right = new Array<number>(degree + 1).fill(0);
  ndu[0][0] = 1;
  for (let j = 1; j <= degree; j++) {
    left[j] = u - knots[span + 1 - j];
    right[j] = knots[span + j] - u;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      ndu[j][r] = right[r + 1] + left[j - r];
      const temp = ndu[j][r] !== 0 ? ndu[r][j - 1] / ndu[j][r] : 0;
      ndu[r][j] = saved + right[r + 1] * temp;
      saved = left[j - r] * temp;
    }
    ndu[j][j] = saved;
  }
  const n = Math.min(maxOrder, degree);
  const ders: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(degree + 1).fill(0));
  for (let j = 0; j <= degree; j++) ders[0][j] = ndu[j][degree];
  if (n > 0) {
    const a: number[][] = [new Array<number>(degree + 1).fill(0), new Array<number>(degree + 1).fill(0)];
    for (let r = 0; r <= degree; r++) {
      let s1 = 0;
      let s2 = 1;
      a[0][0] = 1;
      for (let k = 1; k <= n; k++) {
        let d = 0;
        const rk = r - k;
        const pk = degree - k;
        if (r >= k) {
          a[s2][0] = a[s1][0] / ndu[pk + 1][rk];
          d = a[s2][0] * ndu[rk][pk];
        }
        const j1 = rk >= -1 ? 1 : -rk;
        const j2 = r - 1 <= pk ? k - 1 : degree - r;
        for (let j = j1; j <= j2; j++) {
          a[s2][j] = (a[s1][j] - a[s1][j - 1]) / ndu[pk + 1][rk + j];
          d += a[s2][j] * ndu[rk + j][pk];
        }
        if (r <= pk) {
          a[s2][k] = -a[s1][k - 1] / ndu[pk + 1][r];
          d += a[s2][k] * ndu[r][pk];
        }
        ders[k][r] = d;
        const tmp = s1;
        s1 = s2;
        s2 = tmp;
      }
    }
    let factor = degree;
    for (let k = 1; k <= n; k++) {
      for (let j = 0; j <= degree; j++) ders[k][j] *= factor;
      factor *= degree - k;
    }
  }
  return { span, ders };
}

/** Solve linear system `A * x = b` via partial-pivoted Gaussian elimination. */
export function solveSpdSystem(A: Float64Array, b: Float64Array, n: number): Float64Array {
  return solveFlatLinear(A, b, n, 1e-16);
}

/** Evaluate exact surface point, partials (D1), FD D2, and unit oriented normal inside domain. */
export function surfaceFrameAt(
  surface: Surface,
  u: number,
  v: number,
  sense: 'forward' | 'reversed' = 'forward',
): { point: Point; su: Point; sv: Point; suu: Point; suv: Point; svv: Point; normal: Point } {
  const dom = surfaceDomain(surface);
  const uc = Math.min(dom.u[1], Math.max(dom.u[0], u));
  const vc = Math.min(dom.v[1], Math.max(dom.v[0], v));
  const duSpan = Math.max(1e-6, dom.u[1] - dom.u[0]);
  const dvSpan = Math.max(1e-6, dom.v[1] - dom.v[0]);
  const d1 = surfaceD1Into(surface);
  const evalD1 = (uu: number, vv: number): { point: Point; su: Point; sv: Point } => {
    if (d1(uu, vv, _d1)) return { point: [_d1[0], _d1[1], _d1[2]], su: [_d1[3], _d1[4], _d1[5]], sv: [_d1[6], _d1[7], _d1[8]] };
    const epsU = 1e-5 * duSpan, epsV = 1e-5 * dvSpan;
    const p = evaluateSurface(surface, uu, vv);
    const u2 = uu + epsU <= dom.u[1] ? uu + epsU : uu - epsU;
    const v2 = vv + epsV <= dom.v[1] ? vv + epsV : vv - epsV;
    return {
      point: p,
      su: scale(sub(evaluateSurface(surface, u2, vv), p), 1 / (u2 - uu)),
      sv: scale(sub(evaluateSurface(surface, uu, v2), p), 1 / (v2 - vv)),
    };
  };
  const { point, su, sv } = evalD1(uc, vc);
  const hu = 2e-4 * duSpan, hv = 2e-4 * dvSpan;
  const uLo = Math.max(dom.u[0], uc - hu), uHi = Math.min(dom.u[1], uc + hu);
  const vLo = Math.max(dom.v[0], vc - hv), vHi = Math.min(dom.v[1], vc + hv);
  const dU0 = evalD1(uLo, vc), dU1 = evalD1(uHi, vc), dV0 = evalD1(uc, vLo), dV1 = evalD1(uc, vHi);
  const suu = scale(sub(dU1.su, dU0.su), 1 / Math.max(1e-12, uHi - uLo));
  const svv = scale(sub(dV1.sv, dV0.sv), 1 / Math.max(1e-12, vHi - vLo));
  const suv = scale(sub(dV1.su, dV0.su), 1 / Math.max(1e-12, vHi - vLo));
  let cr = cross(su, sv);
  if (len(cr) <= 1e-14) {
    const uIn = uc + (uc < (dom.u[0] + dom.u[1]) * 0.5 ? 1e-3 * duSpan : -1e-3 * duSpan);
    const vIn = vc + (vc < (dom.v[0] + dom.v[1]) * 0.5 ? 1e-3 * dvSpan : -1e-3 * dvSpan);
    const dIn = evalD1(uIn, vIn);
    cr = cross(dIn.su, dIn.sv);
  }
  const n = len(cr) > 1e-14 ? unit(cr) : ([0, 0, 1] as Point);
  return { point, su, sv, suu, suv, svv, normal: sense === 'reversed' ? neg(n) : n };
}

/** Unit tangent along a NURBS curve at parameter `t`. */
export function curveTangentAt(curve: Curve, t: number): Point {
  const [t0, t1] = curveDomain(curve);
  const span = Math.max(1e-9, t1 - t0);
  const h = 1e-5 * span;
  const a = Math.max(t0, t - h);
  const b = Math.min(t1, t + h);
  const d = sub(evaluateCurve(curve, b), evaluateCurve(curve, a));
  return len(d) > 1e-14 ? unit(d) : ([1, 0, 0] as Point);
}

/** Approximate arc length of a NURBS curve. */
export function curveLength(curve: Curve, samples = 32): number {
  const [t0, t1] = curveDomain(curve);
  const at = curveEvaluator(curve);
  let total = 0;
  let prev = at(t0);
  for (let i = 1; i <= samples; i++) {
    const cur = at(t0 + ((t1 - t0) * i) / samples);
    total += dist(cur, prev);
    prev = cur;
  }
  return total;
}

function solvePinnedBasisLS(
  count: number,
  degree: number,
  knots: readonly number[],
  weights: readonly number[] | null,
  params: readonly number[],
  targets: readonly Point[],
  p0: Point,
  pEnd: Point,
  reg: number,
): Point[] {
  const m = count - 2;
  const AtA = new Float64Array(m * m);
  const rhsX = new Float64Array(m), rhsY = new Float64Array(m), rhsZ = new Float64Array(m);
  for (let s = 0; s < params.length; s++) {
    const { span, ders } = bsplineBasisDers(knots, degree, count, params[s], 0);
    const R = new Float64Array(count);
    let wSum = 0;
    for (let r = 0; r <= degree; r++) {
      const idx = span - degree + r;
      const val = weights ? ders[0][r] * weights[idx] : ders[0][r];
      R[idx] = val;
      wSum += val;
    }
    if (weights && wSum > 1e-14) {
      const invW = 1 / wSum;
      for (let r = 0; r <= degree; r++) R[span - degree + r] *= invW;
    }
    const tgt = targets[s];
    const rx = tgt[0] - R[0] * p0[0] - R[count - 1] * pEnd[0];
    const ry = tgt[1] - R[0] * p0[1] - R[count - 1] * pEnd[1];
    const rz = tgt[2] - R[0] * p0[2] - R[count - 1] * pEnd[2];
    for (let i = 0; i < m; i++) {
      const wi = R[i + 1];
      if (wi === 0) continue;
      rhsX[i] += wi * rx; rhsY[i] += wi * ry; rhsZ[i] += wi * rz;
      for (let j = 0; j < m; j++) AtA[i * m + j] += wi * R[j + 1];
    }
  }
  for (let i = 0; i < m; i++) AtA[i * m + i] += reg;
  const ix = solveSpdSystem(AtA, rhsX, m), iy = solveSpdSystem(AtA, rhsY, m), iz = solveSpdSystem(AtA, rhsZ, m);
  const cps: Point[] = [p0];
  for (let i = 0; i < m; i++) cps.push([ix[i], iy[i], iz[i]]);
  cps.push(pEnd);
  return cps;
}

/** Fit an open clamped cubic (or linear for degree 1 / 2 pts) NURBS curve matching endpoints. */
export function fitClampedCurve(
  points: readonly Point[],
  id: string,
  targetPoleCount?: number,
  params?: readonly number[],
): Curve {
  if (points.length <= 2) return lineCurve(id, points[0], points[points.length - 1]);
  const us = params ? [...params] : normalizedChordParams(points);
  const maxPoles = clamp(targetPoleCount ?? Math.min(24, points.length), 4, 64);
  const count = Math.min(maxPoles, points.length);
  const degree = Math.min(3, count - 1);
  const knots = clampedUniformKnots(count, degree, 0, 1);

  if (count === points.length && points.length <= 64) {
    // Exact interpolation of all sample points using averaged interior knots.
    const interpKnots = new Array<number>(count + degree + 1);
    for (let i = 0; i <= degree; i++) interpKnots[i] = 0;
    for (let j = 1; j <= count - degree - 1; j++) {
      let sum = 0;
      for (let i = j; i < j + degree; i++) sum += us[i];
      interpKnots[j + degree] = sum / degree;
    }
    for (let i = count; i < interpKnots.length; i++) interpKnots[i] = 1;
    const A = new Float64Array(count * count);
    for (let i = 0; i < count; i++) {
      const { span, ders } = bsplineBasisDers(interpKnots, degree, count, us[i], 0);
      for (let r = 0; r <= degree; r++) A[i * count + (span - degree + r)] = ders[0][r];
    }
    const bx = new Float64Array(count), by = new Float64Array(count), bz = new Float64Array(count);
    for (let i = 0; i < count; i++) { bx[i] = points[i][0]; by[i] = points[i][1]; bz[i] = points[i][2]; }
    const px = solveSpdSystem(A, bx, count), py = solveSpdSystem(A, by, count), pz = solveSpdSystem(A, bz, count);
    const cps: Point[] = [];
    for (let i = 0; i < count; i++) cps.push([px[i], py[i], pz[i]]);
    cps[0] = points[0];
    cps[count - 1] = points[points.length - 1];
    const out: Curve = { kind: 'curve', id, degree, knots: interpKnots, controlPoints: cps, weights: new Array(count).fill(1) };
    validateCurve(out);
    return out;
  }

  // Constrained least-squares keeping ends pinned at points[0] and points[last].
  // Place interior knots by De Boor / Piegl & Tiller Eq. (9.8) averaging over `count`
  // quantile-sampled parameters from `us`. This guarantees Schoenberg-Whitney strict positivity
  // even when `count` is close to `points.length` (e.g. 49 poles for 53 points) with pinned ends (#4360).
  const lsKnots = new Array<number>(count + degree + 1);
  for (let i = 0; i <= degree; i++) lsKnots[i] = 0;
  const nInternal = count - degree - 1;
  if (nInternal > 0) {
    const m = us.length - 1;
    const uQuant = new Array<number>(count);
    for (let k = 0; k < count; k++) {
      const pos = (k * m) / (count - 1);
      const lo = Math.floor(pos);
      const hi = Math.min(m, lo + 1);
      const frac = pos - lo;
      uQuant[k] = (1 - frac) * us[lo] + frac * us[hi];
    }
    for (let j = 1; j <= nInternal; j++) {
      let sum = 0;
      for (let i = j; i < j + degree; i++) sum += uQuant[i];
      const kv = sum / degree;
      const minK = lsKnots[degree + j - 1] + 1e-12;
      const maxK = 1 - (nInternal - j + 1) * 1e-12;
      lsKnots[degree + j] = clamp(kv, minK, maxK);
    }
  }
  for (let i = count; i < lsKnots.length; i++) lsKnots[i] = 1;
  const cps = solvePinnedBasisLS(count, degree, lsKnots, null, us.slice(1, -1), points.slice(1, -1), points[0], points[points.length - 1], 1e-9);
  const out: Curve = { kind: 'curve', id, degree, knots: lsKnots, controlPoints: cps, weights: new Array(count).fill(1) };
  validateCurve(out);
  return out;
}

/**
 * Solve for companion control points `Q_ctrl` in `template`'s EXACT `(degree, knots, weights)` rational basis
 * so that `sum_k R_k(t) Q_ctrl[k] ≈ evaluateTarget(t)` with endpoints pinned to `evaluateTarget(t0)` / `t1`.
 */
export function fitCompanionCurveInRationalBasis(
  template: Curve,
  evaluateTarget: (uNorm: number) => Point,
  pinnedStart: Point,
  pinnedEnd: Point,
): Point[] {
  const count = template.controlPoints.length;
  if (count <= 2) return [pinnedStart, pinnedEnd];
  const [t0, t1] = curveDomain(template);
  const nSamples = Math.max(count * 3, 25);
  const params: number[] = [], targets: Point[] = [];
  for (let s = 1; s < nSamples - 1; s++) {
    const uNorm = s / (nSamples - 1);
    params.push(t0 + (t1 - t0) * uNorm);
    targets.push(evaluateTarget(uNorm));
  }
  return solvePinnedBasisLS(count, template.degree, template.knots, template.weights, params, targets, pinnedStart, pinnedEnd, 1e-10);
}

/** Create an exact 3D plane CurveSegment / Surface bilinear descriptor covering [u0,u1] x [v0,v1]. */
export function buildPlaneSurface(id: string, o: Point, e1: Point, e2: Point, u0: number, u1: number, v0: number, v1: number): { surface: Surface; analytic: AnalyticSurfaceDescriptor } {
  const n = unit(cross(e1, e2));
  const at = (u: number, v: number): Point => add(o, addScaled(scale(e1, u), e2, v));
  const surface: Surface = {
    kind: 'surface',
    id,
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [[at(u0, v0), at(u0, v1)], [at(u1, v0), at(u1, v1)]],
    weights: [[1, 1], [1, 1]],
  };
  validateSurface(surface);
  return {
    surface,
    analytic: analyticPlane(o, n, e1),
  };
}

/** Fit an exact plane frame `{ origin, normal, e1, e2, maxDeviation }` via SVD / covariance around centroid. */
export function fitBestPlane(points: readonly Point[]): { origin: Point; normal: Point; e1: Point; e2: Point; maxDeviation: number } {
  const nPts = points.length;
  if (nPts < 3) return { origin: points[0] ?? [0, 0, 0], normal: [0, 0, 1], e1: [1, 0, 0], e2: [0, 1, 0], maxDeviation: 0 };
  let cx = 0, cy = 0, cz = 0;
  for (const p of points) { cx += p[0]; cy += p[1]; cz += p[2]; }
  const origin: Point = [cx / nPts, cy / nPts, cz / nPts];
  // Newell's method gives a stable normal for ordered closed loops; fallback to smallest eigenvector of 3x3 covariance.
  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < nPts; i++) {
    const a = sub(points[i], origin);
    const b = sub(points[(i + 1) % nPts], origin);
    nx += (a[1] - b[1]) * (a[2] + b[2]);
    ny += (a[2] - b[2]) * (a[0] + b[0]);
    nz += (a[0] - b[0]) * (a[1] + b[1]);
  }
  const newellLen = Math.hypot(nx, ny, nz);
  // Symmetric 3x3 covariance matrix for PCA frame (e1 = major variance axis, normal = minor).
  let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0;
  for (const p of points) {
    const dx = p[0] - origin[0], dy = p[1] - origin[1], dz = p[2] - origin[2];
    xx += dx * dx; xy += dx * dy; xz += dx * dz;
    yy += dy * dy; yz += dy * dz; zz += dz * dz;
  }
  // Jacobi iterations on 3x3 symmetric covariance matrix to get eigenvectors sorted ascending by eigenvalue.
  const M = [[xx, xy, xz], [xy, yy, yz], [xz, yz, zz]];
  const V = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let iter = 0; iter < 30; iter++) {
    let p = 0, q = 1, maxOff = Math.abs(M[0][1]);
    if (Math.abs(M[0][2]) > maxOff) { p = 0; q = 2; maxOff = Math.abs(M[0][2]); }
    if (Math.abs(M[1][2]) > maxOff) { p = 1; q = 2; maxOff = Math.abs(M[1][2]); }
    if (maxOff <= 1e-18 * Math.max(1, xx + yy + zz)) break;
    const tau = (M[q][q] - M[p][p]) / (2 * M[p][q]);
    const t = tau >= 0 ? 1 / (tau + Math.sqrt(1 + tau * tau)) : -1 / (-tau + Math.sqrt(1 + tau * tau));
    const c = 1 / Math.sqrt(1 + t * t);
    const s = t * c;
    const app = M[p][p], aqq = M[q][q], apq = M[p][q];
    M[p][p] = app - t * apq;
    M[q][q] = aqq + t * apq;
    M[p][q] = M[q][p] = 0;
    for (let r = 0; r < 3; r++) {
      if (r === p || r === q) continue;
      const mrp = M[r][p], mrq = M[r][q];
      M[r][p] = M[p][r] = c * mrp - s * mrq;
      M[r][q] = M[q][r] = s * mrp + c * mrq;
    }
    for (let r = 0; r < 3; r++) {
      const vrp = V[r][p], vrq = V[r][q];
      V[r][p] = c * vrp - s * vrq;
      V[r][q] = s * vrp + c * vrq;
    }
  }
  const eigs = [0, 1, 2].map(k => ({
    val: M[k][k],
    vec: unit([V[0][k], V[1][k], V[2][k]]),
  })).sort((a, b) => a.val - b.val);
  let normal = eigs[0].vec;
  if (newellLen > 1e-12) {
    const nn = unit([nx, ny, nz]);
    if (dot(nn, normal) < 0) normal = neg(normal);
  }
  let e1 = eigs[2].vec;
  e1 = unit(subScaled(e1, normal, dot(e1, normal)));
  if (len(e1) <= 1e-12) e1 = canonicalFrame(normal).e1;
  const e2 = unit(cross(normal, e1));
  let maxDeviation = 0;
  for (const p of points) maxDeviation = Math.max(maxDeviation, Math.abs(dotSub(p, origin, normal)));
  return { origin, normal, e1, e2, maxDeviation };
}

// ---- B-rep <-> GFace conversion & intersection ---------------------------------------------------

export { regionRings };

export function curve3FromBrepCurve(c: Curve, forward: boolean): Curve3 {
  const [t0, t1] = curveDomain(c);
  const p = evaluateCurve(c, t0);
  const q = evaluateCurve(c, t1);
  if (c.degree === 1 && c.controlPoints.length === 2) return forward ? { kind: 'line', p, q } : { kind: 'line', p: q, q: p };
  const k = circleOf(c);
  if (!k) return { kind: 'param', at: curveEvaluator(c), t0: forward ? t0 : t1, t1: forward ? t1 : t0, src: c };
  const total = k.spans.reduce((s, x) => s + x.phi, 0);
  const n = scale(cross(k.e1, k.e2), k.sign);
  const from = forward ? p : q;
  return { kind: 'arc', c: k.c, n: forward ? n : neg(n), r: k.r, u: dir3(from, k.c), sweep: total };
}

export function curve3Start(k: Curve3): P3 {
  return k.kind === 'line' ? k.p : k.kind === 'arc' ? arcAt(k, 0) : k.at(k.t0);
}
export function curve3End(k: Curve3): P3 {
  return k.kind === 'line' ? k.q : k.kind === 'arc' ? arcAt(k, k.sweep) : k.at(k.t1);
}
export function curve3Point(k: Curve3, u: number): P3 {
  return k.kind === 'line' ? addScaled(k.p, sub(k.q, k.p), u) : k.kind === 'arc' ? arcAt(k, k.sweep * u) : paramAt(k, u);
}

/** Convert a 3D curve piece to a 2D segment in `face`'s parameter domain. */
export function curve3ToSegment2(face: { surf: Surf }, k: Curve3, tol: number, tag?: string): CurveSegment2 {
  const tOpt = tag === undefined ? {} : { tag };
  const s = face.surf;
  if (s.kind === 'nurbs') {
    const at3 = k.kind === 'param' ? k.at : k.kind === 'line' ? (u: number) => addScaled(k.p, sub(k.q, k.p), u) : (u: number) => arcAt(k, u);
    if (k.kind === 'param' && k.src) curveSrcMap.set(at3, k.src);
    const t0 = k.kind === 'param' ? k.t0 : 0;
    const t1 = k.kind === 'param' ? k.t1 : k.kind === 'line' ? 1 : k.sweep;
    const span = t1 - t0 || 1;
    const hint = { p: nurbsParam(s, at3((t0 + t1) * 0.5)) };
    const g = (x: number): XY => {
      const P = at3(x);
      const q = s.poles.find(o => dist(P, o.point) <= 1e-9 * (s.size + 1));
      if (!q) return to2(face, P, hint);
      const toward = Math.abs(x - t0) < Math.abs(x - t1) ? 1 : -1;
      const n1 = to2(face, at3(x + toward * 1e-3 * span), hint);
      const n2 = to2(face, at3(x + toward * 2e-3 * span), hint);
      return q.along === 0 ? [2 * n1[0] - n2[0], q.at] : [q.at, 2 * n1[1] - n2[1]];
    };
    return { kind: 'curve', f: g, t0, t1, src: at3, ...tOpt };
  }
  if (s.kind === 'plane') {
    if (k.kind === 'line') return { kind: 'line', a: to2(face, k.p), b: to2(face, k.q), ...tOpt };
    if (k.kind === 'arc') {
      const c = to2(face, k.c);
      const a = to2(face, arcAt(k, 0));
      const t0 = Math.atan2(a[1] - c[1], a[0] - c[0]);
      const sweep = dot(k.n, s.n) > 0 ? k.sweep : -k.sweep;
      return { kind: 'arc', c, r: k.r, t0, sweep, ...tOpt };
    }
    if (k.src) curveSrcMap.set(k.at, k.src);
    return { kind: 'curve', f: x => to2(face, k.at(x)), t0: k.t0, t1: k.t1, src: k.at, ...tOpt };
  }
  // Cylinder
  if (k.kind === 'line') {
    const m = to2(face, scale(add(k.p, k.q), 0.5));
    return { kind: 'line', a: to2(face, k.p, { p: m }), b: to2(face, k.q, { p: m }), ...tOpt };
  }
  if (k.kind === 'arc') {
    const a = to2(face, arcAt(k, 0));
    const dTh = dot(k.n, s.a) * k.sweep;
    return { kind: 'line', a, b: [a[0] + s.s * s.r * dTh, a[1]], ...tOpt };
  }
  if (k.src) curveSrcMap.set(k.at, k.src);
  const hint = { p: to2(face, k.at((k.t0 + k.t1) * 0.5)) };
  return { kind: 'curve', f: x => to2(face, k.at(x), hint), t0: k.t0, t1: k.t1, src: k.at, ...tOpt };
}

/**
 * Project a 3D cutting curve onto `face`, clipping any segments that extend past `face`'s
 * UV/boundary region (preventing clamped NURBS boundary dragging) and dropping the unprojected
 * raw 3D `src` curve whenever the input curve deviates from the target surface (#4306).
 */
export function projectCurve3CutsToGFace(face: GFace, k: Curve3, tol: number): CurveSegment2[] {
  const seg = curve3ToSegment2(face, k, tol);
  if (seg.kind !== 'curve') return [seg];
  const { f, t0, t1 } = seg;
  const span = t1 - t0;
  if (!(Math.abs(span) > 1e-12)) return [];

  const faceScale = Math.max(1, dist(face.max, face.min));
  const innerTol = clamp(1e-6 * faceScale, 1e-8 * faceScale, tol * 0.05);
  const isIn = (t: number): boolean => locateInRegion(f(t), face.region, innerTol) === 'in';

  const N = 96;
  const ts = new Float64Array(N + 1);
  const ins = new Uint8Array(N + 1);
  for (let i = 0; i <= N; i++) {
    const t = t0 + (span * i) / N;
    ts[i] = t;
    ins[i] = isIn(t) ? 1 : 0;
  }

  const out: CurveSegment2[] = [];
  let i = 0;
  while (i <= N) {
    if (!ins[i]) { i++; continue; }
    const start = i;
    while (i + 1 <= N && ins[i + 1]) i++;
    const end = i;
    i++;

    let a = ts[start];
    if (start > 0) {
      let lo = ts[start - 1], hi = ts[start];
      for (let it = 0; it < 28; it++) {
        const mid = 0.5 * (lo + hi);
        if (isIn(mid)) hi = mid; else lo = mid;
      }
      a = lo;
    }

    let b = ts[end];
    if (end < N) {
      let lo = ts[end], hi = ts[end + 1];
      for (let it = 0; it < 28; it++) {
        const mid = 0.5 * (lo + hi);
        if (isIn(mid)) lo = mid; else hi = mid;
      }
      b = hi;
    }

    if (Math.abs(b - a) <= 1e-9 * Math.abs(span)) continue;

    let keepSrc = Boolean(seg.src);
    if (keepSrc && seg.src) {
      const surfTol = Math.max(tol * 2, 1e-5 * faceScale);
      for (let s = 0; s <= 8; s++) {
        const t = a + ((b - a) * s) / 8;
        if (dist(seg.src(t), to3(face, f(t))) > surfTol) {
          keepSrc = false;
          break;
        }
      }
    }
    out.push(keepSrc && seg.src ? { kind: 'curve', f, t0: a, t1: b, src: seg.src } : { kind: 'curve', f, t0: a, t1: b });
  }
  return out;
}

/** Convert a 2D segment in `face`'s domain back to an exact 3D Curve3. */
export function segment2ToCurve3(face: { surf: Surf }, g: CurveSegment2): Curve3 {
  const s = face.surf;
  if (s.kind === 'nurbs') {
    if (g.kind === 'curve' && g.src) {
      const src = curveSrcMap.get(g.src);
      return src
        ? { kind: 'param', at: g.src as (t: number) => P3, t0: g.t0, t1: g.t1, exact: true, src }
        : { kind: 'param', at: g.src as (t: number) => P3, t0: g.t0, t1: g.t1, exact: true };
    }
    const at = (u: number): P3 => to3Extended(face, segAtAny(g, u));
    return { kind: 'param', at, t0: 0, t1: 1, exact: true };
  }
  if (s.kind === 'plane') {
    if (g.kind === 'line') return { kind: 'line', p: to3(face, g.a), q: to3(face, g.b) };
    if (g.kind === 'arc') {
      const c = to3(face, g.c);
      const u = unit(addScaled(scale(s.e1, Math.cos(g.t0)), s.e2, Math.sin(g.t0)));
      return { kind: 'arc', c, n: g.sweep > 0 ? s.n : neg(s.n), r: g.r, u, sweep: Math.abs(g.sweep) };
    }
    const src = g.src ? curveSrcMap.get(g.src) : undefined;
    return src
      ? { kind: 'param', at: g.src as (t: number) => P3, t0: g.t0, t1: g.t1, exact: true, src }
      : { kind: 'param', at: x => to3(face, g.f(x)), t0: g.t0, t1: g.t1, exact: true };
  }
  if (g.kind === 'line') {
    const ax = g.a[0], ay = g.a[1], bx = g.b[0], by = g.b[1];
    const th0 = ax / (s.s * s.r);
    if (Math.abs(bx - ax) < 1e-12 * Math.max(1, s.r)) return { kind: 'line', p: to3(face, g.a), q: to3(face, g.b) };
    const uVec = unit(addScaled(scale(s.e1, Math.cos(th0)), s.e2, Math.sin(th0)));
    const dTh = (bx - ax) / (s.s * s.r);
    if (Math.abs(by - ay) < 1e-12 * Math.max(1, s.r)) {
      return { kind: 'arc', c: addScaled(s.c, s.a, ay), n: dTh > 0 ? s.a : neg(s.a), r: s.r, u: uVec, sweep: Math.abs(dTh) };
    }
    return { kind: 'param', at: u => to3(face, [ax + (bx - ax) * u, ay + (by - ay) * u]), t0: 0, t1: 1, exact: true };
  }
  return { kind: 'param', at: x => to3(face, segAtAny(g, x)), t0: 0, t1: 1, exact: true };
}

/** Convert all faces of a `Brep` into `GFace`s (`solid` flag stores tool index 0|1 or tag). */
export function brepToGFaces(brep: Brep, toolTag: number, tol: number): { face: GFace; brepFace: BrepFace; tool: number }[] {
  const edgesById = indexById(brep.edges);
  const loopsById = indexById(brep.loops);
  const coedgesById = indexById(brep.coedges);
  const out: { face: GFace; brepFace: BrepFace; tool: number }[] = [];

  for (const bf of brep.faces) {
    const surf = surfaceOf(bf, tol);
    const rings: CurveSegment2[][] = [];
    for (const lid of bf.loops) {
      const loop = loopsById.get(lid);
      if (!loop) continue;
      const ring: CurveSegment2[] = [];
      for (const cid of loop.coedges) {
        const ce = coedgesById.get(cid);
        if (!ce) continue;
        const edge = edgesById.get(ce.edge);
        if (!edge) continue;
        const k = curve3FromBrepCurve(edge.curve, ce.sense === 'forward');
        ring.push(curve3ToSegment2({ surf }, k, tol, edge.name || edge.id));
      }
      if (ring.length) rings.push(ring);
    }
    if (!rings.length) continue;
    // Normalize cylinder ref if a full turn or seams cause jumps.
    let outer = rings[0];
    let holes = rings.slice(1);
    if (surf.kind === 'plane') {
      // Ensure outer is CCW and holes are CW in (e1, e2) so curveFaceRegions expects left-side material.
      const area = ringArea2(outer);
      if (area < 0) outer = reverseCopy(outer).map(segReverse);
      holes = holes.map(h => (ringArea2(h) > 0 ? reverseCopy(h).map(segReverse) : h));
    } else if (surf.kind === 'nurbs') {
      // In nurbs, `surf.ku` already flips sign for reversed faces so loops run CCW in domain; ensure positive area.
      const area = ringArea2(outer);
      if (area < 0) outer = reverseCopy(outer).map(segReverse);
      holes = holes.map(h => (ringArea2(h) > 0 ? reverseCopy(h).map(segReverse) : h));
    }
    const region: CurveRegion2 = { outer, holes };
    // Compute 3D bounding box of the face.
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    const grow = (p: P3) => {
      if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1];
      if (p[2] < minZ) minZ = p[2]; if (p[2] > maxZ) maxZ = p[2];
    };
    const surfObj = surfaceOfFace(bf, 'brepToGFaces');
    for (const row of surfObj.controlPoints) for (const cp of row) grow(cp);
    for (const seg of outer) {
      for (const u of QUARTER_SAMPLES) grow(to3({ surf }, segAtAny(seg, u)));
    }
    const gface: GFace = {
      solid: toolTag === 0 ? 0 : 1,
      surf,
      region,
      out: 1,
      min: [minX, minY, minZ],
      max: [maxX, maxY, maxZ],
      name: bf.name ?? bf.id,
      cuts: [],
      id: bf.id,
      analytic: bf.analytic,
    };
    out.push({ face: gface, brepFace: bf, tool: toolTag });
  }
  return out;
}

/** Build a large finite bounded planar GFace for plane cutting or boundary fill. */
export function boundedPlaneGFace(
  id: string,
  origin: P3,
  normal: P3,
  halfExtent: number,
  toolTag = 1,
): GFace {
  const n = unit(normal);
  const { e1 } = canonicalFrame(n);
  const e2 = unit(cross(n, e1));
  const surf: Plane = { kind: 'plane', o: origin, n, e1, e2 };
  const s = Math.max(10, halfExtent);
  const p0: XY = [-s, -s], p1: XY = [s, -s], p2: XY = [s, s], p3: XY = [-s, s];
  const outer: CurveSegment2[] = [
    { kind: 'line', a: p0, b: p1 },
    { kind: 'line', a: p1, b: p2 },
    { kind: 'line', a: p2, b: p3 },
    { kind: 'line', a: p3, b: p0 },
  ];
  const corners = [p0, p1, p2, p3].map(xy => to3({ surf }, xy));
  const min: P3 = [Infinity, Infinity, Infinity];
  const max: P3 = [-Infinity, -Infinity, -Infinity];
  for (const c of corners) {
    min[0] = Math.min(min[0], c[0]); min[1] = Math.min(min[1], c[1]); min[2] = Math.min(min[2], c[2]);
    max[0] = Math.max(max[0], c[0]); max[1] = Math.max(max[1], c[1]); max[2] = Math.max(max[2], c[2]);
  }
  return {
    solid: toolTag === 0 ? 0 : 1,
    surf,
    region: { outer, holes: [] },
    out: 1,
    min,
    max,
    name: id,
    cuts: [],
    id,
    analytic: analyticPlane(origin, n, e1),
  };
}

function ringArea2(ring: readonly CurveSegment2[]): number {
  let acc = 0;
  for (const s of ring) {
    if (s.kind === 'line') acc += (s.a[0] * s.b[1] - s.b[0] * s.a[1]) * 0.5;
    else {
      const n = 24;
      let prev = segAtAny(s, 0);
      for (let i = 1; i <= n; i++) {
        const cur = segAtAny(s, i / n);
        acc += (prev[0] * cur[1] - cur[0] * prev[1]) * 0.5;
        prev = cur;
      }
    }
  }
  return acc;
}

// ---- Surface-surface intersection for pairs of GFaces --------------------------------------------

type ParamCarrier =
  | { kind: 'line'; p: P3; d: P3; lo: number; hi: number }
  | { kind: 'circle'; c: P3; n: P3; e1: P3; r: number; lo: number }
  | { kind: 'param'; at: (t: number) => P3; lo: number; hi: number };

function gfacePatch(f: GFace, tol: number): Patch {
  const s = f.surf;
  if (s.kind !== 'nurbs') {
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const ring of regionRings(f.region)) for (const seg of ring) {
      for (const u of QUARTER_SAMPLES) {
        const p = segAtAny(seg, u);
        if (p[0] < u0) u0 = p[0]; if (p[0] > u1) u1 = p[0];
        if (p[1] < v0) v0 = p[1]; if (p[1] > v1) v1 = p[1];
      }
    }
    const padV = Math.max(tol * 20, 1e-2);
    const padU = s.kind === 'cylinder' ? Math.min(Math.PI * s.r * 0.1, padV) : padV;
    return { box: [[u0 - padU, v0 - padV], [u1 + padU, v1 + padV]], at: p => to3(f, p) };
  }
  const uA = s.U[0] * s.ku, uB = s.U[1] * s.ku;
  const vA = s.V[0] * s.kv, vB = s.V[1] * s.kv;
  const loU = Math.min(uA, uB), hiU = Math.max(uA, uB);
  const loV = Math.min(vA, vB), hiV = Math.max(vA, vB);
  return {
    box: [[loU, loV], [hiU, hiV]],
    at: p => to3(f, [clamp(p[0], loU, hiU), clamp(p[1], loV, hiV)]),
  };
}

function intervalsOnGFace(f: GFace, k: ParamCarrier, tol: number): [number, number][] {
  const { curveSnapTol } = booleanTolerancesFromBase(tol);
  const s = f.surf;
  const lo = k.kind === 'circle' ? k.lo : k.lo;
  const hi = k.kind === 'circle' ? k.lo + TWO_PI : k.hi;
  const at3 = k.kind === 'line'
    ? (t: number): P3 => addScaled(k.p, k.d, t)
    : k.kind === 'circle'
      ? (t: number): P3 => add(k.c, addScaled(scale(k.e1, k.r * Math.cos(t)), cross(k.n, k.e1), k.r * Math.sin(t)))
      : k.at;
  let seg2: CurveSegment2;
  if (s.kind === 'plane' && k.kind === 'line') {
    seg2 = { kind: 'line', a: to2(f, at3(lo)), b: to2(f, at3(hi)) };
  } else if (s.kind === 'plane' && k.kind === 'circle') {
    const c = to2(f, k.c);
    const a = to2(f, addScaled(k.c, k.e1, k.r));
    const t0 = Math.atan2(a[1] - c[1], a[0] - c[0]);
    seg2 = { kind: 'arc', c, r: k.r, t0, sweep: dot(k.n, s.n) > 0 ? TWO_PI : -TWO_PI };
  } else {
    seg2 = { kind: 'curve', f: t => to2(f, at3(t)), t0: lo, t1: hi };
  }

  // Collect intersections against all boundary rings of f.
  const breaks = new Set<number>([0, 1]);
  for (const ring of regionRings(f.region)) {
    for (const bseg of ring) {
      for (const hit of intersectSegments(seg2, bseg, curveSnapTol, true)) {
        const u = paramOfCurve(seg2, hit);
        if (u > 1e-6 && u < 1 - 1e-6) breaks.add(u);
      }
      // Also probe endpoints directly onto seg2
      for (const ep of [segAtAny(bseg, 0), segAtAny(bseg, 1)]) {
        if (segDistance(seg2, ep) <= curveSnapTol) {
          const u = paramOfCurve(seg2, ep);
          if (u > 1e-6 && u < 1 - 1e-6) breaks.add(u);
        }
      }
    }
  }
  const sorted = [...breaks].sort((a, b) => a - b);
  const out: [number, number][] = [];
  for (let i = 0; i < sorted.length - 1; i++) {
    const u0 = sorted[i], u1 = sorted[i + 1];
    if (u1 - u0 <= 1e-9) continue;
    const mid = segAtAny(seg2, (u0 + u1) * 0.5);
    const loc = locateInRegion(mid, f.region, curveSnapTol);
    if (loc === 'in') {
      const a = lo + (hi - lo) * u0;
      const b = lo + (hi - lo) * u1;
      if (out.length && Math.abs(out[out.length - 1][1] - a) <= 1e-9 * (hi - lo)) {
        out[out.length - 1] = [out[out.length - 1][0], b];
      } else {
        out.push([a, b]);
      }
    }
  }
  return out;
}

function overlapIntervals(a: readonly [number, number][], b: readonly [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (const [a0, a1] of a) for (const [b0, b1] of b) {
    const lo = Math.max(a0, b0), hi = Math.min(a1, b1);
    if (hi > lo + 1e-9) out.push([lo, hi]);
  }
  return out;
}

/** Intersect two GFaces (`fa`, `fb`) across planes, cylinders, and general NURBS patches. */
export function intersectGFaces(fa: GFace, fb: GFace, tol: number, span: number): void {
  const pad = Math.max(tol * 20, 1e-2);
  if (
    fa.max[0] + pad < fb.min[0] || fb.max[0] + pad < fa.min[0] ||
    fa.max[1] + pad < fb.min[1] || fb.max[1] + pad < fa.min[1] ||
    fa.max[2] + pad < fb.min[2] || fb.max[2] + pad < fa.min[2]
  ) return;

  const addCut = (k: Curve3): void => {
    fa.cuts.push(curve3ToSegment2(fa, k, tol));
    fb.cuts.push(curve3ToSegment2(fb, k, tol));
  };
  const ovMinX = Math.max(fa.min[0], fb.min[0]) - pad;
  const ovMinY = Math.max(fa.min[1], fb.min[1]) - pad;
  const ovMinZ = Math.max(fa.min[2], fb.min[2]) - pad;
  const ovMaxX = Math.min(fa.max[0], fb.max[0]) + pad;
  const ovMaxY = Math.min(fa.max[1], fb.max[1]) + pad;
  const ovMaxZ = Math.min(fa.max[2], fb.max[2]) + pad;
  const ovMid: P3 = [(ovMinX + ovMaxX) * 0.5, (ovMinY + ovMaxY) * 0.5, (ovMinZ + ovMaxZ) * 0.5];
  const ovDiag = Math.hypot(ovMaxX - ovMinX, ovMaxY - ovMinY, ovMaxZ - ovMinZ);
  const lineCuts = (p: P3, d: P3) => {
    const d2 = dot(d, d);
    const pRef = d2 > 0 ? addScaled(p, d, dotSub(ovMid, p, d) / d2) : p;
    const halfSpan = Math.max(span, d2 > 0 ? ovDiag / Math.sqrt(d2) : span);
    const ia = intervalsOnGFace(fa, { kind: 'line', p: pRef, d, lo: -halfSpan, hi: halfSpan }, tol);
    if (!ia.length) return;
    const ib = intervalsOnGFace(fb, { kind: 'line', p: pRef, d, lo: -halfSpan, hi: halfSpan }, tol);
    for (const [lo, hi] of overlapIntervals(ia, ib)) {
      if ((hi - lo) * len(d) > tol) addCut({ kind: 'line', p: addScaled(pRef, d, lo), q: addScaled(pRef, d, hi) });
    }
  };
  const circleCuts = (c: P3, n: P3, e1: P3, r: number, lo: number) => {
    const ia = intervalsOnGFace(fa, { kind: 'circle', c, n, e1, r, lo }, tol);
    if (!ia.length) return;
    const ib = intervalsOnGFace(fb, { kind: 'circle', c, n, e1, r, lo }, tol);
    for (const [a, b] of overlapIntervals(ia, ib)) {
      if ((b - a) * r > tol) {
        const e2 = cross(n, e1);
        const u = unit(addScaled(scale(e1, Math.cos(a)), e2, Math.sin(a)));
        addCut({ kind: 'arc', c, n, r, u, sweep: b - a });
      }
    }
  };
  const paramCuts = (at: (t: number) => P3, lo: number, hi: number, src?: Curve) => {
    const ia = intervalsOnGFace(fa, { kind: 'param', at, lo, hi }, tol);
    if (!ia.length) return;
    const ib = intervalsOnGFace(fb, { kind: 'param', at, lo, hi }, tol);
    for (const [a, b] of overlapIntervals(ia, ib)) {
      if (dist(at(b), at(a)) > tol || b - a > 1e-5 * (hi - lo)) addCut(src ? { kind: 'param', at, t0: a, t1: b, src } : { kind: 'param', at, t0: a, t1: b });
    }
  };

  const A = fa.surf, B = fb.surf;
  if (A.kind === 'plane' && B.kind === 'plane') {
    const d = cross(A.n, B.n);
    const dl = len(d);
    if (dl <= 1e-8) {
      if (Math.abs(dot(B.n, sub(A.o, B.o))) <= tol * 4) {
        for (const ring of regionRings(fa.region)) for (const seg of ring) fb.cuts.push(curve3ToSegment2(fb, segment2ToCurve3(fa, seg), tol));
        for (const ring of regionRings(fb.region)) for (const seg of ring) fa.cuts.push(curve3ToSegment2(fa, segment2ToCurve3(fb, seg), tol));
      }
      return;
    }
    const dir = unit(d);
    const d1 = dot(A.n, A.o), d2 = dot(B.n, B.o);
    const n12 = dot(A.n, B.n);
    const denom = 1 - n12 * n12;
    const c1 = (d1 - n12 * d2) / denom;
    const c2 = (d2 - n12 * d1) / denom;
    lineCuts(addScaled(scale(A.n, c1), B.n, c2), dir);
    transferBoundaryTouches(fa, fb, tol);
    transferBoundaryTouches(fb, fa, tol);
    return;
  }
  if ((A.kind === 'plane' && B.kind === 'cylinder') || (A.kind === 'cylinder' && B.kind === 'plane')) {
    const P = (A.kind === 'plane' ? A : B) as Plane;
    const C = (A.kind === 'cylinder' ? A : B) as Cylinder;
    const na = dot(P.n, C.a);
    if (Math.abs(na) <= 1e-8) {
      const m = unit(cross(C.a, P.n));
      const h = dotSub(P.o, C.c, P.n);
      if (Math.abs(h) > C.r + tol) return;
      const base = addScaled(C.c, P.n, h);
      if (Math.abs(h) >= C.r - tol) { lineCuts(base, C.a); return; }
      const d = Math.sqrt(Math.max(0, C.r * C.r - h * h));
      lineCuts(addScaled(base, m, d), C.a);
      lineCuts(subScaled(base, m, d), C.a);
      transferBoundaryTouches(fa, fb, tol);
      transferBoundaryTouches(fb, fa, tol);
      return;
    }
    if (Math.abs(Math.abs(na) - 1) <= 1e-8) {
      const c = addScaled(C.c, C.a, dotSub(P.o, C.c, P.n) / na);
      circleCuts(c, C.a, C.e1, C.r, -Math.PI);
      transferBoundaryTouches(fa, fb, tol);
      transferBoundaryTouches(fb, fa, tol);
      return;
    }
    const at = (th: number): P3 => {
      const rVec = addScaled(scale(C.e1, C.r * Math.cos(th)), C.e2, C.r * Math.sin(th));
      const q = add(C.c, rVec);
      const tAx = dotSub(P.o, q, P.n) / na;
      return addScaled(q, C.a, tAx);
    };
    paramCuts(at, -Math.PI, Math.PI);
    transferBoundaryTouches(fa, fb, tol);
    transferBoundaryTouches(fb, fa, tol);
    return;
  }

  if ((A.kind === 'plane' && B.kind === 'nurbs') || (A.kind === 'nurbs' && B.kind === 'plane')) {
    const P = (A.kind === 'plane' ? A : B) as Plane;
    const N = (A.kind === 'nurbs' ? A : B) as Nurbs;
    const S = N.S;
    const chainsUV = traceSurfaceScalarZero(S, (u, v) => dotSub(N.ev(u, v), P.o, P.n), {
      grid: 24,
      tolerance: Math.max(tol * 0.5, 1e-5),
      maxPoints: 2048,
    });
    const cleanA = fa.id.replace(/[^A-Za-z0-9_-]/g, '_');
    const cleanB = fb.id.replace(/[^A-Za-z0-9_-]/g, '_');
    let cIdx = 0;
    for (const ch of chainsUV) {
      const dedup: P3[] = [];
      for (const [u, v] of ch.uv) {
        const pt = N.ev(u, v);
        if (!dedup.length || dist(pt, dedup[dedup.length - 1]) > 1e-6) dedup.push(pt);
      }
      if (ch.closed && dedup.length >= 3 && dist(dedup[0], dedup[dedup.length - 1]) > 1e-6) dedup.push(dedup[0]);
      if (dedup.length < 2) continue;
      const curve = fitClampedCurve(dedup, `${cleanA}_${cleanB}_pn_${cIdx++}`, Math.min(49, dedup.length));
      const [t0, t1] = curveDomain(curve);
      paramCuts(curveEvaluator(curve), t0, t1, curve);
    }
    transferBoundaryTouches(fa, fb, tol);
    transferBoundaryTouches(fb, fa, tol);
    return;
  }

  // General NURBS / oblique cylinders: March with intersectPatches!
  const pA = gfacePatch(fa, tol);
  const pB = gfacePatch(fb, tol);
  const marchStep = clamp(span * 0.015, 0.2, 2.5);
  let chains;
  try {
    chains = intersectPatches(pA, pB, {
      step: marchStep,
      tolerance: Math.max(tol * 4, 1e-4),
      grid: 24,
    });
  } catch {
    transferBoundaryTouches(fa, fb, tol);
    transferBoundaryTouches(fb, fa, tol);
    return;
  }

  // Exact boundary crossing candidates so open marching chains reach face boundary loops cleanly
  // instead of stopping a fraction of a step inside the domain (which leaves dangling interior slits).
  const collectBoundaryCrossings = (src: GFace, dst: GFace): P3[] => {
    const hits: P3[] = [];
    const surfTol = Math.max(tol * 25, 1e-3);
    const dstDist = (pt: P3): number => {
      if (dst.surf.kind === 'plane') return Math.abs(dotSub(pt, dst.surf.o, dst.surf.n));
      const uv = to2(dst, pt);
      return dist(to3(dst, uv), pt);
    };
    const pushHit = (pt: P3) => {
      if (!hits.some(h => dist(h, pt) <= surfTol * 2)) hits.push(pt);
    };
    const N = 32;
    for (const ring of regionRings(src.region)) {
      for (const bseg of ring) {
        const k3 = segment2ToCurve3(src, bseg);
        const ds = new Float64Array(N + 1);
        for (let i = 0; i <= N; i++) ds[i] = dstDist(curve3Point(k3, i / N));
        for (let i = 0; i <= N; i++) {
          const isLocalMin = (i === 0 || ds[i] <= ds[i - 1]) && (i === N || ds[i] <= ds[i + 1]);
          if (!isLocalMin || ds[i] > marchStep * 2) continue;
          const pt = curve3Point(k3, ternaryMin(u => dstDist(curve3Point(k3, u)), Math.max(0, (i - 1) / N), Math.min(1, (i + 1) / N), 20));
          if (dstDist(pt) <= surfTol) pushHit(pt);
        }
      }
    }
    return hits;
  };

  let boundaryCrossings: P3[] | null = null;
  const getBoundaryCrossings = (): P3[] => {
    if (!boundaryCrossings) {
      boundaryCrossings = [...collectBoundaryCrossings(fa, fb), ...collectBoundaryCrossings(fb, fa)];
    }
    return boundaryCrossings;
  };
  const snapOpenEndpoint = (pts: P3[], atStart: boolean): void => {
    if (pts.length < 2) return;
    const endPt = atStart ? pts[0] : pts[pts.length - 1];
    const adjPt = atStart ? pts[1] : pts[pts.length - 2];
    const segVec = sub(endPt, adjPt);
    const segLen = len(segVec);
    const outDir = segLen > 1e-12 ? scale(segVec, 1 / segLen) : null;
    const reach = Math.max(marchStep * 2.5, 0.5);
    let best: P3 | null = null;
    let bestDist = Infinity;
    for (const cand of getBoundaryCrossings()) {
      const diff = sub(cand, endPt);
      const d = len(diff);
      if (d > reach) continue;
      if (outDir && d > tol * 50 && dot(diff, outDir) < -0.25 * d) continue;
      if (d < bestDist) { bestDist = d; best = cand; }
    }
    if (!best) return;
    if (bestDist <= Math.max(tol * 25, segLen * 0.25)) {
      if (atStart) pts[0] = best;
      else pts[pts.length - 1] = best;
    } else if (atStart) {
      pts.unshift(best);
    } else {
      pts.push(best);
    }
  };

  let chainIdx = 0;
  for (const ch of chains) {
    if (ch.points.length < 2) continue;
    const pts = ch.points.slice();
    if (ch.closed) {
      pts.push(ch.points[0]);
    } else {
      snapOpenEndpoint(pts, true);
      snapOpenEndpoint(pts, false);
    }
    const cleanA = fa.id.replace(/[^A-Za-z0-9_-]/g, '_');
    const cleanB = fb.id.replace(/[^A-Za-z0-9_-]/g, '_');
    const curve = fitClampedCurve(pts, `${cleanA}_${cleanB}_int_${chainIdx++}`);
    const [t0, t1] = curveDomain(curve);
    const k: Curve3 = { kind: 'param', at: curveEvaluator(curve), t0, t1, src: curve };
    // Verify intersection points remain close to both faces.
    const mid = k.at((t0 + t1) * 0.5);
    const uA = to2(fa, mid);
    const uB = to2(fb, mid);
    const { curveSnapTol } = booleanTolerancesFromBase(tol);
    if (dist(to3(fa, uA), mid) > Math.max(tol * 25, 0.05)) continue;
    if (dist(to3(fb, uB), mid) > Math.max(tol * 25, 0.05)) continue;
    // Clip param curve to overlapping inside regions of fa & fb.
    paramCuts(k.at, t0, t1, curve);
    void curveSnapTol;
  }
  transferBoundaryTouches(fa, fb, tol);
  transferBoundaryTouches(fb, fa, tol);
}

/** Project boundary edges of `src` that lie right on `dst`'s surface (e.g. sheet meeting a plane) into `dst.cuts`. */
function transferBoundaryTouches(src: GFace, dst: GFace, tol: number): void {
  const { curveSnapTol } = booleanTolerancesFromBase(tol);
  const surfTol = Math.max(tol * 25, 1e-3);
  const probeDist = (pt: P3): { dist: number; uv: XY } => {
    const uv = to2(dst, pt);
    return { dist: dist(to3(dst, uv), pt), uv };
  };
  for (const ring of regionRings(src.region)) {
    for (const seg of ring) {
      const k = segment2ToCurve3(src, seg);
      let onSurf = true;
      let anyInside = false;
      for (const u of QUARTER_SAMPLES) {
        const pt = curve3Point(k, u);
        const { dist, uv } = probeDist(pt);
        if (dist > surfTol) { onSurf = false; break; }
        if (u > 0.1 && u < 0.9 && locateInRegion(uv, dst.region, curveSnapTol) === 'in') {
          anyInside = true;
        }
      }
      if (onSurf && anyInside) {
        dst.cuts.push(curve3ToSegment2(dst, k, tol));
      }
    }
  }
}

// ---- Piece Subdivision & Canonical Topology Graph (shared by Trim and Boundary Fill) ------------

export interface SubdividedPiece {
  readonly face: GFace;
  readonly region: CurveRegion2;
  readonly key: XY;
  readonly point3: P3;
  readonly normal3: P3;
  readonly tool: number;
  readonly origFace?: BrepFace;
}

export function subdivideGFaces(
  entries: readonly { face: GFace; brepFace?: BrepFace; tool: number }[],
  tol: number,
): SubdividedPiece[] {
  const { curveSnapTol } = booleanTolerancesFromBase(tol);
  const pieces: SubdividedPiece[] = [];
  for (const entry of entries) {
    const f = entry.face;
    const regions = f.cuts.length
      ? curveFaceRegions(regionRings(f.region), f.cuts, Math.max(tol, curveSnapTol * 0.5))
      : [f.region];
    for (const r of regions) {
      if (Math.abs(regionArea(r)) <= tol * tol * 4) continue;
      const interior = regionInteriorPoint(r);
      if (!interior) continue;
      const point3 = to3(f, interior);
      const normal3 = normalOut(f, point3);
      pieces.push({
        face: f,
        region: r,
        key: interior,
        point3,
        normal3,
        tool: entry.tool,
        origFace: entry.brepFace,
      });
    }
  }
  return pieces;
}

export interface CanonicalEdgeRec {
  readonly id: string;
  readonly v0: number;
  readonly v1: number;
  curve: Curve;
  readonly mid3: P3;
  tolerance: number;
}

export interface PieceLoopUse {
  readonly edgeIdx: number;
  readonly sense: 'forward' | 'reversed';
  /** Inward unit tangent vector of the piece orthogonal to edge tangent at edge midpoint. */
  readonly inward3: P3;
  /** Outward surface normal of the piece at the edge midpoint. */
  readonly normal3: P3;
}

export interface CanonicalTopology {
  readonly vertices: { id: string; point: P3; tolerance: number }[];
  readonly edges: CanonicalEdgeRec[];
  /** Per piece index: rings (ring 0 = outer CCW, ring > 0 = inner CW), each an ordered array of coedge uses. */
  readonly pieceLoops: PieceLoopUse[][][];
}

function rationalArcCurve(id: string, c: P3, uDir: P3, vDir: P3, r: number, sweep: number, pA?: P3, pB?: P3): Curve {
  const numArcs = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI * 0.5)));
  const dTheta = sweep / numArcs, cosH = Math.cos(dTheta * 0.5);
  const arcPt = (phi: number, rad: number): P3 => add(c, addScaled(scale(uDir, rad * Math.cos(phi)), vDir, rad * Math.sin(phi)));
  const cps: P3[] = [pA ?? arcPt(0, r)], ws: number[] = [1], knots: number[] = [0, 0, 0];
  for (let i = 0; i < numArcs; i++) {
    const aMid = (i + 0.5) * dTheta, a1 = (i + 1) * dTheta;
    cps.push(arcPt(aMid, r / cosH), i === numArcs - 1 && pB ? pB : arcPt(a1, r));
    ws.push(cosH, 1);
    if (i < numArcs - 1) knots.push((i + 1) / numArcs, (i + 1) / numArcs);
  }
  knots.push(1, 1, 1);
  const out: Curve = { kind: 'curve', id, degree: 2, knots, controlPoints: cps, weights: ws };
  validateCurve(out);
  return out;
}

/** Build deduplicated 3D vertices and split canonical 3D edges across all pieces (removes T-junctions). */
export function buildCanonicalTopology(
  id: string,
  pieces: readonly SubdividedPiece[],
  baseTol: number,
): CanonicalTopology {
  const geomScale = Math.max(1, geometryScaleMM(pieces.map(p => p.point3)));
  const tols = booleanTolerancesFromBase(Math.max(baseTol, linearToleranceMM(geomScale)));
  const mergeTol = Math.max(tols.vertexMergeTol, 2e-5 * geomScale);
  const snapTol = Math.max(tols.curveSnapTol, mergeTol * 2);

  // 1. Gather all segment endpoints across all pieces -> merge into canonical vertices.
  const vertices: { id: string; point: P3; tolerance: number }[] = [];
  const vHash = new SpatialHash3(mergeTol * 4);
  const ensureVertex = (p: P3): number => {
    const found = vHash.findFirstInRadius(p[0], p[1], p[2], mergeTol, k => dist(vertices[k].point, p) <= mergeTol);
    if (found >= 0) return found;
    const idx = vertices.length;
    vertices.push({ id: `${id}_v${idx}`, point: [p[0], p[1], p[2]], tolerance: mergeTol });
    vHash.insert(p[0], p[1], p[2], idx);
    return idx;
  };

  for (let pi = 0; pi < pieces.length; pi++) {
    const p = pieces[pi];
    for (const ring of regionRings(p.region)) {
      for (const seg of ring) {
        const k3 = segment2ToCurve3(p.face, seg);
        ensureVertex(curve3Start(k3));
        ensureVertex(curve3End(k3));
      }
    }
  }

  // 2. Split any raw segment where another canonical vertex lies strictly in its interior (fixes T-junctions!).
  const splitCurve3ByVertices = (k: Curve3): Curve3[] => {
    const pStart = curve3Start(k);
    const pEnd = curve3End(k);
    const hits: { u: number; p: P3 }[] = [];
    // Bounding box of curve3 samples
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    const sPts = Array.from({ length: 9 }, (_, i) => curve3Point(k, i / 8));
    for (const pt of sPts) {
      minX = Math.min(minX, pt[0]); maxX = Math.max(maxX, pt[0]);
      minY = Math.min(minY, pt[1]); maxY = Math.max(maxY, pt[1]);
      minZ = Math.min(minZ, pt[2]); maxZ = Math.max(maxZ, pt[2]);
    }
    for (let vi = 0; vi < vertices.length; vi++) {
      const vp = vertices[vi].point;
      if (
        vp[0] < minX - snapTol || vp[0] > maxX + snapTol ||
        vp[1] < minY - snapTol || vp[1] > maxY + snapTol ||
        vp[2] < minZ - snapTol || vp[2] > maxZ + snapTol
      ) continue;
      if (dist(vp, pStart) <= mergeTol || dist(vp, pEnd) <= mergeTol) continue;
      // Find closest normalized u in (0, 1) on k.
      let bestU = -1;
      let bestD = Infinity;
      if (k.kind === 'line') {
        const dVec = sub(k.q, k.p);
        const l2 = dot(dVec, dVec);
        if (l2 > 0) {
          const u = dotSub(vp, k.p, dVec) / l2;
          if (u > 1e-4 && u < 1 - 1e-4) {
            bestU = u;
            bestD = dist(vp, addScaled(k.p, dVec, u));
          }
        }
      } else {
        const N = 24;
        const dAt = (u: number) => dist(vp, curve3Point(k, u));
        for (let i = 0; i <= N; i++) {
          const u = i / N, d = dAt(u);
          if (d < bestD) { bestD = d; bestU = u; }
        }
        bestU = ternaryMin(dAt, Math.max(0, bestU - 1 / N), Math.min(1, bestU + 1 / N), 20);
        bestD = dAt(bestU);
      }
      if (bestU > 1e-4 && bestU < 1 - 1e-4 && bestD <= snapTol) {
        hits.push({ u: bestU, p: vp });
      }
    }
    if (!hits.length) return [k];
    hits.sort((a, b) => a.u - b.u);
    const cuts = [0];
    for (const h of hits) {
      if (h.u - cuts[cuts.length - 1] > 1e-4 && 1 - h.u > 1e-4) cuts.push(h.u);
    }
    cuts.push(1);
    if (cuts.length <= 2) return [k];
    const piecesOut: Curve3[] = [];
    for (let i = 0; i < cuts.length - 1; i++) {
      const uA = cuts[i], uB = cuts[i + 1];
      if (k.kind === 'line') piecesOut.push({ kind: 'line', p: curve3Point(k, uA), q: curve3Point(k, uB) });
      else if (k.kind === 'arc') {
        const phi0 = k.sweep * uA;
        const uDir = dir3(arcAt(k, phi0), k.c);
        piecesOut.push({ kind: 'arc', c: k.c, n: k.n, r: k.r, u: uDir, sweep: k.sweep * (uB - uA) });
      } else {
        const a = k.t0 + (k.t1 - k.t0) * uA;
        const b = k.t0 + (k.t1 - k.t0) * uB;
        piecesOut.push({ kind: 'param', at: k.at, t0: a, t1: b, exact: k.exact, src: k.src });
      }
    }
    return piecesOut;
  };

  // Convert a sub-Curve3 between canonical vertices [va, vb] into a NURBS Curve.
  const makeNurbsEdge = (edgeId: string, k: Curve3, pA: P3, pB: P3): { curve: Curve; tolerance: number } => {
    if (k.kind === 'line') return { curve: lineCurve(edgeId, pA, pB), tolerance: mergeTol };
    if (k.kind === 'param' && k.src && Math.abs((k.t1 > k.t0 ? 1 : 0)) >= 0) {
      // Exact slice if k.src spans exact domain
      const [s0, s1] = curveDomain(k.src);
      const lo = Math.min(k.t0, k.t1), hi = Math.max(k.t0, k.t1);
      if (lo >= s0 - 1e-9 && hi <= s1 + 1e-9) {
        let sliced = lo <= s0 + 1e-9 && hi >= s1 - 1e-9
          ? { ...k.src, id: edgeId }
          : curvePiece(k.src, Math.max(s0, lo), Math.min(s1, hi), edgeId);
        if (k.t1 < k.t0) sliced = curveReversed(sliced);
        // Pin first and last control point strictly to vertex points.
        const cps = sliced.controlPoints.slice();
        const err = Math.max(dist(cps[0], pA), dist(cps[cps.length - 1], pB));
        if (err <= snapTol * 4) {
          cps[0] = pA;
          cps[cps.length - 1] = pB;
          const [k0, k1] = curveDomain(sliced);
          const kSpan = k1 - k0;
          const normKnots = kSpan > 0
            ? sliced.knots.map(kv => (kv <= k0 ? 0 : kv >= k1 ? 1 : (kv - k0) / kSpan))
            : [...sliced.knots];
          const out = { ...sliced, id: edgeId, knots: normKnots, controlPoints: cps };
          validateCurve(out);
          return { curve: out, tolerance: Math.max(mergeTol, err * 1.2) };
        }
      }
    }
    if (k.kind === 'arc') {
      const out = rationalArcCurve(edgeId, k.c, k.u, cross(k.n, k.u), k.r, k.sweep, pA, pB);
      return { curve: out, tolerance: mergeTol };
    }
    const nFit = 33;
    const pts = Array.from({ length: nFit }, (_, i) => i === 0 ? pA : i === nFit - 1 ? pB : curve3Point(k, i / (nFit - 1)));
    const curve = fitClampedCurve(pts, edgeId, nFit);
    return { curve, tolerance: snapTol };
  };

  // 3. Deduplicate split edges across all pieces and build loops.
  const edges: CanonicalEdgeRec[] = [];
  const edgesByPair = new Map<string, number[]>();
  const pieceLoops: PieceLoopUse[][][] = pieces.map(() => []);

  const ensureEdge = (v0: number, v1: number, k: Curve3): { edgeIdx: number; sense: 'forward' | 'reversed' } => {
    const mid = curve3Point(k, 0.5);
    const key = v0 < v1 ? `${v0}|${v1}` : `${v1}|${v0}`;
    const cands = edgesByPair.get(key);
    if (cands) {
      for (const ei of cands) {
        const rec = edges[ei];
        const midMatch = dist(rec.mid3, mid) <= snapTol
          || (closestPointOnCurve(rec.curve, mid).dist <= snapTol && (v0 === v1 || closestPointOnCurve(rec.curve, curve3Point(k, 0.25)).dist <= snapTol));
        if (midMatch) {
          let sameDir = rec.v0 === v0 && rec.v1 === v1;
          if (v0 === v1) {
            const [rt0, rt1] = curveDomain(rec.curve);
            const rTan = curveTangentAt(rec.curve, (rt0 + rt1) * 0.5);
            const kTan = sub(curve3Point(k, 0.51), curve3Point(k, 0.49));
            sameDir = dot(rTan, kTan) >= 0;
          }
          return { edgeIdx: ei, sense: sameDir ? 'forward' : 'reversed' };
        }
      }
    }
    const edgeIdx = edges.length;
    const edgeId = `${id}_e${edgeIdx}`;
    const built = makeNurbsEdge(edgeId, k, vertices[v0].point, vertices[v1].point);
    const rec: CanonicalEdgeRec = {
      id: edgeId,
      v0,
      v1,
      curve: built.curve,
      mid3: evaluateCurve(built.curve, (built.curve.knots[0] + built.curve.knots[built.curve.knots.length - 1]) * 0.5),
      tolerance: built.tolerance,
    };
    edges.push(rec);
    if (cands) cands.push(edgeIdx);
    else edgesByPair.set(key, [edgeIdx]);
    return { edgeIdx, sense: 'forward' };
  };

  for (let pi = 0; pi < pieces.length; pi++) {
    const p = pieces[pi];
    const ringsOut: PieceLoopUse[][] = [];
    for (const ring of regionRings(p.region)) {
      const ringOut: PieceLoopUse[] = [];
      for (const seg of ring) {
        const baseK3 = segment2ToCurve3(p.face, seg);
        for (const subK of splitCurve3ByVertices(baseK3)) {
          const v0 = ensureVertex(curve3Start(subK));
          const v1 = ensureVertex(curve3End(subK));
          if (v0 === v1 && dist(curve3Point(subK, 0.5), vertices[v0].point) <= mergeTol) continue;
          const { edgeIdx, sense } = ensureEdge(v0, v1, subK);
          const edgeMid = curve3Point(subK, 0.5);
          const edgeNormRaw = normalOut(p.face, edgeMid);
          const edgeNorm = len(edgeNormRaw) > 1e-12 ? unit(edgeNormRaw) : p.normal3;
          const dEnd = curve3Point(subK, 0.51);
          const dStart = curve3Point(subK, 0.49);
          const tanSub = dir3(dEnd, dStart);
          // Piece normal is edgeNorm and segment traverses CCW around outer material -> inward = edgeNorm x tanSub.
          const inward = cross(edgeNorm, tanSub);
          ringOut.push({
            edgeIdx,
            sense,
            inward3: len(inward) > 1e-12 ? unit(inward) : FALLBACK_DIR_X,
            normal3: edgeNorm,
          });
        }
      }
      if (ringOut.length) ringsOut.push(ringOut);
    }
    pieceLoops[pi] = ringsOut;
  }

  return { vertices, edges, pieceLoops };
}

/** Measure max point-to-surface gap for all canonical edges touching a face, raising edge.tolerance within strict cap. */
export function fitSurfaceForPiece(
  id: string,
  surf: Surf,
  senseOut: 1 | -1,
  loopUses: readonly (readonly { edgeIdx: number; sense: 'forward' | 'reversed' }[])[],
  edges: readonly CanonicalEdgeRec[],
  origFace?: BrepFace,
): { surface: Surface; sense: 'forward' | 'reversed'; analytic?: AnalyticSurfaceDescriptor } {
  if (origFace) {
    const S = surfaceOfFace(origFace, 'fitSurfaceForPiece');
    const outSense = ((origFace.sense === 'reversed' ? -1 : 1) * senseOut) > 0 ? 'forward' : 'reversed';
    const analytic = senseOut < 0 && origFace.analytic?.kind === 'plane'
      ? analyticPlane(origFace.analytic.origin, neg(origFace.analytic.normal), origFace.analytic.xAxis)
      : senseOut < 0 && origFace.analytic?.kind === 'cylinder'
        ? analyticCylinder(origFace.analytic.origin, origFace.analytic.axis, origFace.analytic.radius, origFace.analytic.outward === 1 ? -1 : 1)
        : origFace.analytic;
    return { surface: { ...S, id }, sense: outSense, ...(analytic ? { analytic } : {}) };
  }
  if (surf.kind === 'plane') {
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const ring of loopUses) for (const u of ring) {
      for (const cp of edges[u.edgeIdx].curve.controlPoints) {
        const d = sub(cp, surf.o);
        const uu = dot(d, surf.e1), vv = dot(d, surf.e2);
        if (uu < u0) u0 = uu; if (uu > u1) u1 = uu;
        if (vv < v0) v0 = vv; if (vv > v1) v1 = vv;
      }
    }
    const pad = Math.max(1e-3, 0.05 * Math.max(u1 - u0, v1 - v0));
    const { surface, analytic } = buildPlaneSurface(id, surf.o, surf.e1, surf.e2, u0 - pad, u1 + pad, v0 - pad, v1 + pad);
    return {
      surface,
      sense: senseOut > 0 ? 'forward' : 'reversed',
      analytic: senseOut > 0 ? analytic : analyticPlane(surf.o, neg(surf.n), surf.e1),
    };
  }
  if (surf.kind === 'cylinder') {
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const ring of loopUses) for (const u of ring) {
      for (const cp of edges[u.edgeIdx].curve.controlPoints) {
        const d = sub(cp, surf.c);
        const th = Math.atan2(dot(d, surf.e2), dot(d, surf.e1));
        const uu = surf.s * surf.r * (surf.ref + wrap(th - surf.ref));
        const vv = dot(d, surf.a);
        if (uu < u0) u0 = uu; if (uu > u1) u1 = uu;
        if (vv < v0) v0 = vv; if (vv > v1) v1 = vv;
      }
    }
    const tA = u0 / (surf.s * surf.r);
    const tB = u1 / (surf.s * surf.r);
    const th0 = Math.min(tA, tB);
    const th1 = Math.max(tA, tB);
    const dTh = Math.max(1e-4, th1 - th0);
    const vStart = addScaled(surf.c, surf.a, v0);
    const dv = scale(surf.a, Math.max(1e-4, v1 - v0));
    const uStart = unit(addScaled(scale(surf.e1, Math.cos(th0)), surf.e2, Math.sin(th0)));
    const baseArc = rationalArcCurve(`${id}_arc`, vStart, uStart, cross(surf.a, uStart), surf.r, dTh);
    const surface: Surface = {
      kind: 'surface',
      id,
      degreeU: 2,
      degreeV: 1,
      knotsU: baseArc.knots,
      knotsV: [0, 0, 1, 1],
      controlPoints: baseArc.controlPoints.map(p => [p, add(p, dv)]),
      weights: baseArc.weights.map(w => [w, w]),
    };
    validateSurface(surface);
    const outward = surf.s * senseOut > 0 ? 1 : -1;
    return {
      surface,
      sense: surf.s * senseOut > 0 ? 'forward' : 'reversed',
      analytic: analyticCylinder(surf.c, surf.a, surf.r, outward as 1 | -1),
    };
  }
  const S = surf.S;
  return { surface: { ...S, id }, sense: surf.sense * senseOut > 0 ? 'forward' : 'reversed' };
}

/** Build an open `sheet` B-rep from subdivided pieces and assert `checkBrep({ strict: true })`. */
export function buildSheetBrepFromPieces(
  id: string,
  family: string,
  pieces: readonly SubdividedPiece[],
  tol: number,
): Brep {
  if (!pieces.length) throw new BrepError('GEOMETRY', `${family}: produced no valid sheet faces`);
  const topo = buildCanonicalTopology(id, pieces, tol);
  const usedEdges = new Set<number>();
  const usedVerts = new Set<number>();
  const usedNames = new Set<string>();
  const nameCounts = new Map<string, number>();
  const uniqueFaceName = (base: string): string => {
    let n = (nameCounts.get(base) ?? 0) + 1;
    let candidate = n === 1 ? base : `${base}#${n}`;
    while (usedNames.has(candidate)) {
      n++;
      candidate = `${base}#${n}`;
    }
    nameCounts.set(base, n);
    usedNames.add(candidate);
    return candidate;
  };
  const edgeSurfGap = new Map<number, number>();
  const refinedEdgeCurves = new Map<number, Curve>();
  const faces: BrepFaceInput[] = pieces.map((p, pi) => {
    const rings = topo.pieceLoops[pi];
    for (const r of rings) for (const u of r) {
      usedEdges.add(u.edgeIdx);
      usedVerts.add(topo.edges[u.edgeIdx].v0);
      usedVerts.add(topo.edges[u.edgeIdx].v1);
    }
    const fitted = fitSurfaceForPiece(`${id}_s${pi}`, p.face.surf, 1, rings, topo.edges, p.origFace);
    if (p.face.surf.kind === 'nurbs') {
      const checked = new Set<number>();
      for (const r of rings) for (const u of r) {
        if (checked.has(u.edgeIdx)) continue;
        checked.add(u.edgeIdx);
        let c = refinedEdgeCurves.get(u.edgeIdx) ?? topo.edges[u.edgeIdx].curve;
        const measureMaxD = (curve: Curve): number => {
          const [ct0, ct1] = curveDomain(curve);
          let m = 0;
          const nCheck = clamp(curve.controlPoints.length * 2, 32, 64);
          for (let s = 1; s < nCheck; s++) {
            const d = closestSurfacePointUV(fitted.surface, evaluateCurve(curve, ct0 + ((ct1 - ct0) * s) / nCheck)).dist;
            if (d > m) m = d;
          }
          return m;
        };
        let maxD = measureMaxD(c);
        // Refine NURBS trim boundary curves whose chord deviates from the host surface (e.g. G1 patch plane trim, #5317).
        if (maxD > 0.005) {
          const [ct0, ct1] = curveDomain(c);
          const nRef = 25;
          const refPts: P3[] = [];
          const p0 = topo.vertices[topo.edges[u.edgeIdx].v0].point;
          const p1 = topo.vertices[topo.edges[u.edgeIdx].v1].point;
          refPts.push(p0);
          for (let s = 1; s < nRef - 1; s++) {
            const uv = closestSurfacePointUV(fitted.surface, evaluateCurve(c, ct0 + ((ct1 - ct0) * s) / (nRef - 1)));
            refPts.push(evaluateSurface(fitted.surface, uv.u, uv.v));
          }
          refPts.push(p1);
          const refined = fitClampedCurve(refPts, topo.edges[u.edgeIdx].id, nRef);
          const refD = measureMaxD(refined);
          if (refD < maxD) {
            c = refined;
            maxD = refD;
            refinedEdgeCurves.set(u.edgeIdx, refined);
          }
        }
        const prevD = edgeSurfGap.get(u.edgeIdx) ?? 0;
        if (maxD > prevD) edgeSurfGap.set(u.edgeIdx, maxD);
      }
    }
    return buildFaceInput(
      `${id}_f${pi}`,
      uniqueFaceName(p.face.name ?? `${id}.face${pi}`),
      fitted.surface,
      fitted.sense,
      fitted.analytic,
      rings.map((r, li) => ({
        kind: li === 0 ? ('outer' as const) : ('inner' as const),
        uses: r.map(u => ({ edge: topo.edges[u.edgeIdx].id, sense: u.sense })),
      })),
    );
  });
  const vertices: BrepVertexInput[] = [...usedVerts].map(vi => topo.vertices[vi]);
  const edges: BrepEdgeInput[] = [...usedEdges].map(ei => {
    const gap = edgeSurfGap.get(ei) ?? 0;
    const baseEdgeTol = edgeSurfGap.has(ei) ? tol : topo.edges[ei].tolerance;
    // Cap speculative coarse-projection tolerance below strict cap (0.03 mm); checkBrep still verifies true exact gap.
    const edgeTol = Math.min(0.025, Math.max(baseEdgeTol, gap * 1.15));
    return {
      id: topo.edges[ei].id,
      name: topo.edges[ei].id,
      curve: refinedEdgeCurves.get(ei) ?? topo.edges[ei].curve,
      vertices: [topo.vertices[topo.edges[ei].v0].id, topo.vertices[topo.edges[ei].v1].id],
      tolerance: edgeTol,
    };
  });
  const brep = buildBrep({
    source: { family, id },
    vertices,
    edges,
    bodies: [{ id: `${id}_sheet`, kind: 'sheet', shells: partitionSheetShells(faces, id) }],
    tolerance: tol,
  });
  // Raise edge/vertex tolerance slightly if exact trimmed curves show minor numerical surface gap (< strict cap).
  const strict = checkBrep(brep, { strict: true });
  if (!strict.valid) {
    throw new BrepError('GEOMETRY', `${family}: resulting sheet failed strict B-rep check: ${strict.issues[0]}`, strict);
  }
  return brep;
}

export function normalizeBrepEdgeNames(brep: Brep): void {
  const faceName = new Map<string, string>();
  const edgeToFaces = new Map<string, string[]>();
  const loopById = indexById(brep.loops);
  const ceById = indexById(brep.coedges);
  for (const f of brep.faces) {
    faceName.set(f.id, f.name ?? f.id);
    for (const lid of f.loops) {
      const l = loopById.get(lid);
      if (!l) continue;
      for (const cid of l.coedges) {
        const ce = ceById.get(cid);
        if (!ce) continue;
        const arr = edgeToFaces.get(ce.edge);
        const fn = f.name ?? f.id;
        if (arr) arr.push(fn);
        else edgeToFaces.set(ce.edge, [fn]);
      }
    }
  }
  const seen = new Map<string, number>();
  for (const f of brep.faces) {
    if (f.name) seen.set(f.name, 1);
  }
  for (const e of brep.edges as unknown as { name?: string; id: string }[]) {
    const names = Array.from(new Set(edgeToFaces.get(e.id) ?? [])).sort();
    const base = names.length ? names.join('|') : e.id;
    let count = (seen.get(base) ?? 0) + 1;
    let candidate = count === 1 ? base : `${base}#${count}`;
    while (seen.has(candidate)) {
      count++;
      candidate = `${base}#${count}`;
    }
    seen.set(base, count);
    seen.set(candidate, 1);
    e.name = candidate;
  }
}

export { buildFaceInput };
export { Bvh3, SpatialHash3 };

/** Closest surface UV & 3D distance over the domain (delegates to cached analytic Gauss-Newton solver). */
export function closestSurfacePointUV(surface: Surface, target: Point): { u: number; v: number; dist: number } {
  const hit = closestPointOnSurface(surface, target);
  return { u: hit.u, v: hit.v, dist: hit.distance };
}

/** Shared watertight planar-polygon B-rep builder for polyhedral feature solids (#5338). */
export function createPolyhedralSolidBuilder(id: string, tol: number, padRatio = 0.2): {
  readonly vertices: { id: string; point: Point; tolerance: number }[];
  readonly edges: { id: string; curve: Curve; vertices: [string, string]; tolerance: number }[];
  readonly faces: BrepFaceInput[];
  readonly addVertex: (p: Point) => number;
  readonly getEdge: (a: number, b: number) => { edge: string; sense: 'forward' | 'reversed' };
  readonly addPolyFace: (name: string, idxs: readonly number[]) => void;
} {
  const vertices: { id: string; point: Point; tolerance: number }[] = [];
  const edges: { id: string; curve: Curve; vertices: [string, string]; tolerance: number }[] = [];
  const edgeMap = new Map<string, { id: string; v0: string; v1: string }>();
  const faces: BrepFaceInput[] = [];

  const addVertex = (p: Point): number => {
    const idx = vertices.length;
    vertices.push({ id: `${id}_v${idx}`, point: p, tolerance: tol });
    return idx;
  };

  const getEdge = (a: number, b: number): { edge: string; sense: 'forward' | 'reversed' } => {
    const va = vertices[a].id;
    const vb = vertices[b].id;
    const kFwd = `${va}>${vb}`;
    const foundFwd = edgeMap.get(kFwd);
    if (foundFwd) return { edge: foundFwd.id, sense: 'forward' };
    const kRev = `${vb}>${va}`;
    const foundRev = edgeMap.get(kRev);
    if (foundRev) return { edge: foundRev.id, sense: 'reversed' };
    const eid = `${id}_e${edges.length}`;
    edges.push({
      id: eid,
      curve: lineCurve(eid, vertices[a].point, vertices[b].point),
      vertices: [va, vb],
      tolerance: tol,
    });
    edgeMap.set(kFwd, { id: eid, v0: va, v1: vb });
    return { edge: eid, sense: 'forward' };
  };

  const addPolyFace = (name: string, idxs: readonly number[]) => {
    const pts = idxs.map(i => vertices[i].point);
    const p0 = pts[0];
    let nx = 0; let ny = 0; let nz = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      nx += (a[1] - b[1]) * (a[2] + b[2]);
      ny += (a[2] - b[2]) * (a[0] + b[0]);
      nz += (a[0] - b[0]) * (a[1] + b[1]);
    }
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen < 1e-12) return;
    const n: Point = [nx / nLen, ny / nLen, nz / nLen];

    let xAxis = dir3(pts[1], p0);
    if (len(xAxis) < 1e-12) {
      xAxis = unit(cross(Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], n));
    }
    const yAxis = unit(cross(n, xAxis));

    let minU = Infinity; let maxU = -Infinity;
    let minV = Infinity; let maxV = -Infinity;
    for (const p of pts) {
      const d = sub(p, p0);
      const u = dot(d, xAxis);
      const v = dot(d, yAxis);
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    const pad = Math.max(0.5, (maxU - minU + maxV - minV) * padRatio);
    const fid = `${id}_f${faces.length}`;
    const { surface, analytic } = buildPlaneSurface(
      `${fid}_s`,
      p0,
      xAxis,
      yAxis,
      minU - pad,
      maxU + pad,
      minV - pad,
      maxV + pad,
    );
    const uses = idxs.map((vi, k) => getEdge(vi, idxs[(k + 1) % idxs.length]));
    faces.push({
      id: fid,
      name,
      surface,
      analytic,
      sense: 'forward',
      loops: [{ kind: 'outer', uses }],
    });
  };

  return { vertices, edges, faces, addVertex, getEdge, addPolyFace };
}

/** Solve dense N×N linear system for 3D point columns `A * X = rhs`. */
export function solveLinear3D(A: number[][], rhs: readonly Point[], onSingular: () => never): Point[] {
  const solved = solveDenseLinearMulti(A, rhs, 1e-14);
  if (!solved) onSingular();
  return solved.map(row => [row[0], row[1], row[2]] as Point);
}

/** Piegl & Tiller global clamped B-spline interpolation of 3D points at given parameters. */
export function fitSplinePoles3D(
  pts: readonly Point[],
  params: readonly number[],
  degree: number,
  onSingular: () => never,
): { degree: number; knots: number[]; poles: Point[] } {
  const n = pts.length;
  const p = Math.min(degree, n - 1);
  if (p <= 1) {
    return { degree: 1, knots: [0, ...params, 1], poles: pts.map(q => [q[0], q[1], q[2]] as Point) };
  }
  const knots = averagedKnots(params, p);
  const A = params.map(u => evalBsplineBasisRow(u, p, knots, n));
  const poles = solveLinear3D(A, pts, onSingular);
  poles[0] = [pts[0][0], pts[0][1], pts[0][2]];
  poles[n - 1] = [pts[n - 1][0], pts[n - 1][1], pts[n - 1][2]];
  return { degree: p, knots, poles };
}

/** Construct and validate a NURBS curve from a grid row/column of control points. */
export function isoCurveFromGrid(
  id: string,
  degree: number,
  knots: readonly number[],
  poles: readonly Point[],
  weights?: readonly number[],
): Curve {
  const c: Curve = {
    kind: 'curve',
    id,
    degree,
    knots: [...knots],
    controlPoints: poles.map(p => [p[0], p[1], p[2]] as Point),
    weights: weights ? [...weights] : poles.map(() => 1),
  };
  validateCurve(c);
  return c;
}

/** Collect `{ face, surface, edgeForward }` uses indexed by `edge.id` across a B-rep. */
export function collectFaceUsesByEdge(
  brep: Brep,
  label: string,
): Map<string, { face: BrepFace; surface: Surface; edgeForward: boolean }[]> {
  const loopById = indexById(brep.loops);
  const ceById = indexById(brep.coedges);
  const map = new Map<string, { face: BrepFace; surface: Surface; edgeForward: boolean }[]>();
  for (const face of brep.faces) {
    const surf = surfaceOfFace(face, label);
    for (const lid of face.loops) {
      const loop = loopById.get(lid);
      if (!loop) continue;
      for (const cid of loop.coedges) {
        const ce = ceById.get(cid);
        if (!ce) continue;
        const entry = { face, surface: surf, edgeForward: ce.sense === 'forward' };
        const list = map.get(ce.edge);
        if (list) list.push(entry);
        else map.set(ce.edge, [entry]);
      }
    }
  }
  return map;
}
