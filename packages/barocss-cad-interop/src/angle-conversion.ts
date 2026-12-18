export type AngleUnit = 'deg' | 'rad' | 'grad' | 'arcmin' | 'arcsec';

/**
 * Conversion multipliers from supported CAD interchange angle units to degrees.
 */
export const ANGLE_UNIT_TO_DEG: Readonly<Record<AngleUnit, number>> = Object.freeze({
  deg: 1,
  rad: 180 / Math.PI,
  grad: 0.9,
  arcmin: 1 / 60,
  arcsec: 1 / 3600,
});

function assertFiniteNumber(name: string, value: number): void {
  if (!Number.isFinite(value)) {
    throw new RangeError(`${name} must be a finite number, received ${value}`);
  }
}

function assertAngleUnit(name: string, unit: string): asserts unit is AngleUnit {
  if (!isAngleUnit(unit)) {
    throw new RangeError(
      `${name} must be one of ${Object.keys(ANGLE_UNIT_TO_DEG).join(', ')}, received ${unit}`,
    );
  }
}

/** Type guard for supported CAD angle units. */
export function isAngleUnit(value: string): value is AngleUnit {
  return Object.prototype.hasOwnProperty.call(ANGLE_UNIT_TO_DEG, value);
}

/**
 * Converts an angle between supported units. Returns `value` unchanged when `fromUnit === toUnit`.
 */
export function convertAngle(value: number, fromUnit: AngleUnit, toUnit: AngleUnit): number {
  assertFiniteNumber('value', value);
  assertAngleUnit('fromUnit', fromUnit);
  assertAngleUnit('toUnit', toUnit);
  if (fromUnit === toUnit) {
    return value;
  }
  return (value * ANGLE_UNIT_TO_DEG[fromUnit]) / ANGLE_UNIT_TO_DEG[toUnit];
}

/**
 * Wraps an angle in degrees into `[0, 360)` or `[-180, 180)`.
 */
export function normalizeAngleDeg(
  angleDeg: number,
  range: '0-360' | '-180-180' = '0-360',
): number {
  assertFiniteNumber('angleDeg', angleDeg);
  if (range === '0-360') {
    const wrapped = ((angleDeg % 360) + 360) % 360;
    return wrapped === 360 ? 0 : wrapped;
  }
  if (range === '-180-180') {
    const wrapped = (((angleDeg + 180) % 360) + 360) % 360 - 180;
    return wrapped === 180 ? -180 : wrapped;
  }
  throw new RangeError(`Unsupported angle normalization range: ${String(range)}`);
}

/**
 * Computes the shortest signed angular delta from `fromDeg` to `toDeg` in `[-180, 180)`.
 */
export function shortestSignedAngleDeltaDeg(fromDeg: number, toDeg: number): number {
  assertFiniteNumber('fromDeg', fromDeg);
  assertFiniteNumber('toDeg', toDeg);
  return normalizeAngleDeg(toDeg - fromDeg, '-180-180');
}
