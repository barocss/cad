import type { Curve, Point } from '../types.js';

type Interval = readonly [number, number];
type Vector = readonly Interval[];
interface Net { degree: number[]; points: Vector[] }
interface Cell { net: Net; depth: number }
const axes = [0, 1, 2];
const volumeDegree = [1, 1, 5];
const minimum = (values: readonly number[]) => values.reduce((a, b) => Math.min(a, b), Infinity);
const maximum = (values: readonly number[]) => values.reduce((a, b) => Math.max(a, b), -Infinity);
const buffer = new DataView(new ArrayBuffer(8));
const limit = 120000;

/** One representable step outwards, including signed zero and subnormal results. */
function next(value: number, up: boolean): number {
  if (Number.isNaN(value) || value === (up ? Infinity : -Infinity)) return value;
  if (value === 0) return up ? Number.MIN_VALUE : -Number.MIN_VALUE;
  buffer.setFloat64(0, value);
  buffer.setBigUint64(0, buffer.getBigUint64(0) + ((value > 0) === up ? 1n : -1n));
  return buffer.getFloat64(0);
}
const scalar = (value: number): Interval => [value, value];
const add = (a: Interval, b: Interval): Interval => [next(a[0] + b[0], false), next(a[1] + b[1], true)];
const neg = (a: Interval): Interval => [-a[1], -a[0]];
const sub = (a: Interval, b: Interval): Interval => add(a, neg(b));
function multiply(a: Interval, b: Interval): Interval {
  const products = [a[0] * b[0], a[0] * b[1], a[1] * b[0], a[1] * b[1]];
  return [next(minimum(products), false), next(maximum(products), true)];
}
function divide(a: Interval, b: Interval): Interval {
  if (b[0] <= 0 && b[1] >= 0) throw new Error('interval');
  return multiply(a, [next(1 / b[1], false), next(1 / b[0], true)]);
}
const finite = (value: Interval) => value.every(Number.isFinite);
const vector = (p: Point): Vector => p.map(scalar);
const vadd = (a: Vector, b: Vector): Vector => a.map((x, i) => add(x, b[i]));
const vsub = (a: Vector, b: Vector): Vector => a.map((x, i) => sub(x, b[i]));
const times = (a: Vector, k: Interval): Vector => a.map(x => multiply(x, k));
const blend = (a: Vector, b: Vector, t: Interval): Vector => vadd(times(a, sub(scalar(1), t)), times(b, t));
const middle = (i: Interval) => i[0] / 2 + i[1] / 2;
const at = (degree: number[], q: number[]) => (q[0] * (degree[1] + 1) + q[1]) * (degree[2] + 1) + q[2];
function visit(degree: number[], callback: (q: number[]) => void): void {
  for (let u = 0; u <= degree[0]; u++) for (let w = 0; w <= degree[1]; w++)
    for (let t = 0; t <= degree[2]; t++) callback([u, w, t]);
}

