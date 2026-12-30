import type { Curve, Point } from '../types.js';

/** Shared internal D1 evaluation state used by exact proof and trim diagnostics. */
export type EvaluatedD1State<T> =
  | { status: 'evaluated'; value: T }
  | { status: 'native-refused'; reason: string; nativeErrorName: string };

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

/** Collect identity strings (`id`, `name`, `*Id`, `*Ids`, `resultIdPrefix`) across copied own-data records. */
export function collectIdentityContexts(input: unknown): Set<string> {
  const result = new Set<string>();
  const visit = (value: unknown, key = ''): void => {
    if (typeof value === 'string') {
      if (key === 'id' || key === 'name' || /Ids?$/.test(key) || key === 'resultIdPrefix') result.add(value);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(item => visit(item, key));
      return;
    }
    if (value && typeof value === 'object') {
      for (const [field, item] of Object.entries(value)) visit(item, field);
    }
  };
  visit(input);
  return result;
}
