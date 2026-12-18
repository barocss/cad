// Shared strict numeric input validation guards for kernel features and solvers (#4718).
// Pure TypeScript, zero runtime imports.

export function assertFiniteNumber(value: number, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${name} must be a finite number`);
  }
  return value;
}

export function assertPositiveFinite(value: number, name: string): number {
  assertFiniteNumber(value, name);
  if (value <= 0) {
    throw new RangeError(`${name} must be a positive finite number`);
  }
  return value;
}

export function assertNonNegativeFinite(value: number, name: string): number {
  assertFiniteNumber(value, name);
  if (value < 0) {
    throw new RangeError(`${name} must be a non-negative finite number`);
  }
  return value;
}

export function assertPositiveInteger(value: number, name: string): number {
  assertFiniteNumber(value, name);
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive integer`);
  }
  return value;
}

export function assertFinitePoint2D(
  point: readonly [number, number],
  name: string,
): readonly [number, number] {
  if (!Array.isArray(point) || point.length !== 2) {
    throw new RangeError(`${name} must be a 2D point tuple`);
  }
  assertFiniteNumber(point[0], `${name}[0]`);
  assertFiniteNumber(point[1], `${name}[1]`);
  return point;
}

export function assertFinitePoint3D(
  point: readonly [number, number, number],
  name: string,
): readonly [number, number, number] {
  if (!Array.isArray(point) || point.length !== 3) {
    throw new RangeError(`${name} must be a 3D point tuple`);
  }
  assertFiniteNumber(point[0], `${name}[0]`);
  assertFiniteNumber(point[1], `${name}[1]`);
  assertFiniteNumber(point[2], `${name}[2]`);
  return point;
}
