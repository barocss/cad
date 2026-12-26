import { CadNurbsLimits, CadNumericPolicy } from '../numeric-policy.js';
import { basis, validateCurve, validateSurface } from './math.js';
import { evaluateCurveD1, surfaceD1Evaluator } from './derivatives.js';
import type { Curve, Surface, Point } from '../types.js';
import { hasExactOwnFields, isOwnRecord, ownSnapshot } from './own-data.js';
import { KernelError } from './barocss-error.js';

import { isFiniteNum, makeCheckedArithmetic } from './kernel-ssot-utils.js';

export const NativeSecondDerivativeDiagnosticCode = Object.freeze({ INPUT: 'INPUT', CONTINUITY: 'CONTINUITY', ARITHMETIC: 'ARITHMETIC', NATIVE: 'NATIVE' } as const);
export type NativeSecondDerivativeDiagnosticCode = typeof NativeSecondDerivativeDiagnosticCode[keyof typeof NativeSecondDerivativeDiagnosticCode];
export class NativeSecondDerivativeError extends KernelError {
  readonly code: NativeSecondDerivativeDiagnosticCode;
  constructor(code: NativeSecondDerivativeDiagnosticCode, detail: string, cause?: unknown) {
    super(('Native second derivative: ' + detail).slice(0, 1024), cause === undefined ? undefined : { cause });
    this.name = 'NativeSecondDerivativeError'; this.code = code;
  }
}
export interface CurveD2Result { point: Point; derivative: Point; secondDerivative: Point }
export interface SurfaceD2Result { point: Point; du: Point; dv: Point; duu: Point; duv: Point; dvv: Point }

const CODE = NativeSecondDerivativeDiagnosticCode;
type Homogeneous = [number, number, number, number];
type LocalBasis = ReturnType<typeof basis>;

function check(condition: boolean, code: NativeSecondDerivativeDiagnosticCode, detail: string): asserts condition {
  if (!condition) throw new NativeSecondDerivativeError(code, detail);
}
function native<T>(action: () => T, detail: string, code: NativeSecondDerivativeDiagnosticCode = CODE.NATIVE): T {
  try { return action(); } catch (cause) {
    if (cause instanceof NativeSecondDerivativeError) throw cause;
    throw new NativeSecondDerivativeError(code, detail, cause);
  }
}
const { finite, product, quotient } = makeCheckedArithmetic(detail => { throw new NativeSecondDerivativeError(CODE.ARITHMETIC, detail); });

const MAX_SNAPSHOT_ARRAY = Math.max(128, CadNurbsLimits.maxAxisPoles + CadNurbsLimits.maxDegree + 64);
const MAX_SNAPSHOT_VALUES = Math.max(32768, CadNurbsLimits.maxSurfacePoles * 6 + 4096);

