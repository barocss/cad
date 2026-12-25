export type LengthUnit = 'mm' | 'cm' | 'm' | 'in' | 'ft' | 'mil';

export interface BoundingBox3 {
  min: [number, number, number];
  max: [number, number, number];
}

/**
 * Exact conversion multipliers from each supported CAD length unit to millimetres.
 */
export const LENGTH_UNIT_TO_MM: Readonly<Record<LengthUnit, number>> = Object.freeze({
  mm: 1,
  cm: 10,
  m: 1000,
  in: 25.4,
  ft: 304.8,
  mil: 0.0254,
});

function assertFiniteNumber(name: string, value: number): void {
  if (!Number.isFinite(value)) {
    throw new RangeError(`${name} must be a finite number, received ${value}`);
  }
}

function assertLengthUnit(name: string, unit: string): asserts unit is LengthUnit {
  if (!isLengthUnit(unit)) {
    throw new RangeError(
      `${name} must be one of ${Object.keys(LENGTH_UNIT_TO_MM).join(', ')}, received ${unit}`,
    );
  }
}

/** Type guard for supported CAD interchange length units. */
export function isLengthUnit(value: string): value is LengthUnit {
  return Object.prototype.hasOwnProperty.call(LENGTH_UNIT_TO_MM, value);
}

/**
 * Returns the exact multiplicative factor to convert a length from `fromUnit` to `toUnit`.
 * Always returns `1` when `fromUnit === toUnit`.
 */
export function getLengthScaleFactor(fromUnit: LengthUnit, toUnit: LengthUnit): number {
  assertLengthUnit('fromUnit', fromUnit);
  assertLengthUnit('toUnit', toUnit);
  if (fromUnit === toUnit) {
    return 1;
  }
  return LENGTH_UNIT_TO_MM[fromUnit] / LENGTH_UNIT_TO_MM[toUnit];
}

/**
 * Converts a scalar length between CAD interchange units.
 * Returns `value` unchanged when `fromUnit === toUnit`.
 */
export function convertLength(value: number, fromUnit: LengthUnit, toUnit: LengthUnit): number {
  assertFiniteNumber('value', value);
  assertLengthUnit('fromUnit', fromUnit);
  assertLengthUnit('toUnit', toUnit);
  if (fromUnit === toUnit) {
    return value;
  }
  const result = value * getLengthScaleFactor(fromUnit, toUnit);
  if (!Number.isFinite(result)) {
    throw new RangeError(`Converted length overflowed finite range: ${value} ${fromUnit} -> ${toUnit}`);
  }
  return result;
}

/**
 * Normalizes a length expressed in `sourceUnit` into millimetres.
 * Returns `value` unchanged when already in millimetres (`sourceUnit === 'mm'`).
 */
export function normalizeLengthToMm(value: number, sourceUnit: LengthUnit): number {
  return convertLength(value, sourceUnit, 'mm');
}

/**
 * Converts a 3D point tuple `[x, y, z]` between CAD interchange length units.
 */
export function convertPoint3(
  point: readonly [number, number, number],
  fromUnit: LengthUnit,
  toUnit: LengthUnit,
): [number, number, number] {
  assertFiniteNumber('point[0]', point[0]);
  assertFiniteNumber('point[1]', point[1]);
  assertFiniteNumber('point[2]', point[2]);
  const scale = getLengthScaleFactor(fromUnit, toUnit);
  if (scale === 1) {
    return [point[0], point[1], point[2]];
  }
  const x = point[0] * scale;
  const y = point[1] * scale;
  const z = point[2] * scale;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    throw new RangeError(
      `Converted point overflowed finite range: [${point[0]}, ${point[1]}, ${point[2]}] ${fromUnit} -> ${toUnit}`,
    );
  }
  return [x, y, z];
}

/**
 * Scales an axis-aligned 3D bounding box between CAD interchange length units.
 */
export function scaleBoundingBox(
  box: {
    min: readonly [number, number, number];
    max: readonly [number, number, number];
  },
  fromUnit: LengthUnit,
  toUnit: LengthUnit,
): BoundingBox3 {
  return {
    min: convertPoint3(box.min, fromUnit, toUnit),
    max: convertPoint3(box.max, fromUnit, toUnit),
  };
}
