/** Internal validation helpers shared across `@barocss/cad-cae` engineering solvers. */

export function assertFinite(value: number, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${name} must be a finite number`);
  }
  return value;
}

export function assertPositive(value: number, name: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive finite number`);
  }
}

export function assertNonNegative(value: number, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a finite non-negative number`);
  }
  return value;
}

export function isPlainObjectRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function cross3(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

export function assertFiniteRange(
  value: number,
  name: string,
  min: number,
  max: number,
  options?: { readonly minExclusive?: boolean; readonly maxExclusive?: boolean },
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${name} must be a finite number`);
  }
  const below = options?.minExclusive ? value <= min : value < min;
  const above = options?.maxExclusive ? value >= max : value > max;
  if (below || above) {
    const lo = options?.minExclusive ? `(${min}` : `[${min}`;
    const hi = options?.maxExclusive ? `${max})` : `${max}]`;
    throw new RangeError(`${name} must lie in ${lo}, ${hi} (got ${value})`);
  }
  return value;
}

export function assertIntegerRange(
  value: number,
  name: string,
  min: number,
  max: number,
): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${name} must be an integer in [${min}, ${max}] (got ${String(value)})`);
  }
  return value;
}

export function assertEnumValue<T extends string>(
  value: unknown,
  allowed: readonly T[],
  name: string,
): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    throw new RangeError(`${name} must be one of ${allowed.join(', ')} (got ${String(value)})`);
  }
  return value as T;
}

export function assertOwnKey<T extends Record<PropertyKey, unknown>>(
  table: T,
  key: unknown,
  name: string,
): T[keyof T] {
  const validType =
    typeof key === 'string' || (typeof key === 'number' && Number.isFinite(key));
  const lookupKey = validType ? String(key) : '';
  if (!validType || !Object.prototype.hasOwnProperty.call(table, lookupKey)) {
    throw new RangeError(
      `Unknown ${name} "${String(key)}"; expected one of: ${Object.keys(table).join(', ')}`,
    );
  }
  return table[lookupKey as keyof T];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Recursively asserts that every numeric property/element in an analytical solver input spec
 * is finite (`Number.isFinite`), preventing silent `NaN`/`Infinity` bypasses of `<= 0` / `< min`
 * comparisons or unbounded loop counters. Keys listed in `allowInfinityKeys` permit `+Infinity`
 * (e.g. electrical insulator resistivity) while still rejecting `NaN` and `-Infinity`.
 */
export function assertAllFiniteFields(
  value: unknown,
  context: string,
  allowInfinityKeys?: ReadonlySet<string>,
  depth = 0,
): void {
  if (depth > 8 || value === null || value === undefined) return;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new RangeError(`${context}: numeric value must be finite (got ${String(value)})`);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const item = value[i];
      if (typeof item === 'number') {
        if (!Number.isFinite(item)) {
          throw new RangeError(`${context}[${i}] must be finite (got ${String(item)})`);
        }
      } else if (item !== null && typeof item === 'object') {
        assertAllFiniteFields(item, `${context}[${i}]`, allowInfinityKeys, depth + 1);
      }
    }
    return;
  }
  if (isPlainRecord(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (typeof v === 'number') {
        if (allowInfinityKeys?.has(k) && v === Number.POSITIVE_INFINITY) continue;
        if (!Number.isFinite(v)) {
          throw new RangeError(`${context}.${k} must be finite (got ${String(v)})`);
        }
      } else if (v !== null && typeof v === 'object') {
        assertAllFiniteFields(v, `${context}.${k}`, allowInfinityKeys, depth + 1);
      }
    }
  }
}
