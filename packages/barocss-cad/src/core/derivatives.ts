import { validateCurve, validateSurface } from './math.js';
import { KernelError } from './barocss-error.js';
import type { Curve, Point, Surface } from '../types.js';

export interface CurveD1Result { point: Point; derivative: Point }
export interface SurfaceD1Result { point: Point; du: Point; dv: Point }

function finite(value: number): number {
  if (!Number.isFinite(value)) throw new KernelError('Derivative arithmetic exceeded the finite range', { code: 'NUMERICAL' });
  return value;
}

// Preallocated scratch buffers for zero-allocation NURBS basisD1 evaluation (#6487).
let _d1ValuesU = new Float64Array(16);
let _d1DerivsU = new Float64Array(16);
let _d1UOwner: object | null = null;
let _d1LowerU = new Float64Array(16);
let _d1DlU = new Float64Array(16);
let _d1DrU = new Float64Array(16);

let _d1ValuesV = new Float64Array(16);
let _d1DerivsV = new Float64Array(16);
let _d1LowerV = new Float64Array(16);
let _d1DlV = new Float64Array(16);
let _d1DrV = new Float64Array(16);

function ensureD1Cap(degree: number): void {
  const need = degree + 1;
  if (_d1ValuesU.length < need) {
    let cap = _d1ValuesU.length;
    while (cap < need) cap *= 2;
    _d1ValuesU = new Float64Array(cap);
    _d1DerivsU = new Float64Array(cap);
    _d1LowerU = new Float64Array(cap);
    _d1DlU = new Float64Array(cap);
    _d1DrU = new Float64Array(cap);
    _d1ValuesV = new Float64Array(cap);
    _d1DerivsV = new Float64Array(cap);
    _d1LowerV = new Float64Array(cap);
    _d1DlV = new Float64Array(cap);
    _d1DrV = new Float64Array(cap);
  }
}

/** Local basis and analytic derivatives in ORIGINAL knot units into caller-owned TypedArrays (bit-identical IEEE-754 order). */
function basisD1Into(
  knots: ArrayLike<number>,
  degree: number,
  count: number,
  parameter: number,
  left: number,
  right: number,
  scale: number,
  hintSpan: number,
  values: Float64Array,
  derivatives: Float64Array,
  lower: Float64Array,
  dl: Float64Array,
  dr: Float64Array,
): number {
  if (!Number.isFinite(parameter) || parameter < left || parameter > right) {
    throw new KernelError('Parameter is outside the knot domain', { code: 'INPUT' });
  }
  let span = count - 1;
  if (parameter !== right) {
    if (hintSpan >= degree && hintSpan < count && knots[hintSpan] <= parameter && parameter < knots[hintSpan + 1]) {
      span = hintSpan;
    } else {
      let low = degree, high = count;
      while (high - low > 1) {
        const mid = (low + high) >> 1;
        if (knots[mid] <= parameter) low = mid;
        else high = mid;
      }
      span = low;
    }
    if (parameter > left && knots[span] === parameter && knots[span - degree + 1] === parameter) {
      throw new KernelError('First derivative is not defined at an exact C0 interior knot', { code: 'DERIVATIVE' });
    }
  }

  values[0] = 1;
  lower[0] = 1;
  for (let level = 1; level <= degree; level++) {
    if (level === degree) {
      for (let i = 0; i < level; i++) lower[i] = values[i];
    }
    const kl = knots[span + 1 - level];
    const dLeftRaw = parameter - kl;
    const dLeft = finite(Number.isFinite(dLeftRaw) ? dLeftRaw / scale : parameter / scale - kl / scale);
    if (parameter !== kl && dLeft === 0) throw new KernelError('Derivative knot distance is not representable', { code: 'NUMERICAL' });
    dl[level] = dLeft;

    const kr = knots[span + level];
    const dRightRaw = kr - parameter;
    const dRight = finite(Number.isFinite(dRightRaw) ? dRightRaw / scale : kr / scale - parameter / scale);
    if (kr !== parameter && dRight === 0) throw new KernelError('Derivative knot distance is not representable', { code: 'NUMERICAL' });
    dr[level] = dRight;

    let saved = 0;
    for (let index = 0; index < level; index++) {
      const drVal = dr[index + 1];
      const dlVal = dl[level - index];
      const denominator = finite(drVal + dlVal);
      const previous = values[index];
      const rf = denominator === 0 ? 0 : finite(drVal / denominator);
      const lf = denominator === 0 ? 0 : finite(dlVal / denominator);
      values[index] = finite(saved + rf * previous);
      saved = finite(lf * previous);
    }
    values[level] = saved;
  }

  const start = span - degree;
  for (let index = 0; index <= degree; index++) {
    const pole = start + index;
    let first = 0;
    if (index !== 0) {
      const val = lower[index - 1];
      const a = knots[pole], b = knots[pole + degree];
      if (a !== b && val !== 0) {
        const delta = b - a;
        first = finite(Number.isFinite(delta) ? degree * val / delta : (degree * val / scale) / finite(b / scale - a / scale));
      }
    }
    let second = 0;
    if (index !== degree) {
      const val = lower[index];
      const a = knots[pole + 1], b = knots[pole + degree + 1];
      if (a !== b && val !== 0) {
        const delta = b - a;
        second = finite(Number.isFinite(delta) ? degree * val / delta : (degree * val / scale) / finite(b / scale - a / scale));
      }
    }
    derivatives[index] = finite(first - second);
  }
  return start;
}

