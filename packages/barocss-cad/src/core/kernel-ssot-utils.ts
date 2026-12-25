import { clamp } from './vec3.js';
// Layer 0 shared geometric & topological Single-Source-of-Truth (SSOT) kernel utilities (#3775).
// Pure math/topology primitives with zero upward layer dependencies.

const TAU = 2 * Math.PI;

/**
 * Compute the minimal covering circular angular span (in `[0, 2π]`) of a set of angles (radians)
 * using the largest-circular-gap complement (`2π - maxGap`).
 * Immune to `±π` and `0 / 2π` branch-cut discontinuities.
 */
export function computeUnwrappedArcSpan(angles: readonly number[]): number {
  const norm: number[] = [];
  for (let i = 0; i < angles.length; i++) {
    const a = angles[i];
    if (!Number.isFinite(a)) continue;
    const wrapped = ((a % TAU) + TAU) % TAU;
    norm.push(wrapped);
  }
  if (norm.length < 2) return 0;
  norm.sort((a, b) => a - b);
  let maxGap = norm[0] + TAU - norm[norm.length - 1];
  for (let i = 1; i < norm.length; i++) {
    const gap = norm[i] - norm[i - 1];
    if (gap > maxGap) maxGap = gap;
  }
  const span = TAU - maxGap;
  return span > 0 ? Math.min(span, TAU) : 0;
}

/**
 * Symmetrically bind manifold half-edge/side mate pair `(i, j)` in `mate`, refusing
 * non-manifold overwrites whenever either slot is already paired (`mate[slot] >= 0`)
 * or `i === j` / out-of-bounds.
 *
 * When `onNonManifold` is provided, it is invoked with `(occupiedSlot, existingMate, attemptedMate)`
 * before returning `false` (allowing callers to throw domain-specific errors such as `SewError` / `BrepError`).
 */
export function bindSymmetricMate(
  mate: Int32Array | number[],
  i: number,
  j: number,
  onNonManifold?: (occupiedSlot: number, existingMate: number, attemptedMate: number) => never | void,
): boolean {
  if (i < 0 || j < 0 || i >= mate.length || j >= mate.length || i === j) {
    onNonManifold?.(i, mate[i] ?? -1, j);
    return false;
  }
  if (mate[i] >= 0) {
    onNonManifold?.(i, mate[i], j);
    return false;
  }
  if (mate[j] >= 0) {
    onNonManifold?.(j, mate[j], i);
    return false;
  }
  mate[i] = j;
  mate[j] = i;
  return true;
}

export type UvLoopOrientation = 'valid' | 'degenerate' | 'inverted';

export interface UvLoopOrientationResult {
  readonly orientation: UvLoopOrientation;
  /** Raw shoelace `2 * signedArea` in UV parameter space (`> 0` CCW, `< 0` CW). */
  readonly twiceSignedArea: number;
  /** Expected-sense-aligned `2 * signedArea` (`> 0` valid, `< 0` inverted). */
  readonly orientedTwiceArea: number;
}

/**
 * Classify a sampled 2D UV trim loop into `'valid' | 'degenerate' | 'inverted'` under the exact
 * B-Rep loop/face-sense orientation contract:
 * - `'forward'` face (`n = +Su × Sv`): `'outer'` is CCW (`+`), `'inner'` is CW (`-`).
 * - `'reversed'` face (`n = -Su × Sv`): `'outer'` is CW (`-`), `'inner'` is CCW (`+`).
 *
 * Uses origin-shifted shoelace summation for floating-point stability on far-from-origin UV domains.
 */
export function classifyUvLoopOrientation(
  uvLoop: readonly (readonly [number, number])[],
  loopKind: 'outer' | 'inner' = 'outer',
  faceSense: 'forward' | 'reversed' = 'forward',
  eps = 1e-12,
): UvLoopOrientationResult {
  const safeEps = Number.isFinite(eps) && eps >= 0 ? eps : 1e-12;
  if (uvLoop.length < 3) {
    return { orientation: 'degenerate', twiceSignedArea: 0, orientedTwiceArea: 0 };
  }
  const u0 = uvLoop[0][0];
  const v0 = uvLoop[0][1];
  if (!Number.isFinite(u0) || !Number.isFinite(v0)) {
    return { orientation: 'degenerate', twiceSignedArea: 0, orientedTwiceArea: 0 };
  }
  let twiceArea = 0;
  for (let i = 0; i < uvLoop.length; i++) {
    const a = uvLoop[i];
    const b = uvLoop[(i + 1) % uvLoop.length];
    if (
      !Number.isFinite(a[0]) || !Number.isFinite(a[1])
      || !Number.isFinite(b[0]) || !Number.isFinite(b[1])
    ) {
      return { orientation: 'degenerate', twiceSignedArea: 0, orientedTwiceArea: 0 };
    }
    twiceArea += (a[0] - u0) * (b[1] - v0) - (b[0] - u0) * (a[1] - v0);
  }
  const expectedSign = (loopKind === 'inner' ? -1 : 1) * (faceSense === 'reversed' ? -1 : 1);
  const oriented = twiceArea * expectedSign;
  if (!Number.isFinite(oriented) || Math.abs(oriented) < safeEps) {
    return { orientation: 'degenerate', twiceSignedArea: twiceArea, orientedTwiceArea: oriented };
  }
  if (oriented < 0) {
    return { orientation: 'inverted', twiceSignedArea: twiceArea, orientedTwiceArea: oriented };
  }
  return { orientation: 'valid', twiceSignedArea: twiceArea, orientedTwiceArea: oriented };
}