/** Copy only bounded, dense, getter-free plain data before native admission. */
function snapshot(input: unknown): unknown {
  return ownSnapshot(input, false, {
    input: CODE.INPUT,
    owned: CODE.INPUT,
    budget: CODE.INPUT,
    maxValues: MAX_SNAPSHOT_VALUES,
    maxDepth: 8,
    maxString: 128,
    maxArray: MAX_SNAPSHOT_ARRAY,
    maxFields: 16,
    fail: (c, detail) => { throw new NativeSecondDerivativeError(c, detail); },
    wrap: (c, detail, cause) => { throw new NativeSecondDerivativeError(c, detail, cause); },
    isRefusal: e => e instanceof NativeSecondDerivativeError,
  });
}
function exactRecord(value: unknown, fields: string[]): Record<string, unknown> {
  check(isOwnRecord(value), CODE.INPUT, 'A native data record is required');
  check(hasExactOwnFields(value, fields), CODE.INPUT, 'Exact native data fields are required');
  return value;
}
function boundedDegree(value: unknown): void {
  const { minDegree, maxDegree } = CadNurbsLimits;
  check(typeof value === 'number' && Number.isInteger(value) && value >= minDegree && value <= maxDegree,
    CODE.INPUT, `Degree must be an integer in ${minDegree}..${maxDegree}`);
}
function boundedArray(value: unknown, minimum: number, maximum: number, label = 'array'): asserts value is unknown[] {
  check(Array.isArray(value) && value.length >= minimum && value.length <= maximum,
    CODE.INPUT, `Native ${label} size must be in ${minimum}..${maximum}`);
}
function boundedNumbers(value: unknown, limit = 10000, what = 'knots'): void {
  check(Array.isArray(value) && value.every(number => typeof number === 'number' && Math.abs(number) <= limit),
    CODE.INPUT, `Original ${what} must be finite and within ${limit}`);
}
/** Coordinates use the geometry range (CadNumericPolicy); knots and parameters stay within 10000. */
const coordinates = (value: unknown) => boundedNumbers(value, CadNumericPolicy.geometryCoordinateAbs, 'coordinates (mm)');
function admittedCurve(input: Curve): Curve {
  const { minPoles, maxCurvePoles } = CadNurbsLimits;
  const data = exactRecord(snapshot(input), ['kind', 'id', 'degree', 'knots', 'controlPoints', 'weights']);
  boundedDegree(data.degree);
  boundedArray(data.controlPoints, minPoles, maxCurvePoles, 'curve controlPoints');
  for (const point of data.controlPoints) coordinates(point);
  boundedNumbers(data.knots);
  const curve = data as unknown as Curve;
  native(() => validateCurve(curve), 'Native Curve validation failed');
  return curve;
}
function admittedSurface(input: Surface): Surface {
  const { minPoles, maxAxisPoles, maxSurfacePoles } = CadNurbsLimits;
  const data = exactRecord(snapshot(input), ['kind', 'id', 'degreeU', 'degreeV', 'knotsU', 'knotsV', 'controlPoints', 'weights']);
  boundedDegree(data.degreeU); boundedDegree(data.degreeV);
  boundedArray(data.controlPoints, minPoles, maxAxisPoles, 'surface U controlPoints');
  for (const row of data.controlPoints) {
    boundedArray(row, minPoles, maxAxisPoles, 'surface V controlPoints');
    for (const point of row) coordinates(point);
  }
  const firstRow = data.controlPoints[0] as unknown[];
  check(data.controlPoints.length * firstRow.length <= maxSurfacePoles,
    CODE.INPUT, `Surface must have at most ${maxSurfacePoles} control points`);
  boundedNumbers(data.knotsU); boundedNumbers(data.knotsV);
  const surface = data as unknown as Surface;
  native(() => validateSurface(surface), 'Native Surface validation failed');
  return surface;
}
function admitParameter(knots: number[], degree: number, count: number, parameter: number): void {
  const left = knots[degree], right = knots[count];
  check(isFiniteNum(parameter) && Math.abs(parameter) <= 10000
    && parameter >= left && parameter <= right, CODE.INPUT, 'Parameter must be inside the closed original knot domain and within 10000');
  if (parameter > left && parameter < right) {
    const multiplicity = knots.reduce((count, knot) => count + (knot === parameter ? 1 : 0), 0);
    check(multiplicity === 0 || degree - multiplicity >= 2, CODE.CONTINUITY,
      'Second derivatives require C2 continuity at an exact interior knot');
  }
}