function add(sum: Point, pole: Point, factor: number) {
  finite(factor);
  for (let axis = 0; axis < 3; axis++) sum[axis] = finite(sum[axis] + finite(factor * pole[axis]));
}
function project(sum: Point, weight: number): Point {
  if (!Number.isFinite(weight) || weight <= 0) throw new KernelError('Rational denominator must be positive and finite', { code: 'NUMERICAL' });
  return [finite(sum[0] / weight), finite(sum[1] / weight), finite(sum[2] / weight)];
}
function quotient(sum: Point, weightD1: number, point: Point, weight: number): Point {
  return [quotientAxis(sum, weightD1, point, weight, 0), quotientAxis(sum, weightD1, point, weight, 1), quotientAxis(sum, weightD1, point, weight, 2)];
}
function quotientAxis(sum: Point, weightD1: number, point: Point, weight: number, axis: number): number {
  return finite(finite(sum[axis] - finite(weightD1 * point[axis])) / weight);
}

/** Endpoints use the interior span; exact C0 knots reject. Zero tangents are valid. */
export function evaluateCurveD1(curve: Curve, parameter: number): CurveD1Result {
  validateCurve(curve);
  const constant = constantAxes(curve);
  const deg = curve.degree, n = curve.controlPoints.length;
  const left = curve.knots[deg], right = curve.knots[n];
  const scale = Math.max(1, Math.abs(left), Math.abs(right));
  return curveD1WithHint(curve, parameter, constant, left, right, scale, deg);
}
/** `evaluateCurveD1` for one curve, validated once: the same arithmetic, bit for bit. */
export function curveD1Evaluator(curve: Curve): (parameter: number) => CurveD1Result {
  validateCurve(curve);
  const constant = constantAxes(curve);
  const deg = curve.degree, n = curve.controlPoints.length;
  const left = curve.knots[deg], right = curve.knots[n];
  const scale = Math.max(1, Math.abs(left), Math.abs(right));
  let hintSpan = deg;
  return parameter => {
    const res = curveD1WithHint(curve, parameter, constant, left, right, scale, hintSpan);
    hintSpan = _lastSpanU;
    return res;
  };
}
let _lastSpanU = 0;
let _lastSpanV = 0;

/** Which coordinates every pole shares (restored exactly, with no derivative). */
function constantAxes(curve: Curve): boolean[] {
  return [0, 1, 2].map(axis => curve.controlPoints.every(pole => Object.is(pole[axis], curve.controlPoints[0][axis])));
}
function curveD1WithHint(
  curve: Curve,
  parameter: number,
  constant: readonly boolean[],
  left: number,
  right: number,
  scale: number,
  hintSpan: number,
): CurveD1Result {
  const deg = curve.degree, n = curve.controlPoints.length;
  ensureD1Cap(deg);
  _d1UOwner = null;
  const start = basisD1Into(
    curve.knots, deg, n, parameter, left, right, scale, hintSpan,
    _d1ValuesU, _d1DerivsU, _d1LowerU, _d1DlU, _d1DrU,
  );
  _lastSpanU = start + deg;
  let sx = 0, sy = 0, sz = 0;
  let dx = 0, dy = 0, dz = 0;
  let weight = 0, weightD1 = 0;
  const pts = curve.controlPoints;
  const ws = curve.weights;
  for (let i = 0; i <= deg; i++) {
    const pole = start + i;
    const w = ws[pole];
    const factor = finite(_d1ValuesU[i] * w);
    const dFactor = finite(_d1DerivsU[i] * w);
    weight = finite(weight + factor);
    weightD1 = finite(weightD1 + dFactor);
    const p = pts[pole];
    sx = finite(sx + finite(factor * p[0]));
    sy = finite(sy + finite(factor * p[1]));
    sz = finite(sz + finite(factor * p[2]));
    dx = finite(dx + finite(dFactor * p[0]));
    dy = finite(dy + finite(dFactor * p[1]));
    dz = finite(dz + finite(dFactor * p[2]));
  }
  if (!Number.isFinite(weight) || weight <= 0) throw new KernelError('Rational denominator must be positive and finite', { code: 'NUMERICAL' });
  const px = finite(sx / weight), py = finite(sy / weight), pz = finite(sz / weight);
  const qx = finite(finite(dx - finite(weightD1 * px)) / weight);
  const qy = finite(finite(dy - finite(weightD1 * py)) / weight);
  const qz = finite(finite(dz - finite(weightD1 * pz)) / weight);
  const point: Point = [px, py, pz];
  const derivative: Point = [qx, qy, qz];
  for (let axis = 0; axis < 3; axis++) if (constant[axis]) { point[axis] = pts[0][axis]; derivative[axis] = 0; }
  return { point, derivative };
}

