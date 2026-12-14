// Internal finite/domain parameter validation helpers shared across @barocss/cad-parts builders.

export type PartFail = (code: 'INPUT' | 'PARAMETER' | 'GEOMETRY', message: string) => never;

/** Assert that every named numeric parameter is a finite number (`!NaN`, `!±Infinity`). */
export function assertFinitePartFields(
  partName: string,
  fields: Readonly<Record<string, number>>,
  fail: PartFail,
): void {
  for (const key of Object.keys(fields)) {
    const value = fields[key];
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      fail('PARAMETER', `${partName} ${key} must be a finite number (got ${String(value)})`);
    }
  }
}

/** Assert that every provided (non-undefined) optional numeric parameter is a finite number. */
export function assertOptionalFinitePartFields(
  partName: string,
  fields: Readonly<Record<string, number | undefined>>,
  fail: PartFail,
): void {
  for (const key of Object.keys(fields)) {
    const value = fields[key];
    if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value))) {
      fail('PARAMETER', `${partName} ${key} must be a finite number (got ${String(value)})`);
    }
  }
}

/** Prototype-safe own-property check for standard part lookup tables. */
export function hasOwnKey<T extends object>(record: T, key: PropertyKey): key is keyof T {
  return Object.prototype.hasOwnProperty.call(record, key);
}
