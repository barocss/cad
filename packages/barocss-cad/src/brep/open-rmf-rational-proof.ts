import { binary64Dyadic } from '../core/dyadic.js';
import type { Point } from '../types.js';
import { insertExactSweepKnot, sweepGcd } from './open-rmf-exact-knot.js';
import { hasSupportedMultiSpanInterior } from './open-rmf-rational-rail.js';

type Vector = bigint[];
type DegreeScale = { readonly velocity: bigint; readonly accelProduct: bigint; readonly acceleration: bigint };
const axes = [0, 1, 2];
const maximumBits = 16384;
const maximumWork = 500000;
const degreeScales: Readonly<Record<number, DegreeScale>> = {
  3: { velocity: 10n, accelProduct: 105n, acceleration: 1050n },
  4: { velocity: 105n, accelProduct: 2520n, acceleration: 264600n },
  5: { velocity: 252n, accelProduct: 25740n, acceleration: 6486480n },
};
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
function velocityNumerators(points: readonly Vector[], weights: Vector, weightD1: Vector, velocityScale: bigint, budget: ProofBudget): Vector[] {
  return axes.map(axis => {
    const values = points.map(point => point[axis]);
    const first = product(derivative(values, budget), weights, velocityScale, budget);
    const second = product(values, weightD1, velocityScale, budget);
    return first.map((value, i) => budget.add(value, -second[i]));
  });
}