/** Original U/V partials, without normalization or a surface regularity claim. */
export function evaluateSurfaceD1(surface: Surface, u: number, v: number): SurfaceD1Result {
  validateSurface(surface);
  const constant = surfaceConstantAxes(surface);
  const du = surface.degreeU, dv = surface.degreeV;
  const nu = surface.controlPoints.length, nv = surface.controlPoints[0].length;
  const leftU = surface.knotsU[du], rightU = surface.knotsU[nu];
  const leftV = surface.knotsV[dv], rightV = surface.knotsV[nv];
  const scaleU = Math.max(1, Math.abs(leftU), Math.abs(rightU));
  const scaleV = Math.max(1, Math.abs(leftV), Math.abs(rightV));
  _d1UOwner = null;
  return surfaceD1WithHint(surface, u, v, constant, leftU, rightU, scaleU, leftV, rightV, scaleV, du, dv, false, 0);
}
/** `evaluateSurfaceD1` for one surface, validated once: the same arithmetic, bit for bit (K8, D185). */
export function surfaceD1Evaluator(surface: Surface): (u: number, v: number) => SurfaceD1Result {
  validateSurface(surface);
  const constant = surfaceConstantAxes(surface);
  const du = surface.degreeU, dv = surface.degreeV;
  const nu = surface.controlPoints.length, nv = surface.controlPoints[0].length;
  const leftU = surface.knotsU[du], rightU = surface.knotsU[nu];
  const leftV = surface.knotsV[dv], rightV = surface.knotsV[nv];
  const scaleU = Math.max(1, Math.abs(leftU), Math.abs(rightU));
  const scaleV = Math.max(1, Math.abs(leftV), Math.abs(rightV));
  let hintSpanU = du, hintSpanV = dv;
  let lastU = NaN, lastStartU = 0;
  const owner = {};
  return (u, v) => {
    const reuseU = _d1UOwner === owner && u === lastU;
    const res = surfaceD1WithHint(surface, u, v, constant, leftU, rightU, scaleU, leftV, rightV, scaleV, hintSpanU, hintSpanV, reuseU, lastStartU);
    if (!reuseU) {
      _d1UOwner = owner;
      lastU = u;
      lastStartU = _lastSpanU - du;
      hintSpanU = _lastSpanU;
    }
    hintSpanV = _lastSpanV;
    return res;
  };
}
/** Which coordinates every pole shares (restored exactly, with no derivative). */
function surfaceConstantAxes(surface: Surface): boolean[] {
  return [0, 1, 2].map(axis => { const coordinate = surface.controlPoints[0][0][axis]; return surface.controlPoints.every(row => row.every(pole => Object.is(pole[axis], coordinate))); });
}
function surfaceD1WithHint(
  surface: Surface,
  u: number,
  v: number,
  constant: readonly boolean[],
  leftU: number,
  rightU: number,
  scaleU: number,
  leftV: number,
  rightV: number,
  scaleV: number,
  hintSpanU: number,
  hintSpanV: number,
  reuseU: boolean,
  cachedStartU: number,
): SurfaceD1Result {
  const degU = surface.degreeU, degV = surface.degreeV;
  const pts = surface.controlPoints, ws = surface.weights;
  const nu = pts.length, nv = pts[0].length;
  ensureD1Cap(degU > degV ? degU : degV);
  if (!reuseU) _d1UOwner = null;
  const startU = reuseU ? cachedStartU : basisD1Into(
    surface.knotsU, degU, nu, u, leftU, rightU, scaleU, hintSpanU,
    _d1ValuesU, _d1DerivsU, _d1LowerU, _d1DlU, _d1DrU,
  );
  if (!reuseU) _lastSpanU = startU + degU;
  const startV = basisD1Into(
    surface.knotsV, degV, nv, v, leftV, rightV, scaleV, hintSpanV,
    _d1ValuesV, _d1DerivsV, _d1LowerV, _d1DlV, _d1DrV,
  );
  _lastSpanV = startV + degV;
  let sx = 0, sy = 0, sz = 0;
  let sux = 0, suy = 0, suz = 0;
  let svx = 0, svy = 0, svz = 0;
  let weight = 0, wu = 0, wv = 0;
  for (let i = 0; i <= degU; i++) {
    const row = startU + i;
    const pRow = pts[row], wRow = ws[row];
    const buVal = _d1ValuesU[i], buDer = _d1DerivsU[i];
    for (let j = 0; j <= degV; j++) {
      const col = startV + j;
      const w = wRow[col];
      const bvVal = _d1ValuesV[j], bvDer = _d1DerivsV[j];
      const f = finite(buVal * bvVal * w);
      const fu = finite(buDer * bvVal * w);
      const fv = finite(buVal * bvDer * w);
      weight = finite(weight + f);
      wu = finite(wu + fu);
      wv = finite(wv + fv);
      const p = pRow[col];
      const px = p[0], py = p[1], pz = p[2];
      sx = finite(sx + finite(f * px));
      sy = finite(sy + finite(f * py));
      sz = finite(sz + finite(f * pz));
      sux = finite(sux + finite(fu * px));
      suy = finite(suy + finite(fu * py));
      suz = finite(suz + finite(fu * pz));
      svx = finite(svx + finite(fv * px));
      svy = finite(svy + finite(fv * py));
      svz = finite(svz + finite(fv * pz));
    }
  }
  if (!Number.isFinite(weight) || weight <= 0) throw new KernelError('Rational denominator must be positive and finite', { code: 'NUMERICAL' });
  const px = finite(sx / weight), py = finite(sy / weight), pz = finite(sz / weight);
  const dux = finite(finite(sux - finite(wu * px)) / weight);
  const duy = finite(finite(suy - finite(wu * py)) / weight);
  const duz = finite(finite(suz - finite(wu * pz)) / weight);
  const dvx = finite(finite(svx - finite(wv * px)) / weight);
  const dvy = finite(finite(svy - finite(wv * py)) / weight);
  const dvz = finite(finite(svz - finite(wv * pz)) / weight);
  const point: Point = [px, py, pz];
  const du: Point = [dux, duy, duz];
  const dv: Point = [dvx, dvy, dvz];
  for (let axis = 0; axis < 3; axis++) if (constant[axis]) { const coordinate = pts[0][0][axis]; point[axis] = coordinate; du[axis] = 0; dv[axis] = 0; }
  return { point, du, dv };
}

