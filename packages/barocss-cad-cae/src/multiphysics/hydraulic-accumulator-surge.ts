// #2394 Wave 23 Item 1: Hydraulic Nitrogen Accumulator Sizing & Joukowsky Water-Hammer Surge Analyzer

import { assertAllFiniteFields } from '../internal/validation.js';

export interface HydraulicAccumulatorInput {
  /** Minimum operating system pressure P1 in bar absolute. */
  readonly minPressureBarAbs: number;
  /** Maximum operating system pressure P2 in bar absolute (> P1). */
  readonly maxPressureBarAbs: number;
  /** Gas precharge pressure P0 in bar absolute (default 0.9 * P1). */
  readonly prechargePressureBarAbs?: number;
  /** Provide either requiredOilVolumeL (sizes V0) OR accumulatorVolumeL (computes usable dV). */
  readonly requiredOilVolumeL?: number;
  readonly accumulatorVolumeL?: number;
  /** Polytropic index n1 for precharge-to-P1 slow conditioning (default 1.0 isothermal). */
  readonly prechargePolytropicIndex?: number;
  /** Polytropic index n2 for rapid P1<->P2 working cycles (default 1.4 adiabatic N2). */
  readonly workingPolytropicIndex?: number;
  /** Ambient / precharge temperature in C (default 20 C). */
  readonly ambientTempC?: number;
}

export interface HydraulicAccumulatorResult {
  readonly prechargePressureBarAbs: number;
  readonly accumulatorVolumeL: number;
  readonly usableOilVolumeL: number;
  readonly gasVolumeAtP1L: number;
  readonly gasVolumeAtP2L: number;
  readonly compressionRatioP2OverP0: number;
  readonly bladderCompressionSafe: boolean;
  readonly peakGasTempC: number;
  readonly storedHydraulicEnergyKj: number;
}

export type WaterHammerRegime = 'rapid-joukowsky' | 'gradual-attenuated';

export interface WaterHammerSurgeInput {
  /** Pipe inner diameter D in meters. */
  readonly pipeInnerDiameterM: number;
  /** Pipe wall thickness t in meters. */
  readonly pipeWallThicknessM: number;
  /** Pipe run length L from reservoir/accumulator to closing valve in meters. */
  readonly pipeLengthM: number;
  /** Initial steady fluid velocity v0 in m/s. */
  readonly initialVelocityMs: number;
  /** Final fluid velocity vf in m/s (default 0 for full closure). */
  readonly finalVelocityMs?: number;
  /** Valve closure duration t_c in seconds. */
  readonly valveClosureTimeS: number;
  /** Steady operating pressure before closure in Pa. */
  readonly operatingPressurePa: number;
  /** Fluid density rho in kg/m^3 (default 870 kg/m^3 hydraulic oil). */
  readonly fluidDensityKgM3?: number;
  /** Fluid bulk modulus K in Pa (default 1.5e9 Pa hydraulic oil). */
  readonly fluidBulkModulusPa?: number;
  /** Pipe wall Young's modulus E in Pa (default 207e9 Pa steel). */
  readonly pipeElasticModulusPa?: number;
  /** Pipe anchoring restraint factor c1 (default 1.0 thin-wall free; ~0.91 anchored steel). */
  readonly pipeRestraintFactor?: number;
  /** Optional pipe material yield strength in MPa for hoop stress check. */
  readonly pipeYieldStrengthMpa?: number;
}

export interface WaterHammerSurgeResult {
  readonly waveSpeedMs: number;
  readonly criticalClosureTimeS: number;
  readonly regime: WaterHammerRegime;
  readonly joukowskyMaxSpikePa: number;
  readonly surgePressureRisePa: number;
  readonly surgePressureRiseBar: number;
  readonly peakPressurePa: number;
  readonly peakPressureBar: number;
  readonly peakHoopStressMpa: number;
  readonly hoopSafetyFactor: number | null;
}

/**
 * Sizes a nitrogen-charged hydraulic bladder or piston accumulator per Parker/Hydac
 * polytropic gas laws, checking bladder compression ratio (P2/P0 <= 4) and stored energy.
 */
