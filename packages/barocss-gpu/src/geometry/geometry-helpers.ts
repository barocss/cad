import { TriangleGeometryError, type TriangleGeometryDiagnosticCode } from './triangle-geometry.js';

/** Assert a geometry invariant, throwing `TriangleGeometryError` with the specified code. */
export function requireValue(
  value: unknown,
  code: TriangleGeometryDiagnosticCode,
  message: string,
): asserts value {
  if (!value) throw new TriangleGeometryError(code, message);
}

/** Read an untrusted input field, wrapping any thrown getter/reflection error in `TriangleGeometryError('INPUT', ...)`. */
export function inspectGeometry<T>(label: string, read: () => T): T {
  try {
    return read();
  } catch (cause) {
    throw new TriangleGeometryError('INPUT', label, cause);
  }
}

/** Validate an integer segment count in `[minimum, 128]`. */
export function requireGeometrySegments(value: unknown, minimum: number, label: string): number {
  requireValue(typeof value === 'number' && Number.isFinite(value), 'INPUT', label + ' requires a finite Number');
  requireValue(value <= 128, 'BUDGET', label + ' cannot exceed 128');
  requireValue(
    Number.isInteger(value) && value >= minimum,
    'GEOMETRY',
    label + ' requires an integer from ' + minimum + ' to 128',
  );
  return value;
}
