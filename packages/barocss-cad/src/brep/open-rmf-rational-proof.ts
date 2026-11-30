import { binary64Dyadic } from '../core/dyadic.js';
import type { Point } from '../types.js';

type Vector = bigint[];
const axes = [0, 1, 2];
const maximumBits = 16384;
const maximumWork = 100000;
const velocityScale = 10n;
const accelerationScale = 1050n;
// Match the source clearance gate's strict cosine margin of 1e-8.
const squaredAngleDenominator = 10000000000000000n;

class ProofBudget {
  private work = 0;
  check(value: bigint): bigint {
    if (++this.work > maximumWork || (value < 0n ? -value : value).toString(2).length > maximumBits)
      throw this;
    return value;
  }
  add(a: bigint, b: bigint): bigint { return this.check(a + b); }
  multiply(a: bigint, b: bigint): bigint { return this.check(a * b); }
  power(value: bigint, exponent: number): bigint {
    let result = 1n;
    for (let i = 0; i < exponent; i++) result = this.multiply(result, value);
    return result;
  }
}

function choose(n: number, k: number): bigint {
  let value = 1n;
  for (let i = 1; i <= k; i++) value = value * BigInt(n + 1 - i) / BigInt(i);
  return value;
}

function derivative(values: readonly bigint[], budget: ProofBudget): bigint[] {
  const degree = BigInt(values.length - 1);
  return values.slice(1).map((value, i) => budget.multiply(degree, budget.add(value, -values[i])));
}

/** Standard Bernstein coefficients, multiplied by one common positive denominator. */
function product(a: readonly bigint[], b: readonly bigint[], denominator: bigint, budget: ProofBudget): bigint[] {
  const m = a.length - 1, n = b.length - 1;
  const result = Array<bigint>(m + n + 1).fill(0n);
  for (let i = 0; i <= m; i++) for (let j = 0; j <= n; j++) {
    const factor = choose(m, i) * choose(n, j) * (denominator / choose(m + n, i + j));
    const term = budget.multiply(budget.multiply(a[i], b[j]), factor);
    result[i + j] = budget.add(result[i + j], term);
  }
  return result;
}

function transpose(axes: readonly Vector[]): Vector[] {
  return axes[0].map((_, i) => axes.map(axis => axis[i]));
}

/** C=X/W: D=X'W-XW', E=D'W-2DW'; C'=D/W², C''=E/W³. */
function velocityNumerators(points: readonly Vector[], weights: Vector, weightD1: Vector, budget: ProofBudget): Vector[] {
  return axes.map(axis => {
    const values = points.map(point => point[axis]);
    const first = product(derivative(values, budget), weights, velocityScale, budget);
    const second = product(values, weightD1, velocityScale, budget);
    return first.map((value, i) => budget.add(value, -second[i]));
  });
}

function accelerationNumerators(velocity: readonly Vector[], weights: Vector, weightD1: Vector, budget: ProofBudget): Vector[] {
  return velocity.map(values => {
    const first = product(derivative(values, budget), weights, 105n, budget);
    const second = product(values, weightD1, 105n, budget);
    return first.map((value, i) => budget.add(value, -budget.multiply(2n, second[i])));
  });
}

function dot(a: readonly bigint[], b: readonly bigint[], budget: ProofBudget): bigint {
  return a.reduce((sum, value, i) => budget.add(sum, budget.multiply(value, b[i])), 0n);
}

function acute(velocities: readonly Vector[], budget: ProofBudget): boolean {
  const lengths2 = velocities.map(vector => dot(vector, vector, budget));
  for (let i = 0; i < velocities.length; i++) for (let j = i; j < velocities.length; j++) {
    const projection = dot(velocities[i], velocities[j], budget);
    if (projection <= 0n || budget.multiply(budget.power(projection, 2), squaredAngleDenominator)
      <= budget.multiply(lengths2[i], lengths2[j])) return false;
  }
  // Positive Bernstein combinations inherit this margin and cannot have a zero tangent.
  return true;
}

