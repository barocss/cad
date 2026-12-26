import type { Curve, CurveSample, Model, Point, Surface, SurfaceSample } from '../types.js';
import { CadNurbsLimits, CadNumericPolicy } from '../numeric-policy.js';
import { KernelError } from './barocss-error.js';

import { div3, clone3 } from './vec3.js';

export const MAX_SAMPLES = CadNurbsLimits.maxSamples;

function requireValue(condition: boolean, message: string): asserts condition {
  if (!condition) throw new KernelError(message, { code: 'INPUT' });
}

function validatePoint(point: Point): void {
  const maxCoord = CadNumericPolicy.geometryCoordinateAbs;
  requireValue(Array.isArray(point) && point.length === 3, 'A control point must have three coordinates');
  for (let axis = 0; axis < 3; axis++) {
    requireValue(Number.isFinite(point[axis]) && Math.abs(point[axis]) <= maxCoord, `Coordinates must be finite and within 1e6 mm (must not exceed ${maxCoord})`);
  }
}

function validateWeight(weight: number): void {
  const { minWeight, maxWeight } = CadNurbsLimits;
  requireValue(Number.isFinite(weight) && weight >= minWeight && weight <= maxWeight, `Weights must be in [${minWeight}, ${maxWeight}]`);
}

function validateKnots(knots: number[], degree: number, count: number): void {
  const { minDegree, maxDegree } = CadNurbsLimits;
  requireValue(Number.isInteger(degree) && degree >= minDegree && degree <= maxDegree && degree < count,
    `Degree must be in ${minDegree}..${maxDegree} and smaller than the control point count`);
  requireValue(Array.isArray(knots) && knots.length === count + degree + 1, 'Knot count must equal control point count + degree + 1');
  for (let i = 0; i < knots.length; i++) {
    requireValue(Number.isFinite(knots[i]), 'Knots must be finite');
    if (i > 0) requireValue(knots[i] >= knots[i - 1], 'Knots must be nondecreasing');
  }
  const left = knots[degree];
  const right = knots[count];
  requireValue(left < right, 'The knot domain must have positive length');
  for (let i = 0; i <= degree; i++) {
    requireValue(knots[i] === left && knots[count + i] === right, 'Knots must be open and clamped');
  }
  let repeated = 0;
  let previous = left;
  for (let i = degree + 1; i < count; i++) {
    const value = knots[i];
    requireValue(value > left && value < right, 'Endpoint multiplicity must equal degree + 1');
    repeated = value === previous ? repeated + 1 : 1;
    requireValue(repeated <= degree, 'Interior knot multiplicity must not exceed degree');
    previous = value;
  }
}

function validateId(id: string): void {
  requireValue(typeof id === 'string' && /^[A-Za-z_][A-Za-z0-9_-]*$/.test(id), 'Object ID must be a supported identifier');
}

export function validateCurve(curve: Curve): void {
  const { minPoles, maxCurvePoles } = CadNurbsLimits;
  requireValue(curve !== null && typeof curve === 'object' && curve.kind === 'curve', 'Expected a curve');
  validateId(curve.id);
  requireValue(Array.isArray(curve.controlPoints) && curve.controlPoints.length >= minPoles && curve.controlPoints.length <= maxCurvePoles,
    `Curve control point count must be in ${minPoles}..${maxCurvePoles}`);
  validateKnots(curve.knots, curve.degree, curve.controlPoints.length);
  requireValue(Array.isArray(curve.weights) && curve.weights.length === curve.controlPoints.length, 'Curve weights must match control points');
  for (let index = 0; index < curve.controlPoints.length; index++) {
    validatePoint(curve.controlPoints[index]);
    validateWeight(curve.weights[index]);
  }
}

export function validateSurface(surface: Surface): void {
  const { minPoles, maxAxisPoles, maxSurfacePoles } = CadNurbsLimits;
  requireValue(surface !== null && typeof surface === 'object' && surface.kind === 'surface', 'Expected a surface');
  validateId(surface.id);
  requireValue(Array.isArray(surface.controlPoints) && surface.controlPoints.length >= minPoles && surface.controlPoints.length <= maxAxisPoles,
    `Surface U control point count must be in ${minPoles}..${maxAxisPoles}`);
  const countU = surface.controlPoints.length;
  const firstRow = surface.controlPoints[0];
  requireValue(Array.isArray(firstRow) && firstRow.length >= minPoles && firstRow.length <= maxAxisPoles,
    `Surface V control point count must be in ${minPoles}..${maxAxisPoles}`);
  const countV = firstRow.length;
  requireValue(countU * countV <= maxSurfacePoles, `Surface must have at most ${maxSurfacePoles} control points`);
  validateKnots(surface.knotsU, surface.degreeU, countU);
  validateKnots(surface.knotsV, surface.degreeV, countV);
  requireValue(Array.isArray(surface.weights) && surface.weights.length === countU, 'Surface weight rows must match control points');
  for (let u = 0; u < countU; u++) {
    const points = surface.controlPoints[u];
    const weights = surface.weights[u];
    requireValue(Array.isArray(points) && points.length === countV, 'Surface control point grid must be rectangular');
    requireValue(Array.isArray(weights) && weights.length === countV, 'Surface weights must match control points');
    for (let v = 0; v < countV; v++) {
      validatePoint(points[v]);
      validateWeight(weights[v]);
    }
  }
}

export function validateModel(model: Model): void {
  const { maxModelObjects } = CadNurbsLimits;
  requireValue(model !== null && typeof model === 'object', 'Expected a model');
  requireValue(typeof model.name === 'string' && /^[A-Za-z_][A-Za-z0-9_-]*$/.test(model.name), 'Model name must be a supported identifier');
  requireValue(model.version === 0 && model.lengthUnit === 'mm', 'Only version 0 and mm units are supported');
  requireValue(Array.isArray(model.objects) && model.objects.length >= 1 && model.objects.length <= maxModelObjects,
    `Model object count must be in 1..${maxModelObjects}`);
  const ids = new Set<string>();
  for (const object of model.objects) {
    if (object?.kind === 'curve') validateCurve(object);
    else if (object?.kind === 'surface') validateSurface(object);
    else throw new KernelError('Only curves and surfaces are supported', { code: 'INPUT' });
    requireValue(!ids.has(object.id), 'Object IDs must be unique');
    ids.add(object.id);
  }
}

export function curveDomain(curve: Curve): [number, number] {
  validateCurve(curve);
  return [curve.knots[curve.degree], curve.knots[curve.controlPoints.length]];
}

export function surfaceDomain(surface: Surface): { u: [number, number]; v: [number, number] } {
  validateSurface(surface);
  return {
    u: [surface.knotsU[surface.degreeU], surface.knotsU[surface.controlPoints.length]],
    v: [surface.knotsV[surface.degreeV], surface.knotsV[surface.controlPoints[0].length]],
  };
}

/** Compute the local nonzero basis functions. The right endpoint uses the last span. */
export function basis(knots: number[], degree: number, count: number, parameter: number): { start: number; values: number[] } {
  const values = Array<number>(degree + 1).fill(0);
  const left = knots[degree], right = knots[count], scale = Math.max(1, Math.abs(left), Math.abs(right));
  const start = basisInto(knots, degree, count, parameter, left, right, scale, degree, values, Array<number>(degree + 1).fill(0), Array<number>(degree + 1).fill(0));
  return { start, values };
}

/** Locate the unique knot span for parameter ∈ [left, right], fast-pathing hintSpan and adjacent spans before binary search. */
export function findSpan(
  knots: ArrayLike<number>, degree: number, count: number, parameter: number, right: number, hintSpan: number,
): number {
  if (parameter === right) return count - 1;
  if (hintSpan >= degree && hintSpan < count) {
    if (knots[hintSpan] <= parameter) {
      if (parameter < knots[hintSpan + 1]) return hintSpan;
      const next = hintSpan + 1;
      if (next < count && knots[next] <= parameter && parameter < knots[next + 1]) return next;
    } else {
      const prev = hintSpan - 1;
      if (prev >= degree && knots[prev] <= parameter && parameter < knots[hintSpan]) return prev;
    }
  }
  let low = degree;
  let high = count;
  while (high - low > 1) {
    const mid = (low + high) >> 1;
    if (knots[mid] <= parameter) low = mid;
    else high = mid;
  }
  return low;
}

/**
 * basis() into caller-owned buffers (length degree + 1); returns the first pole index. (The hottest function under
 * tessellation and mass quadrature, K13/D243: nothing cleared — every entry read is written first, values[0] here, the
 * distances at their level and values[index] at an earlier one — and the same arithmetic in the same order.)
 */