/**
 * Propagate caller modeling tolerance into geometric degeneracy / curve-collapse thresholds
 * without hardcoded large relative constants that misclassify oblique large-radius segments.
 */
export function resolveCollapseTolerance(
  baseTol: number,
  radiusOrSpan: number,
  relativeFloor = 1e-9,
): number {
  const safeBase = Number.isFinite(baseTol) && baseTol > 0 ? baseTol : 1e-6;
  const safeSpan = Number.isFinite(radiusOrSpan) ? Math.abs(radiusOrSpan) : 0;
  const safeRel = Number.isFinite(relativeFloor) && relativeFloor >= 0 ? relativeFloor : 1e-9;
  return Math.max(safeBase, safeRel * safeSpan);
}

/**
 * Compute dynamic shrink-aware barrier margin for orientation/inversion barriers:
 * scales linearly (`dimensionOrder = 1`, axis-order) or quadratically (`dimensionOrder = 2`,
 * signed area) with `lengthScaleRatio ∈ [1e-6, 1]` so large shrink edits never bias converged
 * solutions against an inflated initial-area margin.
 */
export function resolveDynamicBarrierMargin(
  baseScale: number,
  lengthScaleRatio = 1,
  dimensionOrder: 1 | 2 = 2,
  fraction = 0.015,
  minMargin = 1e-7,
  maxFraction = 0.1,
): number {
  const safeBase = Number.isFinite(baseScale) && baseScale > 0 ? baseScale : 1;
  const clampedRatio = clamp(Number.isFinite(lengthScaleRatio) ? lengthScaleRatio : 1, 1e-6, 1);
  const scaleMult = dimensionOrder === 1 ? clampedRatio : clampedRatio * clampedRatio;
  const refScale = Math.max(1e-6, safeBase * scaleMult);
  return Math.min(maxFraction * refScale, Math.max(minMargin, fraction * refScale));
}

/** Build an `id -> item` lookup `Map` from any array of `{ id: string }` entities. */
export function indexById<T extends { readonly id: string }>(items: readonly T[]): Map<string, T> {
  const map = new Map<string, T>();
  for (let i = 0; i < items.length; i++) map.set(items[i].id, items[i]);
  return map;
}

/** Build an `id -> item[field]` lookup `Map` from any array of `{ id: string }` entities. */
export function indexFieldById<T extends { readonly id: string }, K extends keyof T>(
  items: readonly T[],
  field: K,
): Map<string, T[K]> {
  const map = new Map<string, T[K]>();
  for (let i = 0; i < items.length; i++) map.set(items[i].id, items[i][field]);
  return map;
}

/** Recursively freeze plain object/array trees in place. */
export function freezeDeep<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freezeDeep(child);
  }
  return value;
}

/** Return a reversed shallow copy of `arr` without mutating the input. */
export function reverseCopy<T>(arr: readonly T[]): T[] {
  const n = arr.length;
  const out = new Array<T>(n);
  for (let i = 0; i < n; i++) out[i] = arr[n - 1 - i];
  return out;
}

/** Append `value` to `map.get(key)`, initializing a new array if absent. */
export function appendToMapArray<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/** Add `value` to `map.get(key)`, initializing a new `Set` if absent. */
export function addToMapSet<K, V>(map: Map<K, Set<V>>, key: K, value: V): void {
  let set = map.get(key);
  if (!set) { set = new Set(); map.set(key, set); }
  set.add(value);
}

/** Increment an integer counter stored in `map` at `key` (defaulting to `0`). */
export function incMapCount<K>(map: Map<K, number>, key: K, delta = 1): number {
  const next = (map.get(key) ?? 0) + delta;
  map.set(key, next);
  return next;
}

/** Type guard for finite JavaScript numbers. */
export const isFiniteNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Type guard for non-null, non-array object records. */
export const isPlainRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

/** Exact binomial coefficient C(n, k) for small non-negative integers. */
export function binomialCoeff(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  let value = 1;
  for (let i = 1; i <= k; i++) value = (value * (n - i + 1)) / i;
  return value;
}

/** Checked finite/product/quotient arithmetic bound to a caller-supplied refusal callback. */
export function makeCheckedArithmetic(fail: (detail: string) => never) {
  const finite = (value: number): number => {
    if (!Number.isFinite(value)) fail('Finite arithmetic range exceeded');
    return value;
  };
  const product = (a: number, b: number): number => {
    const result = finite(a * b);
    if (a !== 0 && b !== 0 && result === 0) fail('Nonzero product is not representable');
    return result;
  };
  const quotient = (a: number, b: number): number => {
    if (!Number.isFinite(b) || b === 0) fail('A finite nonzero denominator is required');
    const result = finite(a / b);
    if (a !== 0 && result === 0) fail('Nonzero quotient is not representable');
    return result;
  };
  return { finite, product, quotient };
}
