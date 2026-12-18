export interface ClampForceInput {
  /** Total projected cavity + runner area perpendicular to mold opening in mm^2 (must be > 0). */
  projectedAreaMm2: number;
  /** Mean cavity packing/injection pressure in MPa (N/mm^2, must be > 0). */
  cavityPressureMPa: number;
  /** Design safety margin multiplier (defaults to 1.15, must be >= 1). */
  safetyFactor?: number;
}

export interface ClampForceResult {
  /** Projected area converted to cm^2. */
  projectedAreaCm2: number;
  /** Nominal clamping force without safety factor in kN. */
  nominalForceKn: number;
  /** Required clamping force including safety factor in kN. */
  recommendedForceKn: number;
  /** Required clamping force including safety factor in metric tonnes. */
  recommendedTonnes: number;
}

export interface CoolingTimeInput {
  /** Maximum nominal wall thickness h in millimetres (must be > 0). */
  wallThicknessMm: number;
  /** Effective polymer thermal diffusivity alpha in mm^2/s (must be > 0). */
  thermalDiffusivityMm2PerS: number;
  /** Melt temperature in degrees Celsius (must be > ejectTempC). */
  meltTempC: number;
  /** Mold surface temperature in degrees Celsius (must be < ejectTempC). */
  moldTempC: number;
  /** Part ejection temperature in degrees Celsius (must satisfy moldTempC < ejectTempC < meltTempC). */
  ejectTempC: number;
}

const STANDARD_GRAVITY = 9.80665;
const DEFAULT_SAFETY_FACTOR = 1.15;

function assertFinitePositive(name: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a finite number > 0, received ${value}`);
  }
}

/**
 * Estimates injection-molding press clamping force from projected area and cavity pressure.
 * Uses 1 MPa = 1 N/mm^2 so F (kN) = (areaMm2 * pressureMPa) / 1000.
 */
export function computeClampForce(input: ClampForceInput): ClampForceResult {
  assertFinitePositive('projectedAreaMm2', input.projectedAreaMm2);
  assertFinitePositive('cavityPressureMPa', input.cavityPressureMPa);
  const safetyFactor = input.safetyFactor ?? DEFAULT_SAFETY_FACTOR;
  if (!Number.isFinite(safetyFactor) || safetyFactor < 1) {
    throw new RangeError(`safetyFactor must be a finite number >= 1, received ${safetyFactor}`);
  }

  const nominalForceKn = (input.projectedAreaMm2 * input.cavityPressureMPa) / 1000;
  const recommendedForceKn = nominalForceKn * safetyFactor;

  return {
    projectedAreaCm2: input.projectedAreaMm2 / 100,
    nominalForceKn,
    recommendedForceKn,
    recommendedTonnes: recommendedForceKn / STANDARD_GRAVITY,
  };
}

/**
 * Estimates minimum injection-molding cooling time (seconds) using the 1D slab conduction formula:
 *   t_c = (h^2 / (pi^2 * alpha)) * ln((4 / pi) * (T_melt - T_mold) / (T_eject - T_mold))
 */
export function computeCoolingTimeSeconds(input: CoolingTimeInput): number {
  assertFinitePositive('wallThicknessMm', input.wallThicknessMm);
  assertFinitePositive('thermalDiffusivityMm2PerS', input.thermalDiffusivityMm2PerS);
  if (
    !Number.isFinite(input.meltTempC) ||
    !Number.isFinite(input.moldTempC) ||
    !Number.isFinite(input.ejectTempC)
  ) {
    throw new RangeError('meltTempC, moldTempC, and ejectTempC must be finite numbers');
  }
  if (input.ejectTempC <= input.moldTempC || input.ejectTempC >= input.meltTempC) {
    throw new RangeError(
      `Temperatures must satisfy moldTempC (${input.moldTempC}) < ejectTempC (${input.ejectTempC}) < meltTempC (${input.meltTempC})`,
    );
  }

  const ratio =
    (4 / Math.PI) *
    ((input.meltTempC - input.moldTempC) / (input.ejectTempC - input.moldTempC));
  return (
    (input.wallThicknessMm ** 2 / (Math.PI ** 2 * input.thermalDiffusivityMm2PerS)) *
    Math.log(ratio)
  );
}