export function analyzeHydraulicAccumulator(
  input: HydraulicAccumulatorInput,
): HydraulicAccumulatorResult {
  assertAllFiniteFields(input, 'analyzeHydraulicAccumulator');
  const p1 = input.minPressureBarAbs;
  const p2 = input.maxPressureBarAbs;
  if (p1 <= 1 || p2 <= p1) {
    throw new Error('Require maxPressureBarAbs > minPressureBarAbs > 1 bar abs.');
  }
  const p0 = input.prechargePressureBarAbs ?? 0.9 * p1;
  if (p0 <= 0 || p0 >= p1) {
    throw new Error('prechargePressureBarAbs must satisfy 0 < P0 < P1.');
  }
  const n1 = input.prechargePolytropicIndex ?? 1.0;
  const n2 = input.workingPolytropicIndex ?? 1.4;
  if (n1 < 1.0 || n2 < 1.0) {
    throw new Error('Polytropic indices must be >= 1.0.');
  }
  const tAmbK = (input.ambientTempC ?? 20) + 273.15;

  const fracP0P1 = Math.pow(p0 / p1, 1 / n1);
  const strokeFrac = 1 - Math.pow(p1 / p2, 1 / n2);
  const factor = fracP0P1 * strokeFrac;

  let accumulatorVolumeL: number;
  let usableOilVolumeL: number;
  if (input.requiredOilVolumeL !== undefined) {
    if (input.requiredOilVolumeL <= 0) throw new Error('requiredOilVolumeL must be positive.');
    usableOilVolumeL = input.requiredOilVolumeL;
    accumulatorVolumeL = usableOilVolumeL / factor;
  } else if (input.accumulatorVolumeL !== undefined) {
    if (input.accumulatorVolumeL <= 0) throw new Error('accumulatorVolumeL must be positive.');
    accumulatorVolumeL = input.accumulatorVolumeL;
    usableOilVolumeL = accumulatorVolumeL * factor;
  } else {
    throw new Error('Provide either requiredOilVolumeL or accumulatorVolumeL.');
  }

  const gasVolumeAtP1L = accumulatorVolumeL * fracP0P1;
  const gasVolumeAtP2L = gasVolumeAtP1L * Math.pow(p1 / p2, 1 / n2);
  const compressionRatioP2OverP0 = p2 / p0;
  const bladderCompressionSafe = compressionRatioP2OverP0 <= 4.0 && p0 <= 0.92 * p1;
  const peakGasTempK = tAmbK * Math.pow(p2 / p1, (n2 - 1) / n2);

  // Stored polytropic expansion work between P2 and P1 (bar*L = 100 J = 0.1 kJ)
  const storedWorkBarL =
    Math.abs(n2 - 1) < 1e-6
      ? p1 * gasVolumeAtP1L * Math.log(p2 / p1)
      : (p2 * gasVolumeAtP2L - p1 * gasVolumeAtP1L) / (n2 - 1);
  const storedHydraulicEnergyKj = storedWorkBarL * 0.1;

  return {
    prechargePressureBarAbs: p0,
    accumulatorVolumeL,
    usableOilVolumeL,
    gasVolumeAtP1L,
    gasVolumeAtP2L,
    compressionRatioP2OverP0,
    bladderCompressionSafe,
    peakGasTempC: peakGasTempK - 273.15,
    storedHydraulicEnergyKj,
  };
}

/**
 * Evaluates fluid-line water-hammer pressure surge using the Korteweg-Moens elastic
 * acoustic wave speed and Joukowsky rapid-closure / gradual-attenuation equations.
 */
export function analyzeWaterHammerSurge(
  input: WaterHammerSurgeInput,
): WaterHammerSurgeResult {
  assertAllFiniteFields(input, 'analyzeWaterHammerSurge');
  if (
    input.pipeInnerDiameterM <= 0 ||
    input.pipeWallThicknessM <= 0 ||
    input.pipeLengthM <= 0 ||
    input.valveClosureTimeS <= 0
  ) {
    throw new Error('Pipe dimensions, length, and valveClosureTimeS must be positive.');
  }
  const rho = input.fluidDensityKgM3 ?? 870;
  const kFluid = input.fluidBulkModulusPa ?? 1.5e9;
  const ePipe = input.pipeElasticModulusPa ?? 207e9;
  const c1 = input.pipeRestraintFactor ?? 1.0;
  const dv = Math.abs(input.initialVelocityMs - (input.finalVelocityMs ?? 0));

  const waveSpeedMs = Math.sqrt(
    (kFluid / rho) / (1 + ((kFluid * input.pipeInnerDiameterM) / (ePipe * input.pipeWallThicknessM)) * c1),
  );
  const criticalClosureTimeS = (2 * input.pipeLengthM) / waveSpeedMs;
  const joukowskyMaxSpikePa = rho * waveSpeedMs * dv;

  let regime: WaterHammerRegime;
  let surgePressureRisePa: number;
  if (input.valveClosureTimeS <= criticalClosureTimeS) {
    regime = 'rapid-joukowsky';
    surgePressureRisePa = joukowskyMaxSpikePa;
  } else {
    regime = 'gradual-attenuated';
    surgePressureRisePa = joukowskyMaxSpikePa * (criticalClosureTimeS / input.valveClosureTimeS);
  }

  const peakPressurePa = input.operatingPressurePa + surgePressureRisePa;
  const peakHoopStressMpa =
    (peakPressurePa * input.pipeInnerDiameterM) / (2 * input.pipeWallThicknessM) / 1e6;
  const hoopSafetyFactor =
    input.pipeYieldStrengthMpa !== undefined && peakHoopStressMpa > 0
      ? input.pipeYieldStrengthMpa / peakHoopStressMpa
      : null;

  return {
    waveSpeedMs,
    criticalClosureTimeS,
    regime,
    joukowskyMaxSpikePa,
    surgePressureRisePa,
    surgePressureRiseBar: surgePressureRisePa / 1e5,
    peakPressurePa,
    peakPressureBar: peakPressurePa / 1e5,
    peakHoopStressMpa,
    hoopSafetyFactor,
  };
}