function basisInto(
  knots: ArrayLike<number>, degree: number, count: number, parameter: number,
  left: number, right: number, scale: number, hintSpan: number,
  values: Float64Array | number[], distancesLeft: Float64Array | number[], distancesRight: Float64Array | number[],
): number {
  if (!(Number.isFinite(parameter) && parameter >= left && parameter <= right)) {
    throw new KernelError('Parameter is outside the knot domain', { code: 'INPUT' });
  }
  const span = findSpan(knots, degree, count, parameter, right, hintSpan);
  if (degree === 1) {
    const kl = knots[span], kr = knots[span + 1];
    let dl: number, dr: number;
    if (scale === 1) {
      dl = parameter - kl; dr = kr - parameter;
    } else if (Number.isFinite(kr - kl)) {
      dl = (parameter - kl) / scale; dr = (kr - parameter) / scale;
    } else {
      const a = parameter - kl, b = kr - parameter;
      dl = Number.isFinite(a) ? a / scale : parameter / scale - kl / scale;
      dr = Number.isFinite(b) ? b / scale : kr / scale - parameter / scale;
    }
    const den = dr + dl;
    const v0 = den === 0 ? 0 : dr / den;
    const v1 = den === 0 ? 0 : dl / den;
    if (!(Number.isFinite(v0) && Number.isFinite(v1))) throw new KernelError('Knot arithmetic exceeded the finite range', { code: 'NUMERICAL' });
    values[0] = v0;
    values[1] = v1;
    return span - 1;
  }
  if (degree === 2) {
    const kl1 = knots[span], kr1 = knots[span + 1], kl2 = knots[span - 1], kr2 = knots[span + 2];
    let dl1: number, dr1: number, dl2: number, dr2: number;
    if (scale === 1) {
      dl1 = parameter - kl1; dr1 = kr1 - parameter;
      dl2 = parameter - kl2; dr2 = kr2 - parameter;
    } else if (Number.isFinite(kr2 - kl2)) {
      dl1 = (parameter - kl1) / scale; dr1 = (kr1 - parameter) / scale;
      dl2 = (parameter - kl2) / scale; dr2 = (kr2 - parameter) / scale;
    } else {
      const a1 = parameter - kl1, b1 = kr1 - parameter, a2 = parameter - kl2, b2 = kr2 - parameter;
      dl1 = Number.isFinite(a1) ? a1 / scale : parameter / scale - kl1 / scale;
      dr1 = Number.isFinite(b1) ? b1 / scale : kr1 / scale - parameter / scale;
      dl2 = Number.isFinite(a2) ? a2 / scale : parameter / scale - kl2 / scale;
      dr2 = Number.isFinite(b2) ? b2 / scale : kr2 / scale - parameter / scale;
    }
    const den1 = dr1 + dl1;
    const n0 = den1 === 0 ? 0 : dr1 / den1;
    const n1 = den1 === 0 ? 0 : dl1 / den1;
    const den20 = dr1 + dl2;
    const v0 = (den20 === 0 ? 0 : dr1 / den20) * n0;
    const s0 = (den20 === 0 ? 0 : dl2 / den20) * n0;
    const den21 = dr2 + dl1;
    const v1 = s0 + (den21 === 0 ? 0 : dr2 / den21) * n1;
    const v2 = (den21 === 0 ? 0 : dl1 / den21) * n1;
    if (!(Number.isFinite(v0) && Number.isFinite(v1) && Number.isFinite(v2))) throw new KernelError('Knot arithmetic exceeded the finite range', { code: 'NUMERICAL' });
    values[0] = v0;
    values[1] = v1;
    values[2] = v2;
    return span - 2;
  }
  if (degree === 3) {
    const kl1 = knots[span], kr1 = knots[span + 1];
    const kl2 = knots[span - 1], kr2 = knots[span + 2];
    const kl3 = knots[span - 2], kr3 = knots[span + 3];
    let dl1: number, dr1: number, dl2: number, dr2: number, dl3: number, dr3: number;
    if (scale === 1) {
      dl1 = parameter - kl1; dr1 = kr1 - parameter;
      dl2 = parameter - kl2; dr2 = kr2 - parameter;
      dl3 = parameter - kl3; dr3 = kr3 - parameter;
    } else if (Number.isFinite(kr3 - kl3)) {
      dl1 = (parameter - kl1) / scale; dr1 = (kr1 - parameter) / scale;
      dl2 = (parameter - kl2) / scale; dr2 = (kr2 - parameter) / scale;
      dl3 = (parameter - kl3) / scale; dr3 = (kr3 - parameter) / scale;
    } else {
      const a1 = parameter - kl1, b1 = kr1 - parameter, a2 = parameter - kl2, b2 = kr2 - parameter, a3 = parameter - kl3, b3 = kr3 - parameter;
      dl1 = Number.isFinite(a1) ? a1 / scale : parameter / scale - kl1 / scale;
      dr1 = Number.isFinite(b1) ? b1 / scale : kr1 / scale - parameter / scale;
      dl2 = Number.isFinite(a2) ? a2 / scale : parameter / scale - kl2 / scale;
      dr2 = Number.isFinite(b2) ? b2 / scale : kr2 / scale - parameter / scale;
      dl3 = Number.isFinite(a3) ? a3 / scale : parameter / scale - kl3 / scale;
      dr3 = Number.isFinite(b3) ? b3 / scale : kr3 / scale - parameter / scale;
    }
    const den1 = dr1 + dl1;
    const n10 = den1 === 0 ? 0 : dr1 / den1;
    const n11 = den1 === 0 ? 0 : dl1 / den1;
    const den20 = dr1 + dl2;
    const n20 = (den20 === 0 ? 0 : dr1 / den20) * n10;
    const s20 = (den20 === 0 ? 0 : dl2 / den20) * n10;
    const den21 = dr2 + dl1;
    const n21 = s20 + (den21 === 0 ? 0 : dr2 / den21) * n11;
    const n22 = (den21 === 0 ? 0 : dl1 / den21) * n11;
    const den30 = dr1 + dl3;
    const v0 = (den30 === 0 ? 0 : dr1 / den30) * n20;
    const s30 = (den30 === 0 ? 0 : dl3 / den30) * n20;
    const den31 = dr2 + dl2;
    const v1 = s30 + (den31 === 0 ? 0 : dr2 / den31) * n21;
    const s31 = (den31 === 0 ? 0 : dl2 / den31) * n21;
    const den32 = dr3 + dl1;
    const v2 = s31 + (den32 === 0 ? 0 : dr3 / den32) * n22;
    const v3 = (den32 === 0 ? 0 : dl1 / den32) * n22;
    if (!(Number.isFinite(v0) && Number.isFinite(v1) && Number.isFinite(v2) && Number.isFinite(v3))) throw new KernelError('Knot arithmetic exceeded the finite range', { code: 'NUMERICAL' });
    values[0] = v0;
    values[1] = v1;
    values[2] = v2;
    values[3] = v3;
    return span - 3;
  }
  values[0] = 1;
  for (let level = 1; level <= degree; level++) {
    const kl = knots[span + 1 - level], kr = knots[span + level], a = parameter - kl, b = kr - parameter;
    if (scale === 1) {
      distancesLeft[level] = a;
      distancesRight[level] = b;
    } else {
      distancesLeft[level] = Number.isFinite(a) ? a / scale : parameter / scale - kl / scale;
      distancesRight[level] = Number.isFinite(b) ? b / scale : kr / scale - parameter / scale;
    }
    let saved = 0;
    for (let index = 0; index < level; index++) {
      const r = distancesRight[index + 1], l = distancesLeft[level - index], denominator = r + l, previousValue = values[index];
      const rightFraction = denominator === 0 ? 0 : r / denominator, leftFraction = denominator === 0 ? 0 : l / denominator;
      values[index] = saved + rightFraction * previousValue;
      saved = leftFraction * previousValue;
    }
    values[level] = saved;
  }
  for (let i = 0; i <= degree; i++) if (!Number.isFinite(values[i])) throw new KernelError('Knot arithmetic exceeded the finite range', { code: 'NUMERICAL' });
  return span - degree;
}

/**
 * Basis values and first derivatives into caller-owned buffers (length degree + 1); returns the first pole index,
 * or -1 if parameter lands on an exact C0 interior knot or derivative arithmetic exceeds the finite range.
 */
