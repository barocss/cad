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