/** Reuse the native basis on trimmed knots, including degree zero. */
function derivativeBasis(
  knots: number[],
  degree: number,
  count: number,
  parameter: number,
  order: number,
  preTrimmed?: number[],
): LocalBasis | null {
  if (order > degree) return null;
  const trimmed = preTrimmed ?? (order === 0 ? knots : knots.slice(order, knots.length - order));
  const reducedDegree = degree - order;
  const local = native(() => basis(trimmed, reducedDegree, count - order, parameter), 'Native basis evaluation failed');
  const span = local.start + reducedDegree;
  const scale = Math.max(1, Math.abs(trimmed[reducedDegree]), Math.abs(trimmed[count - order]));
  // Check the distances used by the unchanged stabilized basis arithmetic.
  for (let level = 1; level <= reducedDegree; level++) {
    quotient(finite(parameter - trimmed[span + 1 - level]), scale);
    quotient(finite(trimmed[span + level] - parameter), scale);
  }
  for (let index = 0; index < local.values.length; index++) {
    const value = local.values[index], pole = local.start + index;
    finite(value);
    check(value !== 0 || !(parameter > trimmed[pole] && parameter < trimmed[pole + reducedDegree + 1]),
      CODE.ARITHMETIC, 'An active basis value is not representable');
  }
  return local;
}
function zero(): Homogeneous { return [0, 0, 0, 0]; }
function homogeneous(point: Point, weight: number): Homogeneous {
  return [product(weight, point[0]), product(weight, point[1]), product(weight, point[2]), weight];
}
function difference(high: Homogeneous, low: Homogeneous, degree: number, distance: number): Homogeneous {
  const f0 = quotient(product(degree, finite(high[0] - low[0])), distance);
  const f1 = quotient(product(degree, finite(high[1] - low[1])), distance);
  const f2 = quotient(product(degree, finite(high[2] - low[2])), distance);
  const f3 = quotient(product(degree, finite(high[3] - low[3])), distance);
  return [f0, f1, f2, f3];
}
function accumulate(sum: Homogeneous, coefficient: Homogeneous, factor: number): void {
  for (let axis = 0; axis < 4; axis++) sum[axis] = finite(sum[axis] + product(factor, coefficient[axis]));
}
function curveCoefficients(curve: Curve): (order: number, index: number, active?: boolean) => Homogeneous {
  const stride = curve.controlPoints.length + 1;
  const cache = new Array<Homogeneous | undefined>(3 * stride);
  const get = (order: number, index: number, active = false): Homogeneous => {
    const slot = order * stride + index;
    const saved = cache[slot];
    if (saved !== undefined) return saved;
    let value: Homogeneous;
    if (order === 0) value = homogeneous(curve.controlPoints[index], curve.weights[index]);
    else {
      const left = curve.knots[index + order], right = curve.knots[index + curve.degree + 1];
      const distance = finite(right - left);
      if (distance === 0) {
        // Equal support endpoints prove that this derivative basis is identically zero.
        check(!active && left === right, CODE.ARITHMETIC, 'An active derivative control span has zero support');
        value = zero();
      } else value = difference(get(order - 1, index + 1), get(order - 1, index), curve.degree - order + 1, distance);
    }
    cache[slot] = value;
    return value;
  };
  return get;
}
function curveSum(local: LocalBasis | null, order: number, get: ReturnType<typeof curveCoefficients>): Homogeneous {
  const sum = zero();
  if (local) for (let index = 0; index < local.values.length; index++) {
    const factor = local.values[index];
    if (factor !== 0) accumulate(sum, get(order, local.start + index, true), factor);
  }
  return sum;
}
function surfaceCoefficients(surface: Surface): (orderU: number, orderV: number, row: number, column: number, active?: boolean) => Homogeneous {
  const strideU = surface.controlPoints.length + 1;
  const strideV = surface.controlPoints[0].length + 1;
  const planeStride = strideU * strideV;
  const cache = new Array<Homogeneous | undefined>(9 * planeStride);
  const get = (orderU: number, orderV: number, row: number, column: number, active = false): Homogeneous => {
    const slot = (orderU * 3 + orderV) * planeStride + row * strideV + column;
    const saved = cache[slot];
    if (saved !== undefined) return saved;
    let value: Homogeneous;
    if (orderU === 0 && orderV === 0) value = homogeneous(surface.controlPoints[row][column], surface.weights[row][column]);
    else {
      const alongU = orderU > 0, order = alongU ? orderU : orderV;
      const index = alongU ? row : column, degree = alongU ? surface.degreeU : surface.degreeV;
      const knots = alongU ? surface.knotsU : surface.knotsV;
      const left = knots[index + order], right = knots[index + degree + 1], distance = finite(right - left);
      if (distance === 0) {
        check(!active && left === right, CODE.ARITHMETIC, 'An active tensor derivative control span has zero support');
        value = zero();
      } else {
        const high = alongU ? get(orderU - 1, orderV, row + 1, column) : get(orderU, orderV - 1, row, column + 1);
        const low = alongU ? get(orderU - 1, orderV, row, column) : get(orderU, orderV - 1, row, column);
        value = difference(high, low, degree - order + 1, distance);
      }
    }
    cache[slot] = value;
    return value;
  };
  return get;
}
function surfaceSum(bu: LocalBasis | null, bv: LocalBasis | null, orderU: number, orderV: number,
  get: ReturnType<typeof surfaceCoefficients>): Homogeneous {
  const sum = zero();
  if (bu && bv) for (let i = 0; i < bu.values.length; i++) for (let j = 0; j < bv.values.length; j++) {
    const factor = product(bu.values[i], bv.values[j]);
    if (factor !== 0) accumulate(sum, get(orderU, orderV, bu.start + i, bv.start + j, true), factor);
  }
  return sum;
}
function secondPartial(second: Homogeneous, firstWeight: number, otherWeight: number,
  first: Point, other: Point, point: Point, weight: number): Point {
  check(weight > 0, CODE.ARITHMETIC, 'The homogeneous weight must be positive');
  const p0 = quotient(finite(finite(finite(second[0] - product(firstWeight, other[0])) - product(otherWeight, first[0])) - product(second[3], point[0])), weight);
  const p1 = quotient(finite(finite(finite(second[1] - product(firstWeight, other[1])) - product(otherWeight, first[1])) - product(second[3], point[1])), weight);
  const p2 = quotient(finite(finite(finite(second[2] - product(firstWeight, other[2])) - product(otherWeight, first[2])) - product(second[3], point[2])), weight);
  return [p0, p1, p2];
}
function copyPoint(point: Point): Point { return [point[0], point[1], point[2]]; }