function basisD1Into(
  knots: ArrayLike<number>, degree: number, count: number, parameter: number,
  left: number, right: number, scale: number, hintSpan: number,
  values: Float64Array, derivs: Float64Array,
  lower: Float64Array, distancesLeft: Float64Array, distancesRight: Float64Array,
): number {
  if (!(Number.isFinite(parameter) && parameter >= left && parameter <= right)) {
    throw new KernelError('Parameter is outside the knot domain', { code: 'INPUT' });
  }
  const span = findSpan(knots, degree, count, parameter, right, hintSpan);
  if (parameter !== right && parameter > left && knots[span] === parameter && knots[span - degree + 1] === parameter) {
    return -1;
  }
  if (degree === 1) {
    const kl = knots[span], kr = knots[span + 1], a = parameter - kl, b = kr - parameter;
    const dl = scale === 1 ? a : (Number.isFinite(a) ? a / scale : parameter / scale - kl / scale);
    const dr = scale === 1 ? b : (Number.isFinite(b) ? b / scale : kr / scale - parameter / scale);
    const den = dr + dl;
    const v0 = den === 0 ? 0 : dr / den;
    const v1 = den === 0 ? 0 : dl / den;
    if (!(Number.isFinite(v0) && Number.isFinite(v1))) throw new KernelError('Knot arithmetic exceeded the finite range', { code: 'NUMERICAL' });
    const delta = kr - kl;
    const t0 = delta === 0 ? 0 : (Number.isFinite(delta) ? 1 / delta : (1 / scale) / (kr / scale - kl / scale));
    if (!Number.isFinite(t0)) return -1;
    values[0] = v0;
    values[1] = v1;
    derivs[0] = -t0;
    derivs[1] = t0;
    return span - 1;
  }
  if (degree === 2) {
    const kl1 = knots[span], kr1 = knots[span + 1], a1 = parameter - kl1, b1 = kr1 - parameter;
    const dl1 = scale === 1 ? a1 : (Number.isFinite(a1) ? a1 / scale : parameter / scale - kl1 / scale);
    const dr1 = scale === 1 ? b1 : (Number.isFinite(b1) ? b1 / scale : kr1 / scale - parameter / scale);
    const den1 = dr1 + dl1;
    const n0 = den1 === 0 ? 0 : dr1 / den1;
    const n1 = den1 === 0 ? 0 : dl1 / den1;
    const kl2 = knots[span - 1], kr2 = knots[span + 2], a2 = parameter - kl2, b2 = kr2 - parameter;
    const dl2 = scale === 1 ? a2 : (Number.isFinite(a2) ? a2 / scale : parameter / scale - kl2 / scale);
    const dr2 = scale === 1 ? b2 : (Number.isFinite(b2) ? b2 / scale : kr2 / scale - parameter / scale);
    const den20 = dr1 + dl2;
    const v0 = (den20 === 0 ? 0 : dr1 / den20) * n0;
    const s0 = (den20 === 0 ? 0 : dl2 / den20) * n0;
    const den21 = dr2 + dl1;
    const v1 = s0 + (den21 === 0 ? 0 : dr2 / den21) * n1;
    const v2 = (den21 === 0 ? 0 : dl1 / den21) * n1;
    if (!(Number.isFinite(v0) && Number.isFinite(v1) && Number.isFinite(v2))) throw new KernelError('Knot arithmetic exceeded the finite range', { code: 'NUMERICAL' });
    const d0 = kr1 - kl2;
    const t0 = (d0 === 0 || n0 === 0) ? 0 : (Number.isFinite(d0) ? 2 * n0 / d0 : (2 * n0 / scale) / (kr1 / scale - kl2 / scale));
    const d1 = kr2 - kl1;
    const t1 = (d1 === 0 || n1 === 0) ? 0 : (Number.isFinite(d1) ? 2 * n1 / d1 : (2 * n1 / scale) / (kr2 / scale - kl1 / scale));
    const dv1 = t0 - t1;
    if (!(Number.isFinite(t0) && Number.isFinite(t1) && Number.isFinite(dv1))) return -1;
    values[0] = v0;
    values[1] = v1;
    values[2] = v2;
    derivs[0] = -t0;
    derivs[1] = dv1;
    derivs[2] = t1;
    return span - 2;
  }
  if (degree === 3) {
    const kl1 = knots[span], kr1 = knots[span + 1], a1 = parameter - kl1, b1 = kr1 - parameter;
    const dl1 = scale === 1 ? a1 : (Number.isFinite(a1) ? a1 / scale : parameter / scale - kl1 / scale);
    const dr1 = scale === 1 ? b1 : (Number.isFinite(b1) ? b1 / scale : kr1 / scale - parameter / scale);
    const den1 = dr1 + dl1;
    const n10 = den1 === 0 ? 0 : dr1 / den1;
    const n11 = den1 === 0 ? 0 : dl1 / den1;
    const kl2 = knots[span - 1], kr2 = knots[span + 2], a2 = parameter - kl2, b2 = kr2 - parameter;
    const dl2 = scale === 1 ? a2 : (Number.isFinite(a2) ? a2 / scale : parameter / scale - kl2 / scale);
    const dr2 = scale === 1 ? b2 : (Number.isFinite(b2) ? b2 / scale : kr2 / scale - parameter / scale);
    const den20 = dr1 + dl2;
    const n20 = (den20 === 0 ? 0 : dr1 / den20) * n10;
    const s20 = (den20 === 0 ? 0 : dl2 / den20) * n10;
    const den21 = dr2 + dl1;
    const n21 = s20 + (den21 === 0 ? 0 : dr2 / den21) * n11;
    const n22 = (den21 === 0 ? 0 : dl1 / den21) * n11;
    const kl3 = knots[span - 2], kr3 = knots[span + 3], a3 = parameter - kl3, b3 = kr3 - parameter;
    const dl3 = scale === 1 ? a3 : (Number.isFinite(a3) ? a3 / scale : parameter / scale - kl3 / scale);
    const dr3 = scale === 1 ? b3 : (Number.isFinite(b3) ? b3 / scale : kr3 / scale - parameter / scale);
    const den30 = dr1 + dl3;
    const v0 = (den30 === 0 ? 0 : dr1 / den30) * n20;
    const s30 = (den30 === 0 ? 0 : dl3 / den30) * n20;
    const den31 = dr2 + dl2;
    const v1 = s30 + (den31 === 0 ? 0 : dr2 / den31) * n21;
    const s31 = (den31 === 0 ? 0 : dl2 / den31) * n21;
    const den32 = dr3 + dl1;
    const v2 = s31 + (den32 === 0 ? 0 : dr3 / den32) * n22;
    const v3 = (den32 === 0 ? 0 : dl1 / den32) * n22;
    if (!(Number.isFinite(v0) && Number.isFinite(v1) && Number.isFinite(v2) && Number.isFinite(v3))) throw new KernelError('Knot arithmetic exceeded the finite range', { code: 'NUMERICAL' });
    const d0 = kr1 - kl3;
    const t0 = (d0 === 0 || n20 === 0) ? 0 : (Number.isFinite(d0) ? 3 * n20 / d0 : (3 * n20 / scale) / (kr1 / scale - kl3 / scale));
    const d1 = kr2 - kl2;
    const t1 = (d1 === 0 || n21 === 0) ? 0 : (Number.isFinite(d1) ? 3 * n21 / d1 : (3 * n21 / scale) / (kr2 / scale - kl2 / scale));
    const d2 = kr3 - kl1;
    const t2 = (d2 === 0 || n22 === 0) ? 0 : (Number.isFinite(d2) ? 3 * n22 / d2 : (3 * n22 / scale) / (kr3 / scale - kl1 / scale));
    const dv0 = 0 - t0, dv1 = t0 - t1, dv2 = t1 - t2;
    if (!(Number.isFinite(t0) && Number.isFinite(t1) && Number.isFinite(t2) && Number.isFinite(dv0) && Number.isFinite(dv1) && Number.isFinite(dv2))) return -1;
    values[0] = v0;
    values[1] = v1;
    values[2] = v2;
    values[3] = v3;
    derivs[0] = dv0;
    derivs[1] = dv1;
    derivs[2] = dv2;
    derivs[3] = t2;
    return span - 3;
  }
  values[0] = 1;
  for (let level = 1; level <= degree; level++) {
    if (level === degree) {
      for (let i = 0; i < degree; i++) lower[i] = values[i];
    }
    const kl = knots[span + 1 - level], kr = knots[span + level], a = parameter - kl, b = kr - parameter;
    if (scale === 1) {
      distancesLeft[level] = a;
      distancesRight[level] = b;
    } else {
      distancesLeft[level] = Number.isFinite(a) ? a / scale : parameter / scale - kl / scale;
      distancesRight[level] = Number.isFinite(b) ? b / scale : kr / scale - parameter / scale;
    }
    let saved = 0;
    for (let index = 0; index < level; index++) {
      const r = distancesRight[index + 1], l = distancesLeft[level - index], denominator = r + l, previousValue = values[index];
      const rightFraction = denominator === 0 ? 0 : r / denominator, leftFraction = denominator === 0 ? 0 : l / denominator;
      values[index] = saved + rightFraction * previousValue;
      saved = leftFraction * previousValue;
    }
    values[level] = saved;
  }
  for (let i = 0; i <= degree; i++) if (!Number.isFinite(values[i])) throw new KernelError('Knot arithmetic exceeded the finite range', { code: 'NUMERICAL' });
  const start = span - degree;
  let prevTerm = 0;
  for (let i = 0; i < degree; i++) {
    const val = lower[i], ka = knots[start + i + 1], kb = knots[start + i + 1 + degree];
    let term = 0;
    if (val !== 0 && ka !== kb) {
      const delta = kb - ka;
      term = Number.isFinite(delta) ? degree * val / delta : (degree * val / scale) / (kb / scale - ka / scale);
      if (!Number.isFinite(term)) return -1;
    }
    const dv = prevTerm - term;
    if (!Number.isFinite(dv)) return -1;
    derivs[i] = dv;
    prevTerm = term;
  }
  derivs[degree] = prevTerm;
  return start;
}

