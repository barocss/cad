// Internal shared validation helpers for engine-*-clip modules.

export type EngineClipDiagnosticCode = 'INPUT' | 'VERSION' | 'BUDGET' | 'REFERENCE' | 'RANGE' | 'SCENE' | 'FRAME';

export type EngineClipCheckFn = (
  value: unknown,
  code: EngineClipDiagnosticCode,
  detail: string,
) => asserts value;

export function clipIdentifier(check: EngineClipCheckFn, value: unknown): string {
  check(
    typeof value === 'string' && /^[A-Za-z_][A-Za-z0-9_.:-]{0,63}$/.test(value),
    'INPUT',
    'IDs require the existing ASCII 1..64 character form',
  );
  return value;
}

export function clipNumber(
  check: EngineClipCheckFn,
  value: unknown,
  minimum: number,
  maximum: number,
  label: string,
): number {
  check(
    typeof value === 'number' && Number.isFinite(value) && value >= minimum && value <= maximum,
    'RANGE',
    label + ' requires a finite Number within ' + minimum + '..' + maximum,
  );
  return value;
}

export function clipArrayLength(
  check: EngineClipCheckFn,
  input: unknown,
  minimum: number,
  maximum: number,
): number {
  check(
    Array.isArray(input) && Object.getPrototypeOf(input) === Array.prototype,
    'INPUT',
    'Arrays must be plain dense own data',
  );
  const descriptor = Object.getOwnPropertyDescriptor(input, 'length');
  check(
    descriptor && 'value' in descriptor && Number.isInteger(descriptor.value),
    'INPUT',
    'Array length requires own data',
  );
  check(
    descriptor.value >= minimum && descriptor.value <= maximum,
    'BUDGET',
    'Array cardinality must lie within ' + minimum + '..' + maximum,
  );
  return descriptor.value;
}

export function clipArray(
  check: EngineClipCheckFn,
  input: unknown,
  minimum: number,
  maximum: number,
): unknown[] {
  const length = clipArrayLength(check, input, minimum, maximum);
  const keys = Reflect.ownKeys(input as object);
  check(keys.length === length + 1, 'INPUT', 'Arrays must be dense without extra, hidden or symbol keys');
  for (const key of keys) {
    if (key !== 'length') {
      check(
        typeof key === 'string' && /^(0|[1-9]\d*)$/.test(key) && Number(key) < length,
        'INPUT',
        'Array keys must be dense indices',
      );
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      check(
        descriptor && 'value' in descriptor && descriptor.enumerable,
        'INPUT',
        'Array elements require enumerable own data',
      );
    }
  }
  return Array.from({ length }, (_, i) => Object.getOwnPropertyDescriptor(input, String(i))!.value);
}