function accelerationNumerators(velocity: readonly Vector[], weights: Vector, weightD1: Vector, accelProduct: bigint, budget: ProofBudget): Vector[] {
  return velocity.map(values => {
    const first = product(derivative(values, budget), weights, accelProduct, budget);
    const second = product(values, weightD1, accelProduct, budget);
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

/** Homogeneous de Casteljau at 1/2; every returned coefficient has the same extra factor 2^degree. */
function splitHalf(points: readonly Vector[], budget: ProofBudget): [Vector[], Vector[]] {
  const degree = points.length - 1, top = 1n << BigInt(degree);
  const left = [points[0].map(value => budget.multiply(top, value))];
  const right = [points[degree].map(value => budget.multiply(top, value))];
  let level = points;
  for (let step = 1; step <= degree; step++) {
    const previous = level;
    level = previous.slice(1).map((point, i) => point.map((value, axis) => budget.add(value, previous[i][axis])));
    const scale = 1n << BigInt(degree - step);
    left.push(level[0].map(value => budget.multiply(scale, value)));
    right.push(level[level.length - 1].map(value => budget.multiply(scale, value)));
  }
  return [left, right.reverse()];
}

function reduceHomogeneous(points: readonly Vector[], budget: ProofBudget): Vector[] {
  let divisor = 0n;
  for (const point of points) for (const value of point) {
    const abs = value < 0n ? -value : value;
    if (abs === 0n) continue;
    divisor = divisor === 0n ? abs : sweepGcd(divisor, abs, budget);
    if (divisor === 1n) return points.map(row => row.slice());
  }
  return divisor > 1n ? points.map(point => point.map(value => budget.check(value / divisor))) : points.map(row => row.slice());
}

function clears(points: readonly Vector[], radius: bigint, coordinateScale: bigint, scales: DegreeScale, budget: ProofBudget): boolean {
  const weights = points.map(point => point[3]);
  const minimumWeight = weights.reduce((a, b) => a < b ? a : b);
  const maximumWeight = weights.reduce((a, b) => a > b ? a : b);
  const first = points[0], last = points[points.length - 1];
  // A positive multiple of the Euclidean end chord, without rational division or normalization.
  const axis = axes.map(i => budget.add(budget.multiply(last[i], first[3]), -budget.multiply(first[i], last[3])));
  const axis2 = dot(axis, axis, budget);
  const weightD1 = derivative(weights, budget), velocity = velocityNumerators(points, weights, weightD1, scales.velocity, budget);
  const projection = transpose(velocity).map(vector => dot(vector, axis, budget)).reduce((a, b) => a < b ? a : b);
  if (axis2 <= 0n || projection <= 0n) return false;
  const acceleration = transpose(accelerationNumerators(velocity, weights, weightD1, scales.accelProduct, budget));
  const acceleration2 = acceleration.map(vector => dot(vector, vector, budget)).reduce((a, b) => a > b ? a : b);
  // speed >= projection/(velocityScale*|axis|*Wmax²); acceleration <= sqrt(acceleration2)/(accelerationScale*Wmin³).
  // radius*acceleration < speed², squared with only positive factors; radius is stored /coordinateScale.
  const left = [budget.power(radius, 2), acceleration2, budget.power(axis2, 2),
    budget.power(scales.velocity, 4), budget.power(maximumWeight, 8)]
    .reduce((a, b) => budget.multiply(a, b), 1n);
  const right = [budget.power(coordinateScale, 2), budget.power(projection, 4),
    budget.power(scales.acceleration, 2), budget.power(minimumWeight, 6)]
    .reduce((a, b) => budget.multiply(a, b), 1n);
  return left < right;
}

type SpanWidths = readonly [left: bigint, right: bigint];

function exactKnotValues(knots: readonly number[], budget: ProofBudget): bigint[] {
  const times = knots.map(binary64Dyadic), exponent = times.reduce((largest, value) => Math.max(largest, value.k), 0);
  return times.map(value => budget.check(value.m << BigInt(exponent - value.k)));
}

function exactWidths(knots: readonly number[], budget: ProofBudget): SpanWidths {
  const [start, join, end] = exactKnotValues(knots, budget);
  return [budget.add(join, -start), budget.add(end, -join)];
}

function continuousJoin(
  values: Vector,
  weights: Vector,
  pole: number,
  [left, right]: SpanWidths,
  budget: ProofBudget,
  allowFloatRounding = false,
): boolean {
  // Compare authored D1 on each side. The shared endpoint weight and degree cancel.
  const leftFactor = budget.multiply(weights[pole - 1], right);
  const rightFactor = budget.multiply(weights[pole + 1], left);
  const leftVec = axes.map(axis => {
    const i = 3 * pole + axis;
    return budget.multiply(leftFactor, budget.add(values[i], -values[i - 3]));
  });
  const rightVec = axes.map(axis => {
    const i = 3 * pole + axis;
    return budget.multiply(rightFactor, budget.add(values[i + 3], -values[i]));
  });
  const diff = axes.map(axis => budget.add(leftVec[axis], -rightVec[axis]));
  const diff2 = dot(diff, diff, budget);
  if (diff2 === 0n) return true;
  if (!allowFloatRounding) return false;
  const left2 = dot(leftVec, leftVec, budget);
  const right2 = dot(rightVec, rightVec, budget);
  const ref2 = left2 > right2 ? left2 : right2;
  // Tolerate tiny IEEE-754 trig/projection rounding (<= 1e-10 relative velocity error)
  // while strictly refusing genuine C1 velocity jumps at rational rail joins (#5992).
  return ref2 > 0n && budget.multiply(diff2, 100000000000000000000n) <= ref2;
}

function approxRatio(num: bigint, den: bigint): number {
  const numBits = (num < 0n ? -num : num).toString(2).length;
  const denBits = (den < 0n ? -den : den).toString(2).length;
  const shift = Math.max(0, Math.max(numBits, denBits) - 52);
  return Number(num >> BigInt(shift)) / Number(den >> BigInt(shift));
}

function rationalSeparated(
  pieceA: readonly Vector[],
  pieceB: readonly Vector[],
  radius: bigint,
  coordinateScale: bigint,
  budget: ProofBudget,
): boolean {
  const midOf = (piece: readonly Vector[]): [number, number, number] => {
    const a = piece[0], b = piece[piece.length - 1];
    return [
      0.5 * (approxRatio(a[0], a[3]) + approxRatio(b[0], b[3])),
      0.5 * (approxRatio(a[1], a[3]) + approxRatio(b[1], b[3])),
      0.5 * (approxRatio(a[2], a[3]) + approxRatio(b[2], b[3])),
    ];
  };
  const mA = midOf(pieceA), mB = midOf(pieceB);
  const dx = mB[0] - mA[0], dy = mB[1] - mA[1], dz = mB[2] - mA[2];
  const dLen = Math.hypot(dx, dy, dz);
  if (!(dLen > 1e-12)) return false;
  const dir: Vector = [
    BigInt(Math.round((dx / dLen) * 1024)),
    BigInt(Math.round((dy / dLen) * 1024)),
    BigInt(Math.round((dz / dLen) * 1024)),
  ];
  const dir2 = dot(dir, dir, budget);
  if (dir2 <= 0n) return false;
  const projPole = (p: Vector): readonly [bigint, bigint] => [
    budget.add(
      budget.add(budget.multiply(dir[0], p[0]), budget.multiply(dir[1], p[1])),
      budget.multiply(dir[2], p[2]),
    ),
    p[3],
  ];
  let [aNum, aDen] = projPole(pieceA[0]);
  for (let i = 1; i < pieceA.length; i++) {
    const [n, d] = projPole(pieceA[i]);
    if (budget.multiply(n, aDen) > budget.multiply(aNum, d)) {
      aNum = n;
      aDen = d;
    }
  }
  let [bNum, bDen] = projPole(pieceB[0]);
  for (let i = 1; i < pieceB.length; i++) {
    const [n, d] = projPole(pieceB[i]);
    if (budget.multiply(n, bDen) < budget.multiply(bNum, d)) {
      bNum = n;
      bDen = d;
    }
  }
  const gapNum = budget.add(budget.multiply(bNum, aDen), -budget.multiply(aNum, bDen));
  if (gapNum <= 0n) return false;
  const lhs = budget.power(budget.multiply(coordinateScale, gapNum), 2);
  const margin = budget.multiply(budget.multiply(2n, radius), budget.multiply(aDen, bDen));
  const rhs = budget.multiply(budget.power(margin, 2), dir2);
  return lhs > rhs;
}

function pairVelocitiesAcute(
  vA: readonly Vector[],
  lA: readonly bigint[],
  vB: readonly Vector[],
  lB: readonly bigint[],
  budget: ProofBudget,
): boolean {
  for (let i = 0; i < vA.length; i++) {
    for (let j = 0; j < vB.length; j++) {
      const projection = dot(vA[i], vB[j], budget);
      if (
        projection <= 0n ||
        budget.multiply(budget.power(projection, 2), squaredAngleDenominator)
          <= budget.multiply(lA[i], lB[j])
      ) {
        return false;
      }
    }
  }
  return true;
}

function certifyPiecewiseRationalSeparation(
  pieces: readonly Vector[][],
  radius: bigint,
  coordinateScale: bigint,
  scales: DegreeScale,
  budget: ProofBudget,
): boolean {
  const n = pieces.length;
  const vels = pieces.map(piece => {
    const w = piece.map(point => point[3]);
    return transpose(velocityNumerators(piece, w, derivative(w, budget), scales.velocity, budget));
  });
  const lens2 = vels.map(vs => vs.map(v => dot(v, v, budget)));
  const pairOk: boolean[][] = Array.from({ length: n }, () => Array<boolean>(n).fill(false));
  for (let i = 0; i < n; i++) {
    if (!pairVelocitiesAcute(vels[i], lens2[i], vels[i], lens2[i], budget)) return false;
    pairOk[i][i] = true;
    for (let j = i + 1; j < n; j++) {
      const ok = pairVelocitiesAcute(vels[i], lens2[i], vels[j], lens2[j], budget);
      pairOk[i][j] = ok;
      pairOk[j][i] = ok;
    }
  }
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      let rangeAcute = true;
      for (let a = i; a <= j && rangeAcute; a++) {
        for (let b = a + 1; b <= j; b++) {
          if (!pairOk[a][b]) {
            rangeAcute = false;
            break;
          }
        }
      }
      if (rangeAcute) continue;
      if (rationalSeparated(pieces[i], pieces[j], radius, coordinateScale, budget)) continue;
      return false;
    }
  }
  return true;
}

/** Insert the simple knot twice in homogeneous coordinates. Both Bézier spans share one positive scale. */
function extractSimpleKnotSpans(points: readonly Vector[], [left, right]: SpanWidths, budget: ProofBudget): Vector[][] {
  const total = budget.add(left, right), square = budget.multiply(total, total);
  const blend = (a: Vector, b: Vector) => a.map((value, i) =>
    budget.add(budget.multiply(right, value), budget.multiply(left, b[i])));
  const scaled = (point: Vector, factor: bigint) => point.map(value => budget.multiply(value, factor));
  const [a, b, c, d, e] = points;
  const before = blend(b, c), after = blend(c, d), join = blend(before, after);
  return [
    [scaled(a, square), scaled(b, square), scaled(before, total), join],
    [join, scaled(after, total), scaled(d, square), scaled(e, square)],
  ];
}

/** One exact homogeneous insertion raises a double knot to Bézier multiplicity. */
function extractDoubleKnotSpans(points: readonly Vector[], [left, right]: SpanWidths, budget: ProofBudget): Vector[][] {
  const total = budget.add(left, right);
  const scale = (point: Vector) => point.map(value => budget.multiply(value, total));
  const join = points[2].map((value, i) => budget.add(budget.multiply(right, value), budget.multiply(left, points[3][i])));
  return [[...points.slice(0, 3).map(scale), join], [join, ...points.slice(3).map(scale)]];
}

/** Insert the original interior knots to Bézier multiplicity for degree 3–5. */
function extractSplineSpans(points: Vector[], knots: readonly bigint[], internal: readonly bigint[], degree: number, budget: ProofBudget): Vector[][] {
  const start = knots[0], end = knots[knots.length - 1];
  let chain = { points: [points], knots: [...Array<bigint>(degree + 1).fill(start), ...internal, ...Array<bigint>(degree + 1).fill(end)] };
  for (const knot of knots.slice(1, -1)) while (chain.knots.filter(value => value === knot).length < degree) {
    chain = insertExactSweepKnot(chain.points, chain.knots, knot, degree, budget);
    chain = { points: [reduceHomogeneous(chain.points[0], budget)], knots: chain.knots };
  }
  const [poles] = chain.points;
  return knots.slice(1).map((_, i) => reduceHomogeneous(poles.slice(degree * i, degree * i + degree + 1), budget));
}

/** Sufficient full-interval source clearance for a supported clamped degree 3–5 rational NURBS rail.
 * The caller owns knot multiplicity, nonplanarity and the independent fitted-solid proof.
 */
export function certifyRationalRail(poles: readonly Point[], weights: readonly number[], knots: readonly number[],
  paddedRadius: number, authoredInterior: readonly number[] = [], degree = 3,
  allowPiecewiseSeparation = false): 'clear' | 'uncertified' | 'discontinuous' {
  const scales = degreeScales[degree];
  if (!scales) return 'uncertified';
  const oneSpan = knots.length === 2 && poles.length === degree + 1;
  const twoSpans = degree === 3 && knots.length === 3 && poles.length >= 5 && poles.length <= 7;
  const multiSpan = knots.length >= 3 && authoredInterior.length === poles.length - (degree + 1)
    && hasSupportedMultiSpanInterior(knots, authoredInterior, degree);
  if ((!oneSpan && !twoSpans && !multiSpan) || knots.some((knot, i) => !Number.isFinite(knot) || (i > 0 && knot <= knots[i - 1]))
    || weights.length !== poles.length || !Number.isFinite(paddedRadius) || paddedRadius < 0
    || poles.some(point => point.length !== 3 || point.some(value => !Number.isFinite(value)))
    || weights.some(weight => !Number.isFinite(weight) || weight <= 0)) return 'uncertified';
  const budget = new ProofBudget();
  try {
    const exact = poles.flat().concat(weights, paddedRadius).map(binary64Dyadic);
    const exponent = exact.reduce((largest, value) => Math.max(largest, value.k), 0);
    const scale = budget.check(1n << BigInt(exponent));
    const values = exact.map(value => budget.check(value.m << BigInt(exponent - value.k)));
    const exactWeights = values.slice(3 * poles.length, -1);
    const useTwoSpanCubic = twoSpans && !multiSpan;
    const widths = useTwoSpanCubic ? exactWidths(knots, budget) : undefined;
    if (widths && (widths[0] <= 0n || widths[1] <= 0n)) return 'uncertified';
    if (widths && poles.length === 7 && !continuousJoin(values, exactWeights, 3, widths, budget, allowPiecewiseSeparation)) return 'discontinuous';
    const exactKnots = multiSpan ? exactKnotValues(knots, budget) : undefined;
    if (exactKnots) for (let i = 1; i + 1 < knots.length; i++) {
      const join = knots[i], last = authoredInterior.lastIndexOf(join);
      if (authoredInterior[last - (degree - 1)] !== join) continue;
      const left = budget.add(exactKnots[i], -exactKnots[i - 1]), right = budget.add(exactKnots[i + 1], -exactKnots[i]);
      if (!continuousJoin(values, exactWeights, last + 1, [left, right], budget, allowPiecewiseSeparation)) return 'discontinuous';
    }
    // Translate by the original first pole exactly. X and W share the same homogeneous scale.
    const points = poles.map((_, i) => axes.map(axis =>
      budget.multiply(exactWeights[i], budget.add(values[3 * i + axis], -values[axis])))
      .concat(budget.multiply(exactWeights[i], scale)));
    const spans = exactKnots
      ? extractSplineSpans(points, exactKnots, authoredInterior.map(knot => exactKnots[knots.indexOf(knot)]), degree, budget) : !widths ? [points]
      : poles.length === 5 ? extractSimpleKnotSpans(points, widths, budget)
        : poles.length === 6 ? extractDoubleKnotSpans(points, widths, budget) : [points.slice(0, 4), points.slice(3)];
    const velocities = spans.flatMap(span => {
      const spanWeights = span.map(point => point[3]);
      return transpose(velocityNumerators(span, spanWeights, derivative(spanWeights, budget), scales.velocity, budget));
    });
    const radius = values[values.length - 1];
    // Four proof ranges per span. Subdivision leaves the authored curve and the fit stations intact.
    const quarterPieces = spans.flatMap(span => splitHalf(span, budget).flatMap(half =>
      splitHalf(half, budget).map(piece => reduceHomogeneous(piece, budget))));
    const allClear = quarterPieces.every(piece => clears(piece, radius, scale, scales, budget));
    if (!allClear) return 'uncertified';
    // Compare every pair across the whole rail. Positive knot widths preserve coefficient directions.
    if (acute(velocities, budget)) return 'clear';
    if (!allowPiecewiseSeparation) return 'uncertified';
    // For >= 90 deg section-law arcs/rails (e.g. 180 deg semicircle, 270 deg major arc, #5992),
    // certify non-self-intersection via exact BigInt sub-range acuteness or slab separation.
    if (certifyPiecewiseRationalSeparation(quarterPieces, radius, scale, scales, budget)) return 'clear';
    const eighthPieces = quarterPieces.flatMap(piece => splitHalf(piece, budget).map(sub => reduceHomogeneous(sub, budget)));
    return certifyPiecewiseRationalSeparation(eighthPieces, radius, scale, scales, budget) ? 'clear' : 'uncertified';
  } catch (error) {
    if (error === budget) return 'uncertified';
    throw error;
  }
}
