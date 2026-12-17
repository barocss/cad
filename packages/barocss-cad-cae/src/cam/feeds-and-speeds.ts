export interface MillingFeedsInput {
  /** Cutter nominal diameter in millimetres (must be > 0). */
  toolDiameterMm: number;
  /** Number of cutting flutes (positive integer). */
  flutes: number;
  /** Cutting surface speed V_c in m/min (must be > 0). */
  surfaceSpeedMpm: number;
  /** Target chip load per tooth f_z in mm/tooth (must be > 0). */
  chipLoadMmPerTooth: number;
  /** Axial depth of cut a_p in millimetres (optional, must be > 0 if provided). */
  axialDepthMm?: number;
  /** Radial depth of cut a_e in millimetres (optional, in (0, toolDiameterMm]). */
  radialDepthMm?: number;
  /** Apply radial chip thinning compensation when a_e < D/2 (default false). */
  compensateChipThinning?: boolean;
  /** Specific cutting energy k_c in N/mm^2 (MPa) for power estimation (optional, > 0). */
  specificCuttingEnergyNPerMm2?: number;
  /** Spindle drivetrain efficiency in (0, 1] (default 0.85). */
  efficiency?: number;
}

export interface MillingFeedsResult {
  /** Calculated spindle speed in revolutions per minute. */
  spindleRpm: number;
  /** Programmed linear feed rate in mm/min (including chip thinning factor if enabled). */
  feedRateMmPerMin: number;
  /** Multiplier applied to feed rate for radial chip thinning (>= 1). */
  chipThinningFactor: number;
  /** Material removal rate in cm^3/min (null if a_p or a_e is omitted). */
  materialRemovalRateCm3PerMin: number | null;
  /** Required spindle power in kW (null if MRR or k_c is omitted). */
  cuttingPowerKw: number | null;
  /** Spindle torque at calculated power and RPM in N*m (null if power is null). */
  spindleTorqueNm: number | null;
}

const DEFAULT_EFFICIENCY = 0.85;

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
 * Computes spindle speed in RPM from cutting surface speed (m/min) and tool diameter (mm):
 *   n = (1000 * V_c) / (pi * D)
 */
export function computeSpindleRpm(surfaceSpeedMpm: number, toolDiameterMm: number): number {
  assertFinitePositive('surfaceSpeedMpm', surfaceSpeedMpm);
  assertFinitePositive('toolDiameterMm', toolDiameterMm);
  return (1000 * surfaceSpeedMpm) / (Math.PI * toolDiameterMm);
}

/**
 * Computes linear feed rate in mm/min:
 *   v_f = n * z * f_z
 */
export function computeFeedRate(
  spindleRpm: number,
  flutes: number,
  chipLoadMmPerTooth: number,
): number {
  assertFinitePositive('spindleRpm', spindleRpm);
  assertPositiveInteger('flutes', flutes);
  assertFinitePositive('chipLoadMmPerTooth', chipLoadMmPerTooth);
  return spindleRpm * flutes * chipLoadMmPerTooth;
}

/**
 * Computes the geometric radial chip thinning compensation factor for a_e < D/2.
 * Returns 1 when a_e >= D/2 (full slot or half-diameter engagement).
 */
export function computeRadialChipThinningFactor(
  radialDepthMm: number,
  toolDiameterMm: number,
): number {
  assertFinitePositive('radialDepthMm', radialDepthMm);
  assertFinitePositive('toolDiameterMm', toolDiameterMm);
  if (radialDepthMm > toolDiameterMm) {
    throw new RangeError(
      `radialDepthMm (${radialDepthMm}) cannot exceed toolDiameterMm (${toolDiameterMm})`,
    );
  }
  if (radialDepthMm >= toolDiameterMm / 2) {
    return 1;
  }
  const cosTerm = 1 - (2 * radialDepthMm) / toolDiameterMm;
  return 1 / Math.sqrt(1 - cosTerm * cosTerm);
}

/**
 * Computes material removal rate (MRR) in cm^3/min:
 *   MRR = (a_p * a_e * v_f) / 1000
 */
export function computeMaterialRemovalRate(
  axialDepthMm: number,
  radialDepthMm: number,
  feedRateMmPerMin: number,
): number {
  assertFinitePositive('axialDepthMm', axialDepthMm);
  assertFinitePositive('radialDepthMm', radialDepthMm);
  assertFinitePositive('feedRateMmPerMin', feedRateMmPerMin);
  return (axialDepthMm * radialDepthMm * feedRateMmPerMin) / 1000;
}

/**
 * Computes milling spindle RPM, feed rate, chip thinning factor, MRR, power, and torque.
 */
export function computeMillingFeeds(input: MillingFeedsInput): MillingFeedsResult {
  const spindleRpm = computeSpindleRpm(input.surfaceSpeedMpm, input.toolDiameterMm);
  let chipThinningFactor = 1;
  if (input.radialDepthMm !== undefined) {
    const rawFactor = computeRadialChipThinningFactor(input.radialDepthMm, input.toolDiameterMm);
    if (input.compensateChipThinning) {
      chipThinningFactor = rawFactor;
    }
  } else if (input.compensateChipThinning) {
    throw new RangeError('radialDepthMm is required when compensateChipThinning is true');
  }

  const feedRateMmPerMin = computeFeedRate(
    spindleRpm,
    input.flutes,
    input.chipLoadMmPerTooth * chipThinningFactor,
  );

  let materialRemovalRateCm3PerMin: number | null = null;
  if (input.axialDepthMm !== undefined && input.radialDepthMm !== undefined) {
    materialRemovalRateCm3PerMin = computeMaterialRemovalRate(
      input.axialDepthMm,
      input.radialDepthMm,
      feedRateMmPerMin,
    );
  } else if (input.axialDepthMm !== undefined) {
    assertFinitePositive('axialDepthMm', input.axialDepthMm);
  }

  let cuttingPowerKw: number | null = null;
  let spindleTorqueNm: number | null = null;
  if (materialRemovalRateCm3PerMin !== null && input.specificCuttingEnergyNPerMm2 !== undefined) {
    assertFinitePositive('specificCuttingEnergyNPerMm2', input.specificCuttingEnergyNPerMm2);
    const efficiency = input.efficiency ?? DEFAULT_EFFICIENCY;
    if (!Number.isFinite(efficiency) || efficiency <= 0 || efficiency > 1) {
      throw new RangeError(`efficiency must be a finite number in (0, 1], received ${efficiency}`);
    }
    cuttingPowerKw =
      (materialRemovalRateCm3PerMin * input.specificCuttingEnergyNPerMm2) / (60_000 * efficiency);
    spindleTorqueNm = (9549.29658551372 * cuttingPowerKw) / spindleRpm;
  }

  return {
    spindleRpm,
    feedRateMmPerMin,
    chipThinningFactor,
    materialRemovalRateCm3PerMin,
    cuttingPowerKw,
    spindleTorqueNm,
  };
}
