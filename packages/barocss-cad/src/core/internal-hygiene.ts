import type { Curve } from '../types.js';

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
