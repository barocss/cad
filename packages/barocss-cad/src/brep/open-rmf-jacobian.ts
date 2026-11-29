import { binary64Dyadic } from '../core/dyadic.js';
import type { Curve } from '../types.js';

type Vector = bigint[];
type Polynomial = { degree: number[]; values: bigint[] };
const axes = [0, 1, 2];
const maximumBits = 16384;
const maximumWork = 500000;

class ProofBudget {
  private work = 0;
  check(value: bigint): bigint {
    if (++this.work > maximumWork || (value < 0n ? -value : value).toString(2).length > maximumBits)
      throw this;
    return value;
  }
  add(a: bigint, b: bigint): bigint { return this.check(a + b); }
  multiply(a: bigint, b: bigint): bigint { return this.check(a * b); }
}

function gcd(a: bigint, b: bigint, budget: ProofBudget): bigint {
  while (b) { const next = budget.check(a % b); a = b; b = next; }
  return a;
}

function commonIntegers(values: readonly number[], budget: ProofBudget): bigint[] {
  const exact = values.map(binary64Dyadic);
  const exponent = exact.reduce((largest, value) => Math.max(largest, value.k), 0);
  return exact.map(value => budget.check(value.m << BigInt(exponent - value.k)));
}

function subtract(a: Vector, b: Vector, budget: ProofBudget): Vector {
  return a.map((value, i) => budget.add(value, -b[i]));
}

function cross(a: Vector, b: Vector, budget: ProofBudget): Vector {
  return axes.map(i => budget.add(budget.multiply(a[(i + 1) % 3], b[(i + 2) % 3]),
    -budget.multiply(a[(i + 2) % 3], b[(i + 1) % 3])));
}

function dot(a: Vector, b: Vector, budget: ProofBudget): bigint {
  return a.reduce((sum, value, i) => budget.add(sum, budget.multiply(value, b[i])), 0n);
}

/** Exact knot insertion. One positive denominator scales all four tracks together. */
function insert(points: Vector[][], knots: bigint[], knot: bigint, budget: ProofBudget) {
  const span = knots.findIndex((value, i) => value <= knot && knots[i + 1] > knot);
  const multiplicity = knots.filter(value => value === knot).length;
  const ratios = Array.from({ length: 5 - multiplicity }, (_, j) => {
    const i = span - 4 + j, numerator = knot - knots[i], denominator = knots[i + 5] - knots[i];
    const divisor = gcd(numerator, denominator, budget);
    return { i, numerator: numerator / divisor, denominator: denominator / divisor };
  });
  const scale = ratios.reduce((value, ratio) =>
    budget.multiply(value / gcd(value, ratio.denominator, budget), ratio.denominator), 1n);
  const result = points.map(track => Array.from({ length: track.length + 1 }, (_, i) => {
    const ratio = ratios.find(value => value.i === i);
    if (ratio) {
      const a = budget.multiply(ratio.numerator, scale / ratio.denominator), b = scale - a;
      return track[i].map((value, axis) => budget.add(budget.multiply(a, value), budget.multiply(b, track[i - 1][axis])));
    }
    return track[i <= span - 5 ? i : i - 1].map(value => budget.multiply(value, scale));
  }));
  return { points: result, knots: [...knots.slice(0, span + 1), knot, ...knots.slice(span + 1)] };
}

function choose(n: number, k: number): bigint {
  let value = 1n;
  for (let i = 1; i <= k; i++) value = value * BigInt(n + 1 - i) / BigInt(i);
  return value;
}

function index(degree: number[], u: number, v: number, t: number): number {
  return (u * (degree[1] + 1) + v) * (degree[2] + 1) + t;
}

function coordinates(degree: number[], visit: (u: number, v: number, t: number) => void): void {
  for (let u = 0; u <= degree[0]; u++) for (let v = 0; v <= degree[1]; v++)
    for (let t = 0; t <= degree[2]; t++) visit(u, v, t);
}

/** Bernstein to power coefficients. No rounding or division is needed. */
function power(degree: number[], coefficients: bigint[], budget: ProofBudget): Polynomial {
  let values = coefficients;
  for (const axis of axes) {
    const previous = values;
    const next = previous.map(() => 0n);
    coordinates(degree, (u, v, t) => {
      const position = [u, v, t], k = position[axis];
      let sum = 0n;
      for (let i = 0; i <= k; i++) {
        position[axis] = i;
        const factor = choose(degree[axis], k) * choose(k, i) * ((k - i) % 2 ? -1n : 1n);
        sum = budget.add(sum, budget.multiply(previous[index(degree, ...position as [number, number, number])], factor));
      }
      next[index(degree, u, v, t)] = sum;
    });
    values = next;
  }
  return { degree, values };
}

function product(a: Polynomial, b: Polynomial, budget: ProofBudget): Polynomial {
  const degree = a.degree.map((value, i) => value + b.degree[i]);
  const values = Array<bigint>((degree[0] + 1) * (degree[1] + 1) * (degree[2] + 1)).fill(0n);
  coordinates(a.degree, (u, v, t) => coordinates(b.degree, (x, y, z) => {
    const at = index(degree, u + x, v + y, t + z);
    values[at] = budget.add(values[at], budget.multiply(a.values[index(a.degree, u, v, t)], b.values[index(b.degree, x, y, z)]));
  }));
  return { degree, values };
}