/** Every arithmetic operation is enclosed; original binary64 poles/knots are exact inputs. */
function spanNets(tracks: readonly Curve[]): Net[] {
  let knots = [...tracks[0].knots], points = tracks.map(c => c.controlPoints.map(vector));
  const breaks = [...new Set(knots)];
  for (const knot of breaks.slice(1, -1)) while (knots.filter(x => x === knot).length < 5) {
    const before = knots;
    const k = before.findIndex((x, i) => x <= knot && before[i + 1] > knot);
    const count = before.filter(x => x === knot).length;
    points = points.map(row => Array.from({ length: row.length + 1 }, (_, i) => {
      if (i <= k - 5) return row[i];
      if (i > k - count) return row[i - 1];
      const alpha = divide(sub(scalar(knot), scalar(before[i])), sub(scalar(before[i + 5]), scalar(before[i])));
      return blend(row[i - 1], row[i], alpha);
    }));
    knots = before.slice(0, k + 1).concat(knot, before.slice(k + 1));
  }
  return breaks.slice(1).map((_, span) => {
    const result: Vector[] = [];
    visit(volumeDegree, ([u, w, t]) => result.push(points[u ? (w ? 2 : 1) : (w ? 3 : 0)][span * 5 + t]));
    return { degree: volumeDegree, points: result };
  });
}
function reduce(net: Net, axis: number, value: Interval): Net {
  const degree = net.degree.slice(); degree[axis]--;
  const points: Vector[] = [];
  visit(degree, q => {
    const peer = q.slice(); peer[axis]++;
    points.push(blend(net.points[at(net.degree, q)], net.points[at(net.degree, peer)], value));
  });
  return { degree, points };
}
function evaluate(net: Net, values: readonly Interval[]): Vector {
  let value = net;
  for (const axis of axes) while (value.degree[axis]) value = reduce(value, axis, values[axis]);
  return value.points[0];
}
function derivative(net: Net, axis: number): Net {
  const degree = net.degree.slice(), n = degree[axis]--, points: Vector[] = [];
  visit(degree, q => {
    const peer = q.slice(); peer[axis]++;
    points.push(times(vsub(net.points[at(net.degree, peer)], net.points[at(net.degree, q)]), scalar(n)));
  });
  return { degree, points };
}
function bounds(net: Net): Vector {
  return axes.map(i => [minimum(net.points.map(p => p[i][0])), maximum(net.points.map(p => p[i][1]))]);
}
function restrict(net: Net, axis: number, side: 0 | 1): Net {
  let value = net;
  while (value.degree[axis]) value = reduce(value, axis, scalar(side));
  return value;
}
function split(net: Net, axis: number): [Net, Net] {
  const low: Vector[] = [], high: Vector[] = [], degree = net.degree;
  visit(degree, q => {
    const count = degree[axis], row: Vector[] = [];
    for (let i = 0; i <= count; i++) { const p = q.slice(); p[axis] = i; row.push(net.points[at(degree, p)]); }
    const left = [row[0]], right = [row[count]];
    for (let n = count; n > 0; n--) {
      for (let i = 0; i < n; i++) row[i] = blend(row[i], row[i + 1], scalar(.5));
      left.push(row[0]); right.push(row[n - 1]);
    }
    low.push(left[q[axis]]); high.push(right[count - q[axis]]);
  });
  return [{ degree, points: low }, { degree, points: high }];
}
function determinant(columns: readonly Vector[]): Interval {
  const [a, b, c] = columns;
  return axes.reduce((sum, i) => add(sum, multiply(a[i], sub(multiply(b[(i + 1) % 3], c[(i + 2) % 3]),
    multiply(b[(i + 2) % 3], c[(i + 1) % 3])))), scalar(0));
}
class Budget {
  private used = 0;
  take(): void { if (++this.used > limit) throw this; }
}
function positiveJacobian(net: Net, budget: Budget): boolean {
  const cells: Cell[] = [{ net, depth: 0 }];
  while (cells.length) {
    budget.take(); const cell = cells.pop()!;
    const d = determinant(axes.map(axis => bounds(derivative(cell.net, axis))));
    if (d[0] > 0 && finite(d)) continue;
    if (d[1] <= 0 || cell.depth >= 15) return false;
    split(cell.net, cell.depth % 3).forEach(child => cells.push({ net: child, depth: cell.depth + 1 }));
  }
  return true;
}
function excludesBoundary(nets: readonly Net[], point: Point, budget: Budget): boolean {
  const cells: Cell[] = nets.flatMap(net => axes.flatMap(axis => [0, 1].map(side =>
    ({ net: restrict(net, axis, side as 0 | 1), depth: 0 }))));
  // Span interfaces are included. This is stronger than excluding only the stock boundary.
  while (cells.length) {
    budget.take(); const cell = cells.pop()!, box = bounds(cell.net);
    if (box.some((range, i) => point[i] < range[0] || point[i] > range[1])) continue;
    if (cell.depth >= 60) return false;
    const choices = axes.filter(axis => cell.net.degree[axis] > 0);
    if (!choices.length) return false;
    split(cell.net, choices[cell.depth % choices.length]).forEach(net => cells.push({ net, depth: cell.depth + 1 }));
  }
  return true;
}
function inverse(columns: readonly number[][]): number[][] | undefined {
  const cross = (a: number[], b: number[]) => axes.map(i => a[(i + 1) % 3] * b[(i + 2) % 3] - a[(i + 2) % 3] * b[(i + 1) % 3]);
  const dot = (a: number[], b: number[]) => a.reduce((sum, x, i) => sum + x * b[i], 0);
  const [a, b, c] = columns, d = dot(a, cross(b, c));
  if (!Number.isFinite(d) || d === 0) return;
  const rows = [cross(b, c), cross(c, a), cross(a, b)].map(row => row.map(x => x / d));
  if (!rows.flat().every(Number.isFinite)) return;
  const certified = determinant(axes.map(j => rows.map(row => scalar(row[j]))));
  if (finite(certified) && (certified[0] > 0 || certified[1] < 0)) return rows;
}
function candidate(net: Net, target: Point, budget: Budget): number[] | undefined {
  const derivatives = axes.map(axis => derivative(net, axis));
  let x = [.5, .5, .5];
  for (let i = 0; i < 24; i++) {
    budget.take(); const values = x.map(scalar), point = evaluate(net, values).map(middle);
    const rows = inverse(derivatives.map(d => evaluate(d, values).map(middle)));
    if (!rows) return;
    const change = rows.map(row => row.reduce((sum, value, j) => sum + value * (target[j] - point[j]), 0));
    x = x.map((value, j) => value + change[j]);
    if (x.some(value => !Number.isFinite(value) || value < -1 || value > 2)) return;
    if (maximum(change.map(Math.abs)) < 1e-12) return x;
  }
}
/** K(X) strictly inside X proves a real, strictly interior preimage of the unchanged point. */
function interiorRoot(net: Net, point: Point, budget: Budget): boolean {
  const x = candidate(net, point, budget);
  if (!x || x.some(value => !(value > 0 && value < 1))) return false;
  const values = x.map(scalar), derivatives = axes.map(axis => derivative(net, axis));
  const rows = inverse(derivatives.map(d => evaluate(d, values).map(middle)));
  if (!rows) return false;
  const residual = vsub(evaluate(net, values), vector(point));
  const radius = minimum(x.map(value => Math.min(value, 1 - value))) / 4;
  if (!(radius > 0)) return false;
  const box = x.map(value => [next(value - radius, false), next(value + radius, true)] as Interval);
  if (box.some(range => !(range[0] > 0 && range[1] < 1))) return false;
  const jacobian = derivatives.map(d => evaluate(d, box));
  return axes.every(i => {
    budget.take();
    const base = sub(scalar(x[i]), rows[i].reduce((sum, value, j) => add(sum, multiply(scalar(value), residual[j])), scalar(0)));
    const image = axes.reduce((sum, j) => {
      const a = sub(scalar(i === j ? 1 : 0), rows[i].reduce((r, value, k) => add(r,
        multiply(scalar(value), jacobian[j][k])), scalar(0)));
      return add(sum, multiply(a, sub(box[j], scalar(x[j]))));
    }, base);
    return finite(image) && image[0] > box[i][0] && image[1] < box[i][1];
  });
}

/** Optional bounded proof only. No geometric tolerance or approximate classifier result is used. */
export function prepareFittedVolumeIntervals(tracks: readonly Curve[]): ((point: Point) => boolean) | undefined {
  const budget = new Budget();
  try {
    const nets = spanNets(tracks);
    if (nets.some(net => !positiveJacobian(net, budget))) return;
    return point => {
      if (point.length !== 3 || point.some(value => !Number.isFinite(value))) return false;
      try {
        budget.take();
        // Nonzero degree follows from a positive preimage, positive Jacobian everywhere,
        // and absence of all boundary preimages. The exact oriented shell is bound by the caller.
        return nets.some(net => interiorRoot(net, point, budget)) && excludesBoundary(nets, point, budget);
      } catch (error) { if (error === budget || error instanceof Error && error.message === 'interval') return false; throw error; }
    };
  } catch (error) { if (error === budget || error instanceof Error && error.message === 'interval') return; throw error; }
}
