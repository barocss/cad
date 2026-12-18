export interface PressBrakeInput {
  /** Sheet material thickness t in millimetres (must be > 0). */
  thicknessMm: number;
  /** Length of the bend line L in millimetres (must be > 0). */
  bendLengthMm: number;
  /** Ultimate tensile strength in MPa (N/mm^2, must be > 0). */
  tensileStrengthMPa: number;
  /** V-die opening width V in millimetres (defaults to 8 * t). */
  vDieOpeningMm?: number;
  /** Bending force factor C (defaults to 1.42 for standard air bending). */
  bendFactor?: number;
}

export interface PressBrakeResult {
  /** V-die opening width V in millimetres used for calculation. */
  vDieOpeningMm: number;
  /** Required bending force in kilonewtons (kN). */
  forceKn: number;
  /** Required bending force in metric tonnes (t). */
  forceMetricTonnes: number;
  /** Estimated natural air-bend inner radius in millimetres (~0.16 * V). */
  estimatedInnerRadiusMm: number;
  /** Recommended minimum flange length in millimetres (~0.70 * V). */
  minFlangeLengthMm: number;
}

const DEFAULT_DIE_RATIO = 8;
const DEFAULT_AIR_BEND_FACTOR = 1.42;
const STANDARD_GRAVITY = 9.80665;
const AIR_BEND_RADIUS_RATIO = 0.16;
const MIN_FLANGE_RATIO = 0.7;

function assertFinitePositive(name: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a finite number greater than 0, received ${value}`);
  }
}

/**
 * Recommends a standard V-die opening width for air bending sheet metal.
 */
export function recommendVDieOpening(
  thicknessMm: number,
  ratio: number = DEFAULT_DIE_RATIO,
): number {
  assertFinitePositive('thicknessMm', thicknessMm);
  assertFinitePositive('ratio', ratio);
  return thicknessMm * ratio;
}

/**
 * Estimates press-brake bending force, inner radius, and minimum flange length for air bending:
 *   F (kN) = (C * UTS * t^2 * L) / (1000 * V)
 */
export function computePressBrakeTonnage(input: PressBrakeInput): PressBrakeResult {
  assertFinitePositive('thicknessMm', input.thicknessMm);
  assertFinitePositive('bendLengthMm', input.bendLengthMm);
  assertFinitePositive('tensileStrengthMPa', input.tensileStrengthMPa);

  const vDieOpeningMm =
    input.vDieOpeningMm !== undefined
      ? input.vDieOpeningMm
      : recommendVDieOpening(input.thicknessMm);
  assertFinitePositive('vDieOpeningMm', vDieOpeningMm);

  const bendFactor = input.bendFactor ?? DEFAULT_AIR_BEND_FACTOR;
  assertFinitePositive('bendFactor', bendFactor);

  const forceKn =
    (bendFactor * input.tensileStrengthMPa * input.thicknessMm ** 2 * input.bendLengthMm) /
    (1000 * vDieOpeningMm);
  const forceMetricTonnes = forceKn / STANDARD_GRAVITY;

  return {
    vDieOpeningMm,
    forceKn,
    forceMetricTonnes,
    estimatedInnerRadiusMm: vDieOpeningMm * AIR_BEND_RADIUS_RATIO,
    minFlangeLengthMm: vDieOpeningMm * MIN_FLANGE_RATIO,
  };
}