function project(sum: Point, weight: number): Point {
  requireValue(Number.isFinite(weight) && weight > 0, 'Rational denominator must be positive and finite');
  const point: Point = div3(sum, weight);
  requireValue(Number.isFinite(point[0]) && Number.isFinite(point[1]) && Number.isFinite(point[2]), 'Evaluated coordinates must be finite');
  return point;
}

function curvePoint(curve: Curve, parameter: number): Point {
  const local = basis(curve.knots, curve.degree, curve.controlPoints.length, parameter);
  const sum: Point = [0, 0, 0];
  let weight = 0;
  for (let index = 0; index < local.values.length; index++) {
    const pole = local.start + index;
    const factor = local.values[index] * curve.weights[pole];
    weight += factor;
    for (let axis = 0; axis < 3; axis++) sum[axis] += factor * curve.controlPoints[pole][axis];
  }
  const point = project(sum, weight);
  // Restore only a full authored coefficient invariant after existing checks.
  for (let axis = 0; axis < 3; axis++) {
    const coordinate = curve.controlPoints[0][axis];
    if (curve.controlPoints.every(pole => Object.is(pole[axis], coordinate))) point[axis] = coordinate;
  }
  return point;
}

function surfacePoint(surface: Surface, u: number, v: number): Point {
  const basisU = basis(surface.knotsU, surface.degreeU, surface.controlPoints.length, u);
  const basisV = basis(surface.knotsV, surface.degreeV, surface.controlPoints[0].length, v);
  const sum: Point = [0, 0, 0];
  let weight = 0;
  for (let i = 0; i < basisU.values.length; i++) {
    for (let j = 0; j < basisV.values.length; j++) {
      const row = basisU.start + i;
      const column = basisV.start + j;
      const factor = basisU.values[i] * basisV.values[j] * surface.weights[row][column];
      weight += factor;
      for (let axis = 0; axis < 3; axis++) sum[axis] += factor * surface.controlPoints[row][column][axis];
    }
  }
  const point = project(sum, weight);
  for (let axis = 0; axis < 3; axis++) {
    const coordinate = surface.controlPoints[0][0][axis];
    if (surface.controlPoints.every(row => row.every(pole => Object.is(pole[axis], coordinate)))) point[axis] = coordinate;
  }
  return point;
}

export function evaluateCurve(curve: Curve, parameter: number): Point {
  validateCurve(curve);
  return curvePoint(curve, parameter);
}

/** Evaluate a curve at the midpoint of its knot domain. */
export function curveMidpoint(curve: Curve): Point {
  const [t0, t1] = curveDomain(curve);
  return evaluateCurve(curve, 0.5 * (t0 + t1));
}

/** Evaluate a curve at both endpoints of its knot domain `[p0, p1]`. */
export function curveEndpoints(curve: Curve): [Point, Point] {
  const [t0, t1] = curveDomain(curve);
  const ev = curveEvaluator(curve);
  return [ev(t0), ev(t1)];
}

/** Construct a NURBS `Curve` record (defaults `weights` to all `1`s when omitted). */
export function makeCurve(
  id: string,
  degree: number,
  knots: number[],
  controlPoints: Point[],
  weights: number[] = controlPoints.map(() => 1),
): Curve {
  return { kind: 'curve', id, degree, knots, controlPoints, weights };
}

/** Construct a NURBS `Surface` record (defaults `weights` to all `1`s when omitted). */
export function makeSurface(
  id: string,
  degreeU: number,
  degreeV: number,
  knotsU: number[],
  knotsV: number[],
  controlPoints: Point[][],
  weights: number[][] = controlPoints.map(row => row.map(() => 1)),
): Surface {
  return { kind: 'surface', id, degreeU, degreeV, knotsU, knotsV, controlPoints, weights };
}

/** Construct a degree-(1,1) clamped bilinear NURBS surface from 4 corner points. */
export const bilinearSurface = (id: string, p00: Point, p01: Point, p10: Point, p11: Point): Surface => ({
  kind: 'surface',
  id,
  degreeU: 1,
  degreeV: 1,
  knotsU: [0, 0, 1, 1],
  knotsV: [0, 0, 1, 1],
  controlPoints: [[p00, p01], [p10, p11]],
  weights: [[1, 1], [1, 1]],
});

export function evaluateSurface(surface: Surface, u: number, v: number): Point {
  validateSurface(surface);
  return surfacePoint(surface, u, v);
}

/** An evaluator for one curve, validated once (the same points as evaluateCurve). */
export function curveEvaluator(curve: Curve): (t: number) => Point {
  validateCurve(curve);
  const P = curve.controlPoints, W = curve.weights, p = curve.degree, n = P.length;
  const knots = new Float64Array(curve.knots);
  const left = knots[p], right = knots[n], scale = Math.max(1, Math.abs(left), Math.abs(right));
  const pw = new Float64Array(n * 4);
  let rational = false;
  const k0 = P[0][0], k1 = P[0][1], k2 = P[0][2];
  let c0 = true, c1 = true, c2 = true;
  for (let i = 0; i < n; i++) {
    const o = i * 4, pole = P[i], w = W[i];
    if (w !== 1) rational = true;
    pw[o] = w; pw[o + 1] = pole[0]; pw[o + 2] = pole[1]; pw[o + 3] = pole[2];
    if (c0 && !Object.is(pole[0], k0)) c0 = false;
    if (c1 && !Object.is(pole[1], k1)) c1 = false;
    if (c2 && !Object.is(pole[2], k2)) c2 = false;
  }
  const b = new Float64Array(p + 1), l = new Float64Array(p + 1), r = new Float64Array(p + 1);
  let hintSpan = p;
  // The same arithmetic as evaluateCurve (bit-identical points), without its per-call allocation and
  // with contiguous Float64Array control points/weights/knots for cache locality.
  return t => {
    const s = basisInto(knots, p, n, t, left, right, scale, hintSpan, b, l, r);
    hintSpan = s + p;
    let weight = 0, x = 0, y = 0, z = 0;
    if (!rational) {
      for (let i = 0, o = s * 4; i <= p; i++, o += 4) {
        const factor = b[i];
        weight += factor;
        x += factor * pw[o + 1]; y += factor * pw[o + 2]; z += factor * pw[o + 3];
      }
    } else {
      for (let i = 0, o = s * 4; i <= p; i++, o += 4) {
        const factor = b[i] * pw[o];
        weight += factor;
        x += factor * pw[o + 1]; y += factor * pw[o + 2]; z += factor * pw[o + 3];
      }
    }
    if (!(Number.isFinite(weight) && weight > 0)) throw new KernelError('Rational denominator must be positive and finite', { code: 'NUMERICAL' });
    const rx = x / weight, ry = y / weight, rz = z / weight;
    if (!(Number.isFinite(rx) && Number.isFinite(ry) && Number.isFinite(rz))) throw new Error('Evaluated coordinates must be finite');
    return [c0 ? k0 : rx, c1 ? k1 : ry, c2 ? k2 : rz];
  };
}

/**
 * Analytic point and first derivative for one curve into caller-owned `out` (length >= 6:
 * [x, y, z, dx, dy, dz], zero allocations). Returns false at exact C0 interior knots or
 * non-finite derivative arithmetic so callers can fall back safely to finite differences.
 */
