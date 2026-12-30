import type { Curve, Point, Surface } from '../types.js';

/** Shared internal D1 evaluation state used by exact proof and trim diagnostics. */
export type EvaluatedD1State<T> =
  | { status: 'evaluated'; value: T }
  | { status: 'native-refused'; reason: string; nativeErrorName: string };

/** Shared internal D1 evaluation state without `nativeErrorName` (used by curve/surface proof diagnostics). */
export type SimpleD1State<T> =
  | { status: 'evaluated'; value: T }
  | { status: 'native-refused'; reason: string };

/** Shared internal D1 evaluation result with `kind: 'evaluated' | 'refused'`. */
export type KindD1Evaluation<T> =
  | { kind: 'evaluated'; result: T }
  | { kind: 'refused'; message: string };

/** Shared internal D1 state with `refused-c0` variant. */
export type C0RefusedD1State<T> =
  | { status: 'evaluated'; value: T }
  | { status: 'refused-c0'; name: string; reason: string; value: null };

/** Shared signed four-use topological edge use entry. */
export interface SignedEdgeUse {
  id: string;
  edgeId: string;
  vertexIds: [string, string];
  sense: 'forward' | 'reverse';
  interval: [number, number];
  pcurveId: string;
}

/** Shared four-use loop wrapper. */
export interface QuadUseLoop<U = SignedEdgeUse> {
  id: string;
  uses: [U, U, U, U];
}

/** Normalized quaternion multiplication (`[x, y, z, w]`). */
export function multiplyQuatNormalized(
  a: readonly [number, number, number, number],
  b: readonly [number, number, number, number],
): [number, number, number, number] {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  const x = aw * bx + ax * bw + ay * bz - az * by;
  const y = aw * by - ax * bz + ay * bw + az * bx;
  const z = aw * bz + ax * by - ay * bx + az * bw;
  const w = aw * bw - ax * bx - ay * by - az * bz;
  const m = Math.hypot(x, y, z, w);
  return m > 1e-12 ? [x / m, y / m, z / m, w / m] : [0, 0, 0, 1];
}

/** Dyadic chart interval `[index / 2^depth, (index + 1) / 2^depth]`. */
export function dyadicChartInterval(node: { readonly depth: number; readonly index: number }): {
  readonly depth: number;
  readonly index: number;
  readonly range: readonly [number, number];
} {
  const denominator = 2 ** node.depth;
  return Object.freeze({
    depth: node.depth,
    index: node.index,
    range: Object.freeze([node.index / denominator, (node.index + 1) / denominator] as const),
  });
}

/** Axis index (`0` for X, `1` for Y) of a cardinal 2D line segment, or `undefined` if oblique/zero. */
export function cardinalSegmentAxis(seg: { readonly a: readonly [number, number]; readonly b: readonly [number, number] }): 0 | 1 | undefined {
  return seg.a[1] === seg.b[1] && seg.a[0] !== seg.b[0] ? 0
    : seg.a[0] === seg.b[0] && seg.a[1] !== seg.b[1] ? 1
    : undefined;
}

/** Deep structural equality using `Object.is` for primitives and own enumerable keys for objects. */
export function isDeepSame(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => isDeepSame(x, b[i]));
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const x = a as Record<string, unknown>;
    const y = b as Record<string, unknown>;
    return Object.keys(x).length === Object.keys(y).length
      && Object.keys(x).every(k => Object.hasOwn(y, k) && isDeepSame(x[k], y[k]));
  }
  return Object.is(a, b);
}