/**
 * Nudge parameter `t` away from an exact interior knot of multiplicity >= `minMult`
 * (e.g. C0 interior knots for D1 where `minMult = degree`, or C1/C0 knots for D2 where `minMult = degree - 1`)
 * so one-sided derivatives evaluate cleanly without throwing in `basisD1`/`basisD2` (#4569, #4999).
 */
export function nudgeOffSingularInteriorKnot(
  knots: readonly number[],
  degree: number,
  t: number,
  minMult: number,
): number {
  if (degree < 1 || minMult < 1 || knots.length <= 2 * (degree + 1)) return t;
  const lo = knots[degree];
  const hi = knots[knots.length - 1 - degree];
  const span = hi - lo;
  if (!(span > 0)) return t;
  const tol = Math.max(1e-11, span * 1e-9);
  const start = degree + 1;
  const end = knots.length - 1 - degree;
  let i = start;
  while (i < end) {
    const val = knots[i];
    let j = i + 1;
    while (j < end && Math.abs(knots[j] - val) <= tol) j++;
    const mult = j - i;
    if (mult >= minMult && val > lo + tol && val < hi - tol && Math.abs(t - val) <= tol) {
      const prev = knots[i - 1];
      const next = knots[j];
      const leftW = val - prev;
      const rightW = next - val;
      const epsLeft = Math.min(span * 1e-6, leftW * 0.25);
      const epsRight = Math.min(span * 1e-6, rightW * 0.25);
      if (epsLeft > tol) return val - epsLeft;
      if (epsRight > tol) return val + epsRight;
    }
    i = j;
  }
  return t;
}