export function curveD1Into(curve: Curve): (t: number, out: Float64Array | number[]) => boolean {
  validateCurve(curve);
  const P = curve.controlPoints, W = curve.weights, p = curve.degree, n = P.length;
  const knots = new Float64Array(curve.knots);
  const left = knots[p], right = knots[n], scale = Math.max(1, Math.abs(left), Math.abs(right));
  const invSpan = right > left ? 1 / (right - left) : 0;
  const bezier = isClampedSingleSpanBezier(knots, p, n, left, right);
  const pw = new Float64Array(n * 4);
  let rational = false;
  const k0 = P[0][0], k1 = P[0][1], k2 = P[0][2];
  let c0 = true, c1 = true, c2 = true;
  for (let i = 0; i < n; i++) {
    const o = i * 4, pole = P[i], w = W[i];
    if (w !== 1) rational = true;
    pw[o] = w; pw[o + 1] = pole[0]; pw[o + 2] = pole[1]; pw[o + 3] = pole[2];
    if (c0 && !Object.is(pole[0], k0)) c0 = false;
    if (c1 && !Object.is(pole[1], k1)) c1 = false;
    if (c2 && !Object.is(pole[2], k2)) c2 = false;
  }
  const b = new Float64Array(p + 1), db = new Float64Array(p + 1), low = new Float64Array(p);
  const l = new Float64Array(p + 1), r = new Float64Array(p + 1);
  let hintSpan = p;
  return (t, out) => {
    let s: number;
    if (bezier) {
      bezierBasisD1Into(p, t, left, right, invSpan, b, db);
      s = 0;
    } else {
      s = basisD1Into(knots, p, n, t, left, right, scale, hintSpan, b, db, low, l, r);
      if (s < 0) return false;
      hintSpan = s + p;
    }
    if (!rational) {
      let x = 0, y = 0, z = 0, dx = 0, dy = 0, dz = 0;
      for (let i = 0, o = s * 4; i <= p; i++, o += 4) {
        const bi = b[i], dbi = db[i], px = pw[o + 1], py = pw[o + 2], pz = pw[o + 3];
        x += bi * px; y += bi * py; z += bi * pz;
        dx += dbi * px; dy += dbi * py; dz += dbi * pz;
      }
      if (!(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z))) throw new Error('Evaluated coordinates must be finite');
      if (!(Number.isFinite(dx) && Number.isFinite(dy) && Number.isFinite(dz))) return false;
      out[0] = c0 ? k0 : x; out[1] = c1 ? k1 : y; out[2] = c2 ? k2 : z;
      out[3] = c0 ? 0 : dx; out[4] = c1 ? 0 : dy; out[5] = c2 ? 0 : dz;
      return true;
    }
    let weight = 0, x = 0, y = 0, z = 0, dw = 0, dx = 0, dy = 0, dz = 0;
    for (let i = 0, o = s * 4; i <= p; i++, o += 4) {
      const w = pw[o], fw = b[i] * w, dfw = db[i] * w, px = pw[o + 1], py = pw[o + 2], pz = pw[o + 3];
      weight += fw; x += fw * px; y += fw * py; z += fw * pz;
      dw += dfw; dx += dfw * px; dy += dfw * py; dz += dfw * pz;
    }
    if (!(Number.isFinite(weight) && weight > 0)) throw new KernelError('Rational denominator must be positive and finite', { code: 'NUMERICAL' });
    const rx = x / weight, ry = y / weight, rz = z / weight;
    if (!(Number.isFinite(rx) && Number.isFinite(ry) && Number.isFinite(rz))) throw new Error('Evaluated coordinates must be finite');
    const tdx = (dx - dw * rx) / weight, tdy = (dy - dw * ry) / weight, tdz = (dz - dw * rz) / weight;
    if (!(Number.isFinite(tdx) && Number.isFinite(tdy) && Number.isFinite(tdz))) return false;
    out[0] = c0 ? k0 : rx; out[1] = c1 ? k1 : ry; out[2] = c2 ? k2 : rz;
    out[3] = c0 ? 0 : tdx; out[4] = c1 ? 0 : tdy; out[5] = c2 ? 0 : tdz;
    return true;
  };
}

interface PreparedSurface {
  du: number; dv: number; nu: number; nv: number;
  leftU: number; rightU: number; scaleU: number; invSpanU: number; bezierU: boolean;
  leftV: number; rightV: number; scaleV: number; invSpanV: number; bezierV: boolean;
  knotsU: Float64Array; knotsV: Float64Array; pw: Float64Array;
  c0: boolean; c1: boolean; c2: boolean; k0: number; k1: number; k2: number;
  rational: boolean;
}

function isClampedSingleSpanBezier(knots: Float64Array, deg: number, count: number, left: number, right: number): boolean {
  if (count !== deg + 1 || deg < 1 || deg > 3) return false;
  const span = right - left;
  if (!(span > 0 && Number.isFinite(span) && Number.isFinite(1 / span))) return false;
  return knots[0] === left && knots[deg] === left && knots[count] === right && knots[count + deg] === right;
}

function prepareSurface(surface: Surface): PreparedSurface {
  validateSurface(surface);
  const P = surface.controlPoints, W = surface.weights, du = surface.degreeU, dv = surface.degreeV, nu = P.length, nv = P[0].length;
  const knotsU = Float64Array.from(surface.knotsU), knotsV = Float64Array.from(surface.knotsV);
  const leftU = knotsU[du], rightU = knotsU[nu], scaleU = Math.max(1, Math.abs(leftU), Math.abs(rightU));
  const leftV = knotsV[dv], rightV = knotsV[nv], scaleV = Math.max(1, Math.abs(leftV), Math.abs(rightV));
  const bezierU = isClampedSingleSpanBezier(knotsU, du, nu, leftU, rightU);
  const bezierV = isClampedSingleSpanBezier(knotsV, dv, nv, leftV, rightV);
  const invSpanU = bezierU ? 1 / (rightU - leftU) : 0;
  const invSpanV = bezierV ? 1 / (rightV - leftV) : 0;
  const pw = new Float64Array(nu * nv * 4);
  let rational = false;
  for (let i = 0; i < nu; i++) {
    const pRow = P[i], wRow = W[i], base = i * nv;
    for (let j = 0; j < nv; j++) {
      const o = (base + j) * 4, pole = pRow[j], w = wRow[j];
      if (w !== 1) rational = true;
      pw[o] = w; pw[o + 1] = pole[0]; pw[o + 2] = pole[1]; pw[o + 3] = pole[2];
    }
  }
  const k0 = P[0][0][0], k1 = P[0][0][1], k2 = P[0][0][2];
  const c0 = P.every(row => row.every(pole => Object.is(pole[0], k0)));
  const c1 = P.every(row => row.every(pole => Object.is(pole[1], k1)));
  const c2 = P.every(row => row.every(pole => Object.is(pole[2], k2)));
  return { du, dv, nu, nv, leftU, rightU, scaleU, invSpanU, bezierU, leftV, rightV, scaleV, invSpanV, bezierV, knotsU, knotsV, pw, c0, c1, c2, k0, k1, k2, rational };
}

function bezierBasisInto(deg: number, u: number, left: number, right: number, invSpan: number, b: Float64Array): void {
  if (!(Number.isFinite(u) && u >= left && u <= right)) throw new KernelError('Parameter is outside the knot domain', { code: 'INPUT' });
  const t = (u - left) * invSpan, s = 1 - t;
  if (deg === 1) { b[0] = s; b[1] = t; return; }
  if (deg === 2) { b[0] = s * s; b[1] = 2 * s * t; b[2] = t * t; return; }
  const s2 = s * s, t2 = t * t;
  b[0] = s2 * s; b[1] = 3 * s2 * t; b[2] = 3 * s * t2; b[3] = t2 * t;
}

function bezierBasisD1Into(deg: number, u: number, left: number, right: number, invSpan: number, b: Float64Array, db: Float64Array): void {
  if (!(Number.isFinite(u) && u >= left && u <= right)) throw new KernelError('Parameter is outside the knot domain', { code: 'INPUT' });
  const t = (u - left) * invSpan, s = 1 - t;
  if (deg === 1) {
    b[0] = s; b[1] = t;
    db[0] = -invSpan; db[1] = invSpan;
    return;
  }
  if (deg === 2) {
    b[0] = s * s; b[1] = 2 * s * t; b[2] = t * t;
    db[0] = -2 * s * invSpan; db[1] = 2 * (s - t) * invSpan; db[2] = 2 * t * invSpan;
    return;
  }
  const s2 = s * s, t2 = t * t;
  b[0] = s2 * s; b[1] = 3 * s2 * t; b[2] = 3 * s * t2; b[3] = t2 * t;
  db[0] = -3 * s2 * invSpan; db[1] = 3 * s * (s - 2 * t) * invSpan; db[2] = 3 * t * (2 * s - t) * invSpan; db[3] = 3 * t2 * invSpan;
}