function buildSurfaceD2Closure(surface: Surface): (u: number, v: number) => SurfaceD2Result {
  const countU = surface.controlPoints.length, countV = surface.controlPoints[0].length;
  const get = surfaceCoefficients(surface), d1Of = surfaceD1Evaluator(surface);
  const trimmedU: (number[] | undefined)[] = [
    surface.knotsU,
    1 <= surface.degreeU ? surface.knotsU.slice(1, surface.knotsU.length - 1) : undefined,
    2 <= surface.degreeU ? surface.knotsU.slice(2, surface.knotsU.length - 2) : undefined,
  ];
  const trimmedV: (number[] | undefined)[] = [
    surface.knotsV,
    1 <= surface.degreeV ? surface.knotsV.slice(1, surface.knotsV.length - 1) : undefined,
    2 <= surface.degreeV ? surface.knotsV.slice(2, surface.knotsV.length - 2) : undefined,
  ];
  return (u, v) => {
    admitParameter(surface.knotsU, surface.degreeU, countU, u);
    admitParameter(surface.knotsV, surface.degreeV, countV, v);
    const d1 = native(() => d1Of(u, v), 'Native Surface D1 evaluation failed');
    const bu0 = derivativeBasis(surface.knotsU, surface.degreeU, countU, u, 0, trimmedU[0]);
    const bu1 = derivativeBasis(surface.knotsU, surface.degreeU, countU, u, 1, trimmedU[1]);
    const bu2 = derivativeBasis(surface.knotsU, surface.degreeU, countU, u, 2, trimmedU[2]);
    const bv0 = derivativeBasis(surface.knotsV, surface.degreeV, countV, v, 0, trimmedV[0]);
    const bv1 = derivativeBasis(surface.knotsV, surface.degreeV, countV, v, 1, trimmedV[1]);
    const bv2 = derivativeBasis(surface.knotsV, surface.degreeV, countV, v, 2, trimmedV[2]);
    const h = surfaceSum(bu0, bv0, 0, 0, get);
    const hu = surfaceSum(bu1, bv0, 1, 0, get), hv = surfaceSum(bu0, bv1, 0, 1, get);
    const huu = surfaceSum(bu2, bv0, 2, 0, get), huv = surfaceSum(bu1, bv1, 1, 1, get);
    const hvv = surfaceSum(bu0, bv2, 0, 2, get);
    return { point: copyPoint(d1.point), du: copyPoint(d1.du), dv: copyPoint(d1.dv),
      duu: secondPartial(huu, hu[3], hu[3], d1.du, d1.du, d1.point, h[3]),
      duv: secondPartial(huv, hu[3], hv[3], d1.du, d1.dv, d1.point, h[3]),
      dvv: secondPartial(hvv, hv[3], hv[3], d1.dv, d1.dv, d1.point, h[3]) };
  };
}

/** Analytic second derivative in original knot units. Endpoints use the interior span. */
export function evaluateCurveD2(curveInput: Curve, parameter: number): CurveD2Result {
  const curve = admittedCurve(curveInput), count = curve.controlPoints.length;
  admitParameter(curve.knots, curve.degree, count, parameter);
  const d1 = native(() => evaluateCurveD1(curve, parameter), 'Native Curve D1 evaluation failed');
  const get = curveCoefficients(curve);
  const locals = [0, 1, 2].map(order => derivativeBasis(curve.knots, curve.degree, count, parameter, order));
  const h = curveSum(locals[0], 0, get), first = curveSum(locals[1], 1, get), second = curveSum(locals[2], 2, get);
  return { point: copyPoint(d1.point), derivative: copyPoint(d1.derivative),
    secondDerivative: secondPartial(second, first[3], first[3], d1.derivative, d1.derivative, d1.point, h[3]) };
}

/** Analytic tensor partials in original U/V knot units. Zero tangents remain valid. */
export function evaluateSurfaceD2(surfaceInput: Surface, u: number, v: number): SurfaceD2Result {
  return surfaceD2Evaluator(surfaceInput)(u, v);
}
/**
 * `evaluateSurfaceD2` for one surface, admitted once (its snapshot and validation): each call admits only its
 * parameters, the same arithmetic bit for bit (K8, D185: a point's foot asks for second derivatives some 12 times).
 */
export function surfaceD2Evaluator(surfaceInput: Surface): (u: number, v: number) => SurfaceD2Result {
  return buildSurfaceD2Closure(admittedSurface(surfaceInput));
}

/**
 * Internal fast-path D2 evaluator for kernel-owned `Surface` records already validated by `validateSurface`
 * (e.g. `checkBrepEdgesContinuityBatch` in `surface-diagnostics.ts`), avoiding redundant `ownSnapshot` cloning (#5155).
 */
export function trustedSurfaceD2Evaluator(surface: Surface): (u: number, v: number) => SurfaceD2Result {
  return buildSurfaceD2Closure(surface);
}