function difference(a: Polynomial, b: Polynomial, budget: ProofBudget): Polynomial {
  return { degree: a.degree, values: a.values.map((value, i) => budget.add(value, -b.values[i])) };
}

/** Exact, strictly positive Bernstein hull on the whole parameter box. */
function positive(polynomial: Polynomial, budget: ProofBudget): boolean {
  const { degree } = polynomial;
  let values = polynomial.values;
  for (const axis of axes) {
    const n = degree[axis], denominator = Array.from({ length: n + 1 }, (_, k) => choose(n, k))
      .reduce((value, divisor) => budget.multiply(value / gcd(value, divisor, budget), divisor), 1n);
    const previous = values;
    const next = previous.map(() => 0n);
    coordinates(degree, (u, v, t) => {
      const position = [u, v, t], i = position[axis];
      let sum = 0n;
      for (let k = 0; k <= i; k++) {
        position[axis] = k;
        const factor = choose(i, k) * (denominator / choose(n, k));
        sum = budget.add(sum, budget.multiply(previous[index(degree, ...position as [number, number, number])], factor));
      }
      next[index(degree, u, v, t)] = sum;
    });
    values = next;
  }
  return values.every(value => value > 0n);
}

function spanIsInjective(points: Vector[][], rows: Vector[], budget: ProofBudget): boolean {
  const columns = [
    { degree: [0, 1, 5], at: (_u: number, v: number, t: number) => subtract(points[v ? 2 : 1][t], points[v ? 3 : 0][t], budget) },
    { degree: [1, 0, 5], at: (u: number, _v: number, t: number) => subtract(points[u ? 2 : 3][t], points[u ? 1 : 0][t], budget) },
    { degree: [1, 1, 4], at: (u: number, v: number, t: number) => {
      // Each span uses local t. A positive rescaling of this column preserves all principal-minor signs.
      const track = points[u ? (v ? 2 : 1) : (v ? 3 : 0)];
      return subtract(track[t + 1], track[t], budget).map(value => budget.multiply(5n, value));
    } },
  ];
  const jacobian = rows.map(row => columns.map(column => {
    const coefficients: bigint[] = [];
    coordinates(column.degree, (u, v, t) => coefficients.push(dot(row, column.at(u, v, t), budget)));
    return power(column.degree, coefficients, budget);
  }));
  if (!axes.every(i => positive(jacobian[i][i], budget))) return false;
  const minor = (i: number, j: number, a: number, b: number) => difference(
    product(jacobian[i][a], jacobian[j][b], budget), product(jacobian[i][b], jacobian[j][a], budget), budget);
  if (![[0, 1], [0, 2], [1, 2]].every(([i, j]) => positive(minor(i, j, i, j), budget))) return false;
  const first = product(jacobian[0][0], minor(1, 2, 1, 2), budget);
  const second = product(jacobian[0][1], minor(1, 2, 0, 2), budget);
  const third = product(jacobian[0][2], minor(1, 2, 0, 1), budget);
  return positive(difference(difference(first, second, budget),
    { degree: third.degree, values: third.values.map(value => -value) }, budget), budget);
}

/** Sufficient global embedding proof; false means unproved, not self-intersecting. */
export function fittedSweepIsInjective(tracks: readonly Curve[]): boolean {
  if (tracks.length !== 4) return false;
  const knots = tracks[0].knots, count = tracks[0].controlPoints.length;
  const breaks = [...new Set(knots)];
  if (count < 6 || count > 16 || knots.length !== count + 6 || breaks.length < 2 || breaks.length > 4
    || knots.some((value, i) => !Number.isFinite(value) || (i > 0 && value < knots[i - 1]))
    || knots.filter(value => value === breaks[0]).length !== 6
    || knots.filter(value => value === breaks[breaks.length - 1]).length !== 6
    || breaks.slice(1, -1).some(value => knots.filter(knot => knot === value).length > 4)
    || tracks.some(track => track.degree !== 5 || track.controlPoints.length !== count || track.knots.length !== knots.length
      || track.knots.some((value, i) => value !== knots[i]) || track.weights.length !== count || track.weights.some(value => value !== 1)
      || track.controlPoints.some(point => point.length !== 3 || point.some(value => !Number.isFinite(value))))) return false;
  const budget = new ProofBudget();
  try {
    const integers = commonIntegers(tracks.flatMap(track => track.controlPoints.flat()), budget);
    let offset = 0;
    let points = tracks.map(track => track.controlPoints.map(() => integers.slice(offset, offset += 3)));
    let exactKnots = commonIntegers(knots, budget);
    const a = subtract(points[1][0], points[0][0], budget), b = subtract(points[3][0], points[0][0], budget);
    const normal = cross(a, b, budget), rows = [cross(b, normal, budget), cross(normal, a, budget), normal];
    if (dot(normal, normal, budget) === 0n) return false;
    for (const knot of [...new Set(exactKnots)].slice(1, -1)) while (exactKnots.filter(value => value === knot).length < 5) {
      const inserted = insert(points, exactKnots, knot, budget);
      points = inserted.points; exactKnots = inserted.knots;
    }
    // The same invertible output transform is used on every span. All seven positive
    // principal minors certify a P-matrix Jacobian on the original rectangular box;
    // the Gale-Nikaido univalence theorem then gives global, not only local, injectivity.
    return breaks.slice(1).every((_, i) => spanIsInjective(points.map(track => track.slice(i * 5, i * 5 + 6)), rows, budget));
  } catch (error) {
    if (error === budget) return false;
    throw error;
  }
}