/** An evaluator for one surface, validated once, writing [x, y, z] into caller-owned `out` (zero allocations). */
export function surfaceEvaluatorInto(surface: Surface): (u: number, v: number, out: Float64Array | number[]) => void {
  const { du, dv, nu, nv, leftU, rightU, scaleU, invSpanU, bezierU, leftV, rightV, scaleV, invSpanV, bezierV, knotsU, knotsV, pw, c0, c1, c2, k0, k1, k2, rational } = prepareSurface(surface);
  const bu = new Float64Array(du + 1), lu = new Float64Array(du + 1), ru = new Float64Array(du + 1);
  const bv = new Float64Array(dv + 1), lv = new Float64Array(dv + 1), rv = new Float64Array(dv + 1);
  const rowStride = nv * 4;
  let keptU = false, lastU = 0, startU = 0, hintU = du;
  let keptV = false, lastV = 0, startV = 0, hintV = dv;
  let hasOut = false, lastX = 0, lastY = 0, lastZ = 0;
  // Single monomorphic closure keeps V8 call sites inlineable while unrolling common dv = 1, 2, 3 paths.
  return (u, v, out) => {
    const sameU = keptU && u === lastU && (u !== 0 || Object.is(u, lastU));
    const sameV = keptV && v === lastV && (v !== 0 || Object.is(v, lastV));
    if (hasOut && sameU && sameV) {
      out[0] = lastX; out[1] = lastY; out[2] = lastZ;
      return;
    }
    hasOut = false;
    if (!sameU) {
      keptU = false;
      if (bezierU) { bezierBasisInto(du, u, leftU, rightU, invSpanU, bu); startU = 0; }
      else { startU = basisInto(knotsU, du, nu, u, leftU, rightU, scaleU, hintU, bu, lu, ru); hintU = startU + du; }
      lastU = u; keptU = true;
    }
    if (!sameV) {
      keptV = false;
      if (bezierV) { bezierBasisInto(dv, v, leftV, rightV, invSpanV, bv); startV = 0; }
      else { startV = basisInto(knotsV, dv, nv, v, leftV, rightV, scaleV, hintV, bv, lv, rv); hintV = startV + dv; }
      lastV = v; keptV = true;
    }
    let weight = 0, x = 0, y = 0, z = 0;
    const base = (startU * nv + startV) * 4;
    if (!rational) {
      if (dv === 1) {
        const bv0 = bv[0], bv1 = bv[1];
        for (let i = 0, o = base; i <= du; i++, o += rowStride) {
          const bui = bu[i];
          const f0 = bui * bv0; weight += f0; x += f0 * pw[o + 1]; y += f0 * pw[o + 2]; z += f0 * pw[o + 3];
          const f1 = bui * bv1; weight += f1; x += f1 * pw[o + 5]; y += f1 * pw[o + 6]; z += f1 * pw[o + 7];
        }
      } else if (dv === 2) {
        const bv0 = bv[0], bv1 = bv[1], bv2 = bv[2];
        for (let i = 0, o = base; i <= du; i++, o += rowStride) {
          const bui = bu[i];
          const f0 = bui * bv0; weight += f0; x += f0 * pw[o + 1]; y += f0 * pw[o + 2]; z += f0 * pw[o + 3];
          const f1 = bui * bv1; weight += f1; x += f1 * pw[o + 5]; y += f1 * pw[o + 6]; z += f1 * pw[o + 7];
          const f2 = bui * bv2; weight += f2; x += f2 * pw[o + 9]; y += f2 * pw[o + 10]; z += f2 * pw[o + 11];
        }
      } else if (dv === 3) {
        const bv0 = bv[0], bv1 = bv[1], bv2 = bv[2], bv3 = bv[3];
        for (let i = 0, o = base; i <= du; i++, o += rowStride) {
          const bui = bu[i];
          const f0 = bui * bv0; weight += f0; x += f0 * pw[o + 1]; y += f0 * pw[o + 2]; z += f0 * pw[o + 3];
          const f1 = bui * bv1; weight += f1; x += f1 * pw[o + 5]; y += f1 * pw[o + 6]; z += f1 * pw[o + 7];
          const f2 = bui * bv2; weight += f2; x += f2 * pw[o + 9]; y += f2 * pw[o + 10]; z += f2 * pw[o + 11];
          const f3 = bui * bv3; weight += f3; x += f3 * pw[o + 13]; y += f3 * pw[o + 14]; z += f3 * pw[o + 15];
        }
      } else {
        for (let i = 0, row = base; i <= du; i++, row += rowStride) {
          const bui = bu[i];
          for (let j = 0, o = row; j <= dv; j++, o += 4) {
            const factor = bui * bv[j];
            weight += factor;
            x += factor * pw[o + 1]; y += factor * pw[o + 2]; z += factor * pw[o + 3];
          }
        }
      }
    } else if (dv === 1) {
      const bv0 = bv[0], bv1 = bv[1];
      for (let i = 0, o = base; i <= du; i++, o += rowStride) {
        const bui = bu[i];
        const f0 = bui * bv0 * pw[o]; weight += f0; x += f0 * pw[o + 1]; y += f0 * pw[o + 2]; z += f0 * pw[o + 3];
        const f1 = bui * bv1 * pw[o + 4]; weight += f1; x += f1 * pw[o + 5]; y += f1 * pw[o + 6]; z += f1 * pw[o + 7];
      }
    } else if (dv === 2) {
      const bv0 = bv[0], bv1 = bv[1], bv2 = bv[2];
      for (let i = 0, o = base; i <= du; i++, o += rowStride) {
        const bui = bu[i];
        const f0 = bui * bv0 * pw[o]; weight += f0; x += f0 * pw[o + 1]; y += f0 * pw[o + 2]; z += f0 * pw[o + 3];
        const f1 = bui * bv1 * pw[o + 4]; weight += f1; x += f1 * pw[o + 5]; y += f1 * pw[o + 6]; z += f1 * pw[o + 7];
        const f2 = bui * bv2 * pw[o + 8]; weight += f2; x += f2 * pw[o + 9]; y += f2 * pw[o + 10]; z += f2 * pw[o + 11];
      }
    } else if (dv === 3) {
      const bv0 = bv[0], bv1 = bv[1], bv2 = bv[2], bv3 = bv[3];
      for (let i = 0, o = base; i <= du; i++, o += rowStride) {
        const bui = bu[i];
        const f0 = bui * bv0 * pw[o]; weight += f0; x += f0 * pw[o + 1]; y += f0 * pw[o + 2]; z += f0 * pw[o + 3];
        const f1 = bui * bv1 * pw[o + 4]; weight += f1; x += f1 * pw[o + 5]; y += f1 * pw[o + 6]; z += f1 * pw[o + 7];
        const f2 = bui * bv2 * pw[o + 8]; weight += f2; x += f2 * pw[o + 9]; y += f2 * pw[o + 10]; z += f2 * pw[o + 11];
        const f3 = bui * bv3 * pw[o + 12]; weight += f3; x += f3 * pw[o + 13]; y += f3 * pw[o + 14]; z += f3 * pw[o + 15];
      }
    } else {
      for (let i = 0, row = base; i <= du; i++, row += rowStride) {
        const bui = bu[i];
        for (let j = 0, o = row; j <= dv; j++, o += 4) {
          const factor = bui * bv[j] * pw[o];
          weight += factor;
          x += factor * pw[o + 1]; y += factor * pw[o + 2]; z += factor * pw[o + 3];
        }
      }
    }
    if (!(Number.isFinite(weight) && weight > 0)) throw new KernelError('Rational denominator must be positive and finite', { code: 'NUMERICAL' });
    const rx = x / weight, ry = y / weight, rz = z / weight;
    if (!(Number.isFinite(rx) && Number.isFinite(ry) && Number.isFinite(rz))) throw new Error('Evaluated coordinates must be finite');
    lastX = c0 ? k0 : rx; lastY = c1 ? k1 : ry; lastZ = c2 ? k2 : rz; hasOut = true;
    out[0] = lastX; out[1] = lastY; out[2] = lastZ;
  };
}

/**
 * Analytic point and first partial derivatives for one surface into caller-owned `out` (length >= 9:
 * [x, y, z, dux, duy, duz, dvx, dvy, dvz], zero allocations). Returns false at exact C0 interior knots or
 * non-finite derivative arithmetic so callers can fall back safely to finite differences.
 */