/** Exact equality of two numeric arrays. */
export function equalNumberArrays(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

/** Parameter domain `[knots[degree], knots[controlPoints.length]]` of a NURBS curve. */
export function curveKnotDomain(curve: Curve): [number, number] {
  return [curve.knots[curve.degree], curve.knots[curve.controlPoints.length]];
}

/** Parameter domain `{ u0, u1, v0, v1 }` of a NURBS surface. */
export function surfaceKnotDomain(surface: Surface): { u0: number; u1: number; v0: number; v1: number } {
  const u0 = surface.knotsU[surface.degreeU];
  const u1 = surface.knotsU[surface.controlPoints.length];
  const v0 = surface.knotsV[surface.degreeV];
  const v1 = surface.knotsV[surface.controlPoints[0].length];
  return { u0, u1, v0, v1 };
}

/** Extract the coefficient-level structural view of a NURBS curve (excluding `id`). */
export function curveCoefficientBits(curve: Curve): {
  kind: Curve['kind'];
  degree: number;
  knots: number[];
  controlPoints: Point[];
  weights: number[];
} {
  return {
    kind: curve.kind,
    degree: curve.degree,
    knots: curve.knots,
    controlPoints: curve.controlPoints,
    weights: curve.weights,
  };
}

/** Safe 3D unit vector with fallback when length is non-finite or `<= 1e-12`. */
export function unitSafe3(v: Point, fallback: Point = [0, 0, 1]): Point {
  const m = Math.hypot(v[0], v[1], v[2]);
  if (!Number.isFinite(m) || m <= 1e-12) return fallback;
  return [v[0] / m, v[1] / m, v[2] / m];
}

/** Safe 2D unit vector returning `[0, 0]` on zero-length input. */
export function unit2Safe(x: number, y: number): [number, number] {
  const l = Math.hypot(x, y);
  return l > 0 ? [x / l, y / l] : [0, 0];
}

/** Type guard for a finite 3-tuple `Point`. */
export function isFinitePoint3(v: unknown): v is Point {
  return Array.isArray(v) && v.length === 3 && Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]);
}

/** 2D signed orientation determinant `(b - a) x (c - a)`. */
export function orient2D(a: readonly [number, number], b: readonly [number, number], c: readonly [number, number]): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

/** Sanitize an arbitrary string into a valid B-Rep ASCII identifier. */
export function safeBrepIdentifier(raw: string): string {
  const s = raw.replace(/[^A-Za-z0-9_-]/g, '_');
  return /^[A-Za-z_]/.test(s) ? s : `_${s}`;
}

/** Strip trailing `#<digits>` split suffix from a topological face name. */
export function stripFaceSplitSuffix(name: string): string {
  const h = name.lastIndexOf('#');
  return h >= 0 && /^\d+$/.test(name.slice(h + 1)) ? name.slice(0, h) : name;
}

/** Recursively freeze an object graph in place. */
export function deepFreezeObject<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const part of Object.values(value)) deepFreezeObject(part);
    Object.freeze(value);
  }
  return value;
}

const BINOMIAL_SMALL_TABLE = [
  [1],
  [1, 1],
  [1, 2, 1],
  [1, 3, 3, 1],
  [1, 4, 6, 4, 1],
  [1, 5, 10, 10, 5, 1],
] as const;

/** Binomial coefficient C(n, k) for small degrees `0 <= n <= 5`. */
export function binomialSmall(n: number, k: number): number {
  return BINOMIAL_SMALL_TABLE[n][k];
}

/** Exact BigInt binomial coefficient C(n, k). */
export function binomialBigInt(n: number, k: number): bigint {
  let value = 1n;
  for (let i = 1; i <= k; i++) value = value * BigInt(n + 1 - i) / BigInt(i);
  return value;
}

/** Quadratic-fit minimum of scalar function `f` over `[0, 1]`. */
export function minimumOnUnitSpan(f: (t: number) => number): number {
  const y0 = f(0), ym = f(0.5), y1 = f(1), A = 2 * (y1 + y0 - 2 * ym), B = y1 - y0 - A;
  const t = A > 0 ? -B / (2 * A) : -1;
  return Math.min(y0, y1, t > 0 && t < 1 ? f(t) : Infinity);
}

