import { binary64Dyadic } from '../core/dyadic.js';
import { curveEvaluator } from '../core/math.js';
import { dot, dotSub } from '../core/vec3.js';
import type { Point } from '../types.js';
import type { Brep, BrepEdge, BrepFace } from './brep-core.js';
import { createRectangularIsoBinder, NativeIsoBudgetError } from './brep-hidden-native-iso-binding.js';
import { segmentKey, type BrepMesh } from './brep-tessellate.js';

type Plane = { o: Point; n: Point };
type Homogeneous = readonly [bigint, bigint, bigint, bigint];

function triple(a: Homogeneous, b: Homogeneous, t: readonly bigint[]): bigint {
  return (a[1] * b[2] - a[2] * b[1]) * t[0]
    + (a[2] * b[0] - a[0] * b[2]) * t[1]
    + (a[0] * b[1] - a[1] * b[0]) * t[2];
}

/** Exact sign coefficients of det(Q', R, [toward,0], Q) on the circular boundary.
 * Q and R are the homogeneous quadratic boundary and first inward rows.
 * The determinant gives the normal sign before applying V direction and face sense.
 */
function rimFacing(boundary: readonly Point[], inward: readonly Point[], weights: readonly number[], toward: Point): bigint[] {
  const dyadics = [1, ...weights, ...toward, ...boundary.flat(), ...inward.flat()].map(binary64Dyadic);
  const shift = dyadics.reduce((max, v) => Math.max(max, v.k), 0);
  const [one, ...values] = dyadics.map(v => v.m << BigInt(shift - v.k));
  const t = values.slice(6, 9);
  const poles = (start: number): Homogeneous[] => Array.from({ length: 3 }, (_, i) => {
    const w = values[start + i], p = 9 + 3 * (start + i);
    return [w * values[p], w * values[p + 1], w * values[p + 2], w * one];
  });
  const q = poles(0), r = poles(3);
  const derivative = ([a, b]: readonly Homogeneous[]): Homogeneous => [b[0] - a[0], b[1] - a[1], b[2] - a[2], b[3] - a[3]];
  const d = [derivative([q[0], q[1]]), derivative([q[1], q[2]])]; // The factor two is positive.
  const choose2 = [1n, 2n, 1n], commonOverChoose5 = [10n, 2n, 1n, 1n, 2n, 10n];
  const coefficients = Array<bigint>(6).fill(0n);
  for (const [i, a] of d.entries()) for (const [j, b] of r.entries()) for (const [k, c] of q.entries()) {
    const det = triple(a, b, t) * c[3] - triple(a, c, t) * b[3] + triple(b, c, t) * a[3];
    coefficients[i + j + k] += det * choose2[j] * choose2[k] * commonOverChoose5[i + j + k];
  }
  return coefficients;
}

function isolateRoot(coefficients: bigint[]): number | undefined {
  if (coefficients.some(c => c === 0n)) return;
  const positive = coefficients[0] > 0n;
  if (coefficients.slice(1).filter((c, i) => (c > 0n) !== (coefficients[i] > 0n)).length !== 1) return;
  let a = 0, b = 1;
  for (let i = 0; i < 48; i++) {
    const middle = (a + b) / 2, levels = [coefficients];
    for (let n = 5; n > 0; n--) {
      const row = levels[levels.length - 1];
      levels.push(row.slice(0, n).map((x, j) => x + row[j + 1]));
    }
    const value = levels[5][0];
    if (value === 0n) return middle;
    if ((value > 0n) === positive) {
      a = middle;
      coefficients = levels.map((row, j) => row[row.length - 1] << BigInt(5 - j)).reverse();
    } else {
      b = middle;
      coefficients = levels.map((row, j) => row[0] << BigInt(5 - j));
    }
  }
  return (a + b) / 2;
}

function isUniqueBoundary(mesh: BrepMesh, side: BrepFace, samples: Float64Array, offset: number): boolean {
  const face = mesh.faces.find(f => f.faceId === side.id);
  if (!face) return false;
  const matches = (vertex: number, at: number) => {
    const p = 3 * vertex, x = mesh.positions;
    return x[p] === samples[at] && x[p + 1] === samples[at + 1] && x[p + 2] === samples[at + 2];
  };
  let uses = 0;
  for (let i = face.indexOffset; i < face.indexOffset + face.indexCount; i += 3) {
    for (let k = 0; k < 3; k++) {
      const p = mesh.indices[i + k], q = mesh.indices[i + (k + 1) % 3];
      if ((matches(p, offset) && matches(q, offset + 3)) || (matches(q, offset) && matches(p, offset + 3))) {
        if (++uses > 1) return false;
      }
    }
  }
  return uses === 1;
}

/** Join the rim and the mesh contour at their shared native tangency. */
export function createLoftRimBinder(toward: Point) {
  const binder = createRectangularIsoBinder();
  return (brep: Brep, edge: BrepEdge, side: BrepFace, cap: BrepFace, plane: Plane, stations: readonly number[], samples: Float64Array, mesh: BrepMesh) => {
    if (dot(plane.n, toward) >= -1e-9 || cap.loops.length !== 1 || cap.surface.kind !== 'surface'
      || edge.curve.controlPoints.length !== 3 || stations.length * 3 !== samples.length) return;
    let boundary;
    try { boundary = binder.solidCapBoundary(brep, edge, side, cap); }
    catch (error) { if (error instanceof NativeIsoBudgetError) return; throw error; }
    if (!boundary || (boundary.side !== 0 && boundary.side !== 2)) return;
    const s = boundary.originalSurface;
    if (s.degreeU !== 2 || s.controlPoints.length !== 3) return;
    const last = s.controlPoints[0].length - 1;
    const at = boundary.side === 0 ? 0 : last, next = boundary.side === 0 ? 1 : last - 1;
    const points = s.controlPoints.map(row => row[at]), inside = s.controlPoints.map(row => row[next]);
    const distance = (p: Point) => dotSub(p, plane.o, plane.n), eps = boundary.coefficientRoundoffMM * 4;
    if (points.some(p => Math.abs(distance(p)) > eps) || inside.some(p => distance(p) >= -eps)
      || brep.faces.some(f => f.surface.kind !== 'surface' || f.surface.controlPoints.some(row => row.some(p => distance(p) > eps)))) return;
    const weights = [at, next].flatMap(k => s.weights.map(row => row[k]));
    const signs = rimFacing(points, inside, weights, toward), u = isolateRoot(signs);
    if (u === undefined) return;
    const { direction, edgeDomain: [a, b] } = boundary.parameters;
    const fraction = direction === 1 ? u : 1 - u, t = a + (b - a) * fraction;
    const i = stations.findIndex((x, k) => x < t && t < stations[k + 1]);
    if (i < 0 || !isUniqueBoundary(mesh, side, samples, i * 3)) return;
    const point = curveEvaluator(edge.curve)(t);
    const orientation = (boundary.side === 0 ? 1 : -1) * (side.sense === 'forward' ? 1 : -1);
    const frontBefore = (signs[direction === 1 ? 0 : 5] > 0n) === (orientation === 1);
    const key = segmentKey(samples.subarray(i * 3, i * 3 + 3), samples.subarray(i * 3 + 3, i * 3 + 6));
    return { point, key, frontBefore };
  };
}
