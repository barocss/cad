export interface SpurGearMeshInput {
  /** Metric gear module m in millimetres (must be > 0). */
  moduleMm: number;
  /** Number of teeth on the pinion z1 (positive integer). */
  pinionTeeth: number;
  /** Number of teeth on the mating gear z2 (positive integer). */
  gearTeeth: number;
  /** Pressure angle in degrees (default 20, must be in (0, 45)). */
  pressureAngleDeg?: number;
  /** True for an internal ring-gear mesh (default false for external mesh). */
  internal?: boolean;
}

export interface SpurGearMeshSpec {
  /** Pinion pitch diameter d1 = m * z1 in millimetres. */
  pitchDiameterPinionMm: number;
  /** Gear pitch diameter d2 = m * z2 in millimetres. */
  pitchDiameterGearMm: number;
  /** Nominal center distance in millimetres. */
  centerDistanceMm: number;
  /** Speed reduction ratio z2 / z1. */
  gearRatio: number;
  /** Circular pitch p = pi * m in millimetres. */
  circularPitchMm: number;
  /** Base pitch p_b = p * cos(alpha) in millimetres. */
  basePitchMm: number;
}

const DEFAULT_PRESSURE_ANGLE_DEG = 20;

function assertFinitePositive(name: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a finite number greater than 0, received ${value}`);
  }
}

function assertPositiveInteger(name: string, value: number): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive integer, received ${value}`);
  }
}

/**
 * Computes the pitch diameter of a metric spur gear:
 *   d = m * z
 */
export function computePitchDiameter(moduleMm: number, teeth: number): number {
  assertFinitePositive('moduleMm', moduleMm);
  assertPositiveInteger('teeth', teeth);
  return moduleMm * teeth;
}

/**
 * Computes the nominal center distance for an external or internal spur gear pair.
 */
export function computeGearCenterDistance(
  moduleMm: number,
  pinionTeeth: number,
  gearTeeth: number,
  internal: boolean = false,
): number {
  assertFinitePositive('moduleMm', moduleMm);
  assertPositiveInteger('pinionTeeth', pinionTeeth);
  assertPositiveInteger('gearTeeth', gearTeeth);
  if (internal) {
    if (pinionTeeth === gearTeeth) {
      throw new RangeError('internal gear mesh requires distinct pinionTeeth and gearTeeth');
    }
    return (moduleMm * Math.abs(gearTeeth - pinionTeeth)) / 2;
  }
  return (moduleMm * (pinionTeeth + gearTeeth)) / 2;
}

/**
 * Computes pitch diameters, center distance, ratio, circular pitch, and base pitch for a spur gear pair.
 */
export function computeSpurGearMesh(input: SpurGearMeshInput): SpurGearMeshSpec {
  const pressureAngleDeg = input.pressureAngleDeg ?? DEFAULT_PRESSURE_ANGLE_DEG;
  if (!Number.isFinite(pressureAngleDeg) || pressureAngleDeg <= 0 || pressureAngleDeg >= 45) {
    throw new RangeError(
      `pressureAngleDeg must be a finite number in (0, 45), received ${pressureAngleDeg}`,
    );
  }
  const pitchDiameterPinionMm = computePitchDiameter(input.moduleMm, input.pinionTeeth);
  const pitchDiameterGearMm = computePitchDiameter(input.moduleMm, input.gearTeeth);
  const centerDistanceMm = computeGearCenterDistance(
    input.moduleMm,
    input.pinionTeeth,
    input.gearTeeth,
    input.internal ?? false,
  );
  const circularPitchMm = Math.PI * input.moduleMm;
  const basePitchMm = circularPitchMm * Math.cos((pressureAngleDeg * Math.PI) / 180);

  return {
    pitchDiameterPinionMm,
    pitchDiameterGearMm,
    centerDistanceMm,
    gearRatio: input.gearTeeth / input.pinionTeeth,
    circularPitchMm,
    basePitchMm,
  };
}