export function surfaceD1Into(surface: Surface): (u: number, v: number, out: Float64Array | number[]) => boolean {
  const { du, dv, nu, nv, leftU, rightU, scaleU, invSpanU, bezierU, leftV, rightV, scaleV, invSpanV, bezierV, knotsU, knotsV, pw, c0, c1, c2, k0, k1, k2, rational } = prepareSurface(surface);
  const bu = new Float64Array(du + 1), dbu = new Float64Array(du + 1), lowU = new Float64Array(du);
  const lu = new Float64Array(du + 1), ru = new Float64Array(du + 1);
  const bv = new Float64Array(dv + 1), dbv = new Float64Array(dv + 1), lowV = new Float64Array(dv);
  const lv = new Float64Array(dv + 1), rv = new Float64Array(dv + 1);
  let keptU = false, lastU = 0, startU = 0, hintU = du;
  let keptV = false, lastV = 0, startV = 0, hintV = dv;
  const cachedD1 = new Float64Array(9);
  let hasD1 = false;
  return (u, v, out) => {
    const sameU = keptU && Object.is(u, lastU);
    const sameV = keptV && Object.is(v, lastV);
    if (hasD1 && sameU && sameV) {
      out[0] = cachedD1[0]; out[1] = cachedD1[1]; out[2] = cachedD1[2];
      out[3] = cachedD1[3]; out[4] = cachedD1[4]; out[5] = cachedD1[5];
      out[6] = cachedD1[6]; out[7] = cachedD1[7]; out[8] = cachedD1[8];
      return true;
    }
    hasD1 = false;
    if (!sameU) {
      keptU = false;
      if (bezierU) {
        bezierBasisD1Into(du, u, leftU, rightU, invSpanU, bu, dbu);
        startU = 0; lastU = u; keptU = true;
      } else {
        const su = basisD1Into(knotsU, du, nu, u, leftU, rightU, scaleU, hintU, bu, dbu, lowU, lu, ru);
        if (su < 0) {
          if (!(Number.isFinite(v) && v >= leftV && v <= rightV)) throw new KernelError('Parameter is outside the knot domain', { code: 'INPUT' });
          return false;
        }
        startU = su; hintU = su + du; lastU = u; keptU = true;
      }
    }
    if (!sameV) {
      keptV = false;
      if (bezierV) {
        bezierBasisD1Into(dv, v, leftV, rightV, invSpanV, bv, dbv);
        startV = 0; lastV = v; keptV = true;
      } else {
        const sv = basisD1Into(knotsV, dv, nv, v, leftV, rightV, scaleV, hintV, bv, dbv, lowV, lv, rv);
        if (sv < 0) return false;
        startV = sv; hintV = sv + dv; lastV = v; keptV = true;
      }
    }
    const su = startU, sv = startV;
    const rowStride = nv * 4, base = (su * nv + sv) * 4;
    if (!rational) {
      let x = 0, y = 0, z = 0, ux = 0, uy = 0, uz = 0, vx = 0, vy = 0, vz = 0;
      if (dv === 1) {
        const bv0 = bv[0], bv1 = bv[1], dbv0 = dbv[0], dbv1 = dbv[1];
        for (let i = 0, o = base; i <= du; i++, o += rowStride) {
          let px = pw[o + 1], py = pw[o + 2], pz = pw[o + 3];
          let rx = bv0 * px, ry = bv0 * py, rz = bv0 * pz;
          let rvx = dbv0 * px, rvy = dbv0 * py, rvz = dbv0 * pz;
          px = pw[o + 5]; py = pw[o + 6]; pz = pw[o + 7];
          rx += bv1 * px; ry += bv1 * py; rz += bv1 * pz;
          rvx += dbv1 * px; rvy += dbv1 * py; rvz += dbv1 * pz;
          const bui = bu[i], dbui = dbu[i];
          x += bui * rx; y += bui * ry; z += bui * rz;
          ux += dbui * rx; uy += dbui * ry; uz += dbui * rz;
          vx += bui * rvx; vy += bui * rvy; vz += bui * rvz;
        }
      } else if (dv === 2) {
        const bv0 = bv[0], bv1 = bv[1], bv2 = bv[2], dbv0 = dbv[0], dbv1 = dbv[1], dbv2 = dbv[2];
        for (let i = 0, o = base; i <= du; i++, o += rowStride) {
          let px = pw[o + 1], py = pw[o + 2], pz = pw[o + 3];
          let rx = bv0 * px, ry = bv0 * py, rz = bv0 * pz;
          let rvx = dbv0 * px, rvy = dbv0 * py, rvz = dbv0 * pz;
          px = pw[o + 5]; py = pw[o + 6]; pz = pw[o + 7];
          rx += bv1 * px; ry += bv1 * py; rz += bv1 * pz;
          rvx += dbv1 * px; rvy += dbv1 * py; rvz += dbv1 * pz;
          px = pw[o + 9]; py = pw[o + 10]; pz = pw[o + 11];
          rx += bv2 * px; ry += bv2 * py; rz += bv2 * pz;
          rvx += dbv2 * px; rvy += dbv2 * py; rvz += dbv2 * pz;
          const bui = bu[i], dbui = dbu[i];
          x += bui * rx; y += bui * ry; z += bui * rz;
          ux += dbui * rx; uy += dbui * ry; uz += dbui * rz;
          vx += bui * rvx; vy += bui * rvy; vz += bui * rvz;
        }
      } else {
        for (let i = 0, row = base; i <= du; i++, row += rowStride) {
          let rx = 0, ry = 0, rz = 0, rvx = 0, rvy = 0, rvz = 0;
          for (let j = 0, o = row; j <= dv; j++, o += 4) {
            const bvj = bv[j], dbvj = dbv[j], px = pw[o + 1], py = pw[o + 2], pz = pw[o + 3];
            rx += bvj * px; ry += bvj * py; rz += bvj * pz;
            rvx += dbvj * px; rvy += dbvj * py; rvz += dbvj * pz;
          }
          const bui = bu[i], dbui = dbu[i];
          x += bui * rx; y += bui * ry; z += bui * rz;
          ux += dbui * rx; uy += dbui * ry; uz += dbui * rz;
          vx += bui * rvx; vy += bui * rvy; vz += bui * rvz;
        }
      }
      if (!(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z))) throw new Error('Evaluated coordinates must be finite');
      if (!(Number.isFinite(ux) && Number.isFinite(uy) && Number.isFinite(uz) && Number.isFinite(vx) && Number.isFinite(vy) && Number.isFinite(vz))) return false;
      cachedD1[0] = out[0] = c0 ? k0 : x; cachedD1[1] = out[1] = c1 ? k1 : y; cachedD1[2] = out[2] = c2 ? k2 : z;
      cachedD1[3] = out[3] = c0 ? 0 : ux; cachedD1[4] = out[4] = c1 ? 0 : uy; cachedD1[5] = out[5] = c2 ? 0 : uz;
      cachedD1[6] = out[6] = c0 ? 0 : vx; cachedD1[7] = out[7] = c1 ? 0 : vy; cachedD1[8] = out[8] = c2 ? 0 : vz;
      hasD1 = true;
      return true;
    }
    let weight = 0, x = 0, y = 0, z = 0;
    let wu = 0, ux = 0, uy = 0, uz = 0;
    let wv = 0, vx = 0, vy = 0, vz = 0;
    if (dv === 1) {
      const bv0 = bv[0], bv1 = bv[1], dbv0 = dbv[0], dbv1 = dbv[1];
      for (let i = 0, o = base; i <= du; i++, o += rowStride) {
        let w = pw[o], px = pw[o + 1], py = pw[o + 2], pz = pw[o + 3];
        let fw = bv0 * w, dw = dbv0 * w;
        let rw = fw, rx = fw * px, ry = fw * py, rz = fw * pz;
        let rvw = dw, rvx = dw * px, rvy = dw * py, rvz = dw * pz;
        w = pw[o + 4]; px = pw[o + 5]; py = pw[o + 6]; pz = pw[o + 7];
        fw = bv1 * w; dw = dbv1 * w;
        rw += fw; rx += fw * px; ry += fw * py; rz += fw * pz;
        rvw += dw; rvx += dw * px; rvy += dw * py; rvz += dw * pz;
        const bui = bu[i], dbui = dbu[i];
        weight += bui * rw; x += bui * rx; y += bui * ry; z += bui * rz;
        wu += dbui * rw; ux += dbui * rx; uy += dbui * ry; uz += dbui * rz;
        wv += bui * rvw; vx += bui * rvx; vy += bui * rvy; vz += bui * rvz;
      }
    } else if (dv === 2) {
      const bv0 = bv[0], bv1 = bv[1], bv2 = bv[2], dbv0 = dbv[0], dbv1 = dbv[1], dbv2 = dbv[2];
      for (let i = 0, o = base; i <= du; i++, o += rowStride) {
        let w = pw[o], px = pw[o + 1], py = pw[o + 2], pz = pw[o + 3];
        let fw = bv0 * w, dw = dbv0 * w;
        let rw = fw, rx = fw * px, ry = fw * py, rz = fw * pz;
        let rvw = dw, rvx = dw * px, rvy = dw * py, rvz = dw * pz;
        w = pw[o + 4]; px = pw[o + 5]; py = pw[o + 6]; pz = pw[o + 7];
        fw = bv1 * w; dw = dbv1 * w;
        rw += fw; rx += fw * px; ry += fw * py; rz += fw * pz;
        rvw += dw; rvx += dw * px; rvy += dw * py; rvz += dw * pz;
        w = pw[o + 8]; px = pw[o + 9]; py = pw[o + 10]; pz = pw[o + 11];
        fw = bv2 * w; dw = dbv2 * w;
        rw += fw; rx += fw * px; ry += fw * py; rz += fw * pz;
        rvw += dw; rvx += dw * px; rvy += dw * py; rvz += dw * pz;
        const bui = bu[i], dbui = dbu[i];
        weight += bui * rw; x += bui * rx; y += bui * ry; z += bui * rz;
        wu += dbui * rw; ux += dbui * rx; uy += dbui * ry; uz += dbui * rz;
        wv += bui * rvw; vx += bui * rvx; vy += bui * rvy; vz += bui * rvz;
      }
    } else {
      for (let i = 0, row = base; i <= du; i++, row += rowStride) {
        let rw = 0, rx = 0, ry = 0, rz = 0, rvw = 0, rvx = 0, rvy = 0, rvz = 0;
        for (let j = 0, o = row; j <= dv; j++, o += 4) {
          const w = pw[o], px = pw[o + 1], py = pw[o + 2], pz = pw[o + 3];
          const fw = bv[j] * w, dw = dbv[j] * w;
          rw += fw; rx += fw * px; ry += fw * py; rz += fw * pz;
          rvw += dw; rvx += dw * px; rvy += dw * py; rvz += dw * pz;
        }
        const bui = bu[i], dbui = dbu[i];
        weight += bui * rw; x += bui * rx; y += bui * ry; z += bui * rz;
        wu += dbui * rw; ux += dbui * rx; uy += dbui * ry; uz += dbui * rz;
        wv += bui * rvw; vx += bui * rvx; vy += bui * rvy; vz += bui * rvz;
      }
    }
    if (!(Number.isFinite(weight) && weight > 0)) throw new KernelError('Rational denominator must be positive and finite', { code: 'NUMERICAL' });
    const px = x / weight, py = y / weight, pz = z / weight;
    if (!(Number.isFinite(px) && Number.isFinite(py) && Number.isFinite(pz))) throw new Error('Evaluated coordinates must be finite');
    const dux = (ux - wu * px) / weight, duy = (uy - wu * py) / weight, duz = (uz - wu * pz) / weight;
    const dvx = (vx - wv * px) / weight, dvy = (vy - wv * py) / weight, dvz = (vz - wv * pz) / weight;
    if (!(Number.isFinite(dux) && Number.isFinite(duy) && Number.isFinite(duz) && Number.isFinite(dvx) && Number.isFinite(dvy) && Number.isFinite(dvz))) return false;
    cachedD1[0] = out[0] = c0 ? k0 : px; cachedD1[1] = out[1] = c1 ? k1 : py; cachedD1[2] = out[2] = c2 ? k2 : pz;
    cachedD1[3] = out[3] = c0 ? 0 : dux; cachedD1[4] = out[4] = c1 ? 0 : duy; cachedD1[5] = out[5] = c2 ? 0 : duz;
    cachedD1[6] = out[6] = c0 ? 0 : dvx; cachedD1[7] = out[7] = c1 ? 0 : dvy; cachedD1[8] = out[8] = c2 ? 0 : dvz;
    hasD1 = true;
    return true;
  };
}

