export interface BeltDriveInput {
  /** Driver pulley pitch diameter in millimetres (must be > 0). */
  driverPitchDiameterMm: number;
  /** Driven pulley pitch diameter in millimetres (must be > 0). */
  drivenPitchDiameterMm: number;
  /** Center-to-center distance between pulley shafts in millimetres (must be > (D1 + D2) / 2). */
  centerDistanceMm: number;
}

export interface BeltDriveGeometry {
  /** Exact open-belt pitch length in millimetres. */
  beltLengthMm: number;
  /** Pulley speed reduction ratio (driven / driver). */
  speedRatio: number;
  /** Belt wrap angle on the driver pulley in radians. */
  driverWrapAngleRad: number;
  /** Belt wrap angle on the driven pulley in radians. */
  drivenWrapAngleRad: number;
  /** Belt wrap angle on the driver pulley in degrees. */
  driverWrapAngleDeg: number;
  /** Belt wrap angle on the driven pulley in degrees. */
  drivenWrapAngleDeg: number;
}

function assertFinitePositive(name: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a finite number > 0, received ${value}`);
  }
}

function validateBeltDriveInput(input: BeltDriveInput): void {
  assertFinitePositive('driverPitchDiameterMm', input.driverPitchDiameterMm);
  assertFinitePositive('drivenPitchDiameterMm', input.drivenPitchDiameterMm);
  assertFinitePositive('centerDistanceMm', input.centerDistanceMm);

  const minCenterDistance = (input.driverPitchDiameterMm + input.drivenPitchDiameterMm) / 2;
  if (input.centerDistanceMm <= minCenterDistance) {
    throw new RangeError(
      `centerDistanceMm (${input.centerDistanceMm}) must be strictly greater than half the sum of pitch diameters (${minCenterDistance})`,
    );
  }
}

/**
 * Computes the exact pitch length (mm) of an open two-pulley belt drive.
 */
export function computeOpenBeltLengthMm(input: BeltDriveInput): number {
  validateBeltDriveInput(input);
  const d1 = input.driverPitchDiameterMm;
  const d2 = input.drivenPitchDiameterMm;
  const c = input.centerDistanceMm;
  const diff = Math.abs(d2 - d1);
  const halfDiffOverC = diff / (2 * c);
  const alpha = Math.asin(halfDiffOverC);
  const straightSpan = Math.sqrt(c ** 2 - (diff / 2) ** 2);

  return 2 * straightSpan + 0.5 * Math.PI * (d1 + d2) + diff * alpha;
}

/**
 * Computes exact open-belt length, speed ratio, and pulley wrap angles
 * for a two-pulley open belt drive.
 */
export function computeBeltDriveGeometry(input: BeltDriveInput): BeltDriveGeometry {
  validateBeltDriveInput(input);
  const d1 = input.driverPitchDiameterMm;
  const d2 = input.drivenPitchDiameterMm;
  const c = input.centerDistanceMm;
  const diff = Math.abs(d2 - d1);
  const alpha = Math.asin(diff / (2 * c));
  const straightSpan = Math.sqrt(c ** 2 - (diff / 2) ** 2);
  const beltLengthMm = 2 * straightSpan + 0.5 * Math.PI * (d1 + d2) + diff * alpha;

  const smallWrapRad = Math.PI - 2 * alpha;
  const largeWrapRad = Math.PI + 2 * alpha;
  const driverWrapAngleRad = d1 <= d2 ? smallWrapRad : largeWrapRad;
  const drivenWrapAngleRad = d1 <= d2 ? largeWrapRad : smallWrapRad;
  const radToDeg = 180 / Math.PI;

  return {
    beltLengthMm,
    speedRatio: d2 / d1,
    driverWrapAngleRad,
    drivenWrapAngleRad,
    driverWrapAngleDeg: driverWrapAngleRad * radToDeg,
    drivenWrapAngleDeg: drivenWrapAngleRad * radToDeg,
  };
}