/** Dense Gaussian elimination with partial pivoting for `n x n` `Float64Array` linear systems. */
export function solveDenseLinearSystem(A: Float64Array[], b: Float64Array, n: number): Float64Array | null {
  const M = A.map(row => row.slice());
  const rhs = b.slice();
  for (let c = 0; c < n; c++) {
    let piv = c, best = Math.abs(M[c][c]);
    for (let r = c + 1; r < n; r++) {
      const v = Math.abs(M[r][c]);
      if (v > best) { best = v; piv = r; }
    }
    if (!(best > 1e-30)) return null;
    if (piv !== c) {
      const tmp = M[c]; M[c] = M[piv]; M[piv] = tmp;
      const tb = rhs[c]; rhs[c] = rhs[piv]; rhs[piv] = tb;
    }
    const mc = M[c], diag = mc[c], rc = rhs[c];
    for (let r = c + 1; r < n; r++) {
      const mr = M[r], f = mr[c] / diag;
      if (f === 0) continue;
      for (let k = c + 1; k < n; k++) mr[k] -= f * mc[k];
      rhs[r] -= f * rc;
    }
  }
  const x = new Float64Array(n);
  for (let r = n - 1; r >= 0; r--) {
    const mr = M[r];
    let s = rhs[r];
    for (let k = r + 1; k < n; k++) s -= mr[k] * x[k];
    x[r] = s / mr[r];
    if (!Number.isFinite(x[r])) return null;
  }
  return x;
}

/** Build a checked 3D dot product guarding against non-finite intermediates and product underflow. */
export function makeCheckedDot(
  finite: (n: number) => number,
  check: (condition: boolean, detail: string) => void,
): (a: Point, b: Point) => number {
  return (a: Point, b: Point): number =>
    finite(a.reduce((s, x, i) => {
      const product = finite(x * b[i]);
      check(x === 0 || b[i] === 0 || product !== 0, 'nonzero native dot-product term underflowed to zero');
      return finite(s + product);
    }, 0));
}

/** Build a checked 3D cross product using caller-supplied `finite` and `product` arithmetic guards. */
export function makeCheckedCross(
  finite: (n: number) => number,
  product: (a: number, b: number) => number,
): (a: Point, b: Point) => Point {
  return (a: Point, b: Point): Point => [
    finite(product(a[1], b[2]) - product(a[2], b[1])),
    finite(product(a[2], b[0]) - product(a[0], b[2])),
    finite(product(a[0], b[1]) - product(a[1], b[0])),
  ];
}

function visitIdentityContexts(value: unknown, key: string, result: Set<string>): void {
  if (typeof value === 'string') {
    if (key === 'id' || key === 'name' || /Ids?$/.test(key) || key === 'resultIdPrefix') result.add(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) visitIdentityContexts(item, key, result);
    return;
  }
  if (value && typeof value === 'object') {
    for (const [field, item] of Object.entries(value)) visitIdentityContexts(item, field, result);
  }
}

/** Collect identity strings (`id`, `name`, `*Id`, `*Ids`, `resultIdPrefix`) across copied own-data records. */
export function collectIdentityContexts(input: unknown): Set<string> {
  const result = new Set<string>();
  visitIdentityContexts(input, '', result);
  return result;
}

function visitIdAndNameFields(value: unknown, result: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) visitIdAndNameFields(item, result);
    return;
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (typeof item === 'string' && (key === 'id' || key.endsWith('Id') || key === 'name')) result.add(item);
      else if (key.endsWith('Ids') && Array.isArray(item)) {
        for (const entry of item) {
          if (typeof entry === 'string') result.add(entry);
        }
      } else visitIdAndNameFields(item, result);
    }
  }
}

/** Collect string values under `id`, `*Id`, `name`, and `*Ids` fields across a data tree. */
export function collectIdAndNameFields(input: unknown): Set<string> {
  const result = new Set<string>();
  visitIdAndNameFields(input, result);
  return result;
}

function visitIdSuffixFields(value: unknown, key: string, ids: Set<string>): void {
  if (typeof value === 'string') {
    if (key === 'id' || /Ids?$/.test(key)) ids.add(value);
  } else if (Array.isArray(value)) {
    for (const item of value) visitIdSuffixFields(item, key, ids);
  } else if (value !== null && typeof value === 'object') {
    for (const [field, item] of Object.entries(value)) visitIdSuffixFields(item, field, ids);
  }
}

/** Collect string values under `id`, `*Id`, and `*Ids` fields across a data tree. */
export function collectIdSuffixFields(input: unknown): Set<string> {
  const ids = new Set<string>();
  visitIdSuffixFields(input, '', ids);
  return ids;
}