/** An evaluator for one surface, validated once (for callers that evaluate it many times). */
export function surfaceEvaluator(surface: Surface): (u: number, v: number) => Point {
  const evalInto = surfaceEvaluatorInto(surface);
  const tmp = new Float64Array(3);
  return (u, v) => {
    evalInto(u, v, tmp);
    return clone3(tmp);
  };
}

function sampleCount(count: number): void {
  requireValue(Number.isInteger(count) && count >= 2 && count <= MAX_SAMPLES, `Sample count must be an integer in 2..${MAX_SAMPLES}`);
}

function parameterAt(left: number, right: number, index: number, count: number): number {
  if (index === 0) return left;
  if (index === count - 1) return right;
  const fraction = index / (count - 1);
  return (1 - fraction) * left + fraction * right;
}

/** Uniform parameter samples include both domain boundaries. */
export function sampleCurve(curve: Curve, count: number): CurveSample[] {
  sampleCount(count);
  const [left, right] = curveDomain(curve);
  const ev = curveEvaluator(curve);
  return Array.from({ length: count }, (_, index) => {
    const parameter = parameterAt(left, right, index, count);
    return { parameter, point: ev(parameter) };
  });
}

/** Piegl & Tiller averaged clamped knot vector for global B-spline interpolation on `[0, 1]`. */
export function averagedKnots(params: readonly number[], degree: number): number[] {
  const n = params.length;
  const p = Math.min(degree, n - 1);
  const knots: number[] = [];
  for (let i = 0; i <= p; i++) knots.push(0);
  for (let j = 1; j <= n - p - 1; j++) {
    let sum = 0;
    for (let i = j; i < j + p; i++) sum += params[i];
    knots.push(sum / p);
  }
  for (let i = 0; i <= p; i++) knots.push(1);
  return knots;
}

/** Evaluate the full length-`n` Cox-de Boor B-spline basis row at parameter `u` on clamped `knots`. */
export function evalBsplineBasisRow(
  u: number,
  degree: number,
  knots: readonly number[],
  n: number,
): number[] {
  const N = new Array<number>(n).fill(0);
  if (u <= knots[0]) {
    N[0] = 1;
    return N;
  }
  if (u >= knots[knots.length - 1]) {
    N[n - 1] = 1;
    return N;
  }
  const span = findSpan(knots, degree, n, u, knots[n], degree);
  const left = new Array<number>(degree + 1).fill(0);
  const right = new Array<number>(degree + 1).fill(0);
  const b = new Array<number>(degree + 1).fill(0);
  b[0] = 1;
  for (let j = 1; j <= degree; j++) {
    left[j] = u - knots[span + 1 - j];
    right[j] = knots[span + j] - u;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      const denom = right[r + 1] + left[j - r];
      const temp = denom > 1e-15 ? b[r] / denom : 0;
      b[r] = saved + right[r + 1] * temp;
      saved = left[j - r] * temp;
    }
    b[j] = saved;
  }
  for (let j = 0; j <= degree; j++) N[span - degree + j] = b[j];
  return N;
}

/**
 * Piegl & Tiller A2.3 non-zero B-spline basis values and derivatives up to `maxOrder` at a pre-located `span`.
 * Returns `ders[k][0..degree]` for `0 <= k <= Math.min(maxOrder, degree)`.
 */
export function bsplineBasisDersAtSpan(
  span: number,
  u: number,
  degree: number,
  knots: readonly number[],
  maxOrder: number,
): number[][] {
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
          a[s2][0] = ndu[pk + 1][rk] !== 0 ? a[s1][0] / ndu[pk + 1][rk] : 0;
          d = a[s2][0] * ndu[rk][pk];
        }
        const j1 = rk >= -1 ? 1 : -rk;
        const j2 = r - 1 <= pk ? k - 1 : degree - r;
        for (let j = j1; j <= j2; j++) {
          a[s2][j] = ndu[pk + 1][rk + j] !== 0 ? (a[s1][j] - a[s1][j - 1]) / ndu[pk + 1][rk + j] : 0;
          d += a[s2][j] * ndu[rk + j][pk];
        }
        if (r <= pk) {
          a[s2][k] = ndu[pk + 1][r] !== 0 ? -a[s1][k - 1] / ndu[pk + 1][r] : 0;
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
  return ders;
}

/** Rows follow U and columns follow V. The product of counts is at most 4096. */
export function sampleSurface(surface: Surface, countU: number, countV: number): SurfaceSample[][] {
  sampleCount(countU);
  sampleCount(countV);
  requireValue(countU * countV <= MAX_SAMPLES, `Surface sample count must not exceed ${MAX_SAMPLES}`);
  const domain = surfaceDomain(surface);
  const [u0, u1] = domain.u;
  const [v0, v1] = domain.v;
  const evInto = surfaceEvaluatorInto(surface);
  const tmp = new Float64Array(3);
  return Array.from({ length: countU }, (_, i) => {
    const u = parameterAt(u0, u1, i, countU);
    return Array.from({ length: countV }, (_, j) => {
      const v = parameterAt(v0, v1, j, countV);
      evInto(u, v, tmp);
      return { u, v, point: clone3(tmp) };
    });
  });
}