/** Homogeneous de Casteljau at 1/2; every returned coefficient has the same extra factor eight. */
function splitHalf(points: readonly Vector[], budget: ProofBudget): [Vector[], Vector[]] {
  const left = [points[0].map(value => budget.multiply(8n, value))];
  const right = [points[3].map(value => budget.multiply(8n, value))];
  let level = points;
  for (let step = 1; step <= 3; step++) {
    const previous = level;
    level = previous.slice(1).map((point, i) => point.map((value, axis) => budget.add(value, previous[i][axis])));
    const scale = 1n << BigInt(3 - step);
    left.push(level[0].map(value => budget.multiply(scale, value)));
    right.push(level[level.length - 1].map(value => budget.multiply(scale, value)));
  }
  return [left, right.reverse()];
}

function clears(points: readonly Vector[], radius: bigint, coordinateScale: bigint, budget: ProofBudget): boolean {
  const weights = points.map(point => point[3]);
  const minimumWeight = weights.reduce((a, b) => a < b ? a : b);
  const maximumWeight = weights.reduce((a, b) => a > b ? a : b);
  const first = points[0], last = points[3];
  // A positive multiple of the Euclidean end chord, without rational division or normalization.
  const axis = axes.map(i => budget.add(budget.multiply(last[i], first[3]), -budget.multiply(first[i], last[3])));
  const axis2 = dot(axis, axis, budget);
  const weightD1 = derivative(weights, budget), velocity = velocityNumerators(points, weights, weightD1, budget);
  const projection = transpose(velocity).map(vector => dot(vector, axis, budget)).reduce((a, b) => a < b ? a : b);
  if (axis2 <= 0n || projection <= 0n) return false;
  const acceleration = transpose(accelerationNumerators(velocity, weights, weightD1, budget));
  const acceleration2 = acceleration.map(vector => dot(vector, vector, budget)).reduce((a, b) => a > b ? a : b);
  // speed >= projection/(10*|axis|*Wmax²); acceleration <= sqrt(acceleration2)/(1050*Wmin³).
  // radius*acceleration < speed², squared with only positive factors; radius is stored /coordinateScale.
  const left = [budget.power(radius, 2), acceleration2, budget.power(axis2, 2),
    budget.power(velocityScale, 4), budget.power(maximumWeight, 8)]
    .reduce((a, b) => budget.multiply(a, b), 1n);
  const right = [budget.power(coordinateScale, 2), budget.power(projection, 4),
    budget.power(accelerationScale, 2), budget.power(minimumWeight, 6)]
    .reduce((a, b) => budget.multiply(a, b), 1n);
  return left < right;
}

/** Sufficient full-interval source clearance. False means unproved, not self-intersecting.
 * The caller owns single-span cubic/nonplanar admission and the independent fitted-solid proof.
 */
export function rationalCubicClearsRadius(poles: readonly Point[], weights: readonly number[], paddedRadius: number): boolean {
  if (poles.length !== 4 || weights.length !== 4 || !Number.isFinite(paddedRadius) || paddedRadius < 0
    || poles.some(point => point.length !== 3 || point.some(value => !Number.isFinite(value)))
    || weights.some(weight => !Number.isFinite(weight) || weight <= 0)) return false;
  const budget = new ProofBudget();
  try {
    const exact = poles.flat().concat(weights, paddedRadius).map(binary64Dyadic);
    const exponent = exact.reduce((largest, value) => Math.max(largest, value.k), 0);
    const scale = budget.check(1n << BigInt(exponent));
    const values = exact.map(value => budget.check(value.m << BigInt(exponent - value.k)));
    // Translate by the original first pole exactly. X and W share the same homogeneous scale.
    const points = poles.map((_, i) => axes.map(axis =>
      budget.multiply(values[12 + i], budget.add(values[3 * i + axis], -values[axis])))
      .concat(budget.multiply(values[12 + i], scale)));
    const originalWeights = points.map(point => point[3]);
    const originalVelocity = velocityNumerators(points, originalWeights, derivative(originalWeights, budget), budget);
    if (!acute(transpose(originalVelocity), budget)) return false;
    const halves = splitHalf(points, budget);
    // Four fixed proof ranges. The authored curve, its knot units and all fit stations stay unchanged.
    return halves.every(half => splitHalf(half, budget).every(piece => clears(piece, values[16], scale, budget)));
  } catch (error) {
    if (error === budget) return false;
    throw error;
  }
}
