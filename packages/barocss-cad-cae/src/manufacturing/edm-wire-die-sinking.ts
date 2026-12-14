import { assertAllFiniteFields, assertOwnKey } from '../internal/validation.js';

/**
 * Wave 30 Item 3 (#2435): Wire EDM & Die-Sinking EDM Process Planner.
 *
 * Implements industrial EDM process physics (Kunieda / Rajurkar / Mastercam Wire / NX Wire EDM):
 *   - Pulse duty factor, frequency, single-pulse discharge energy & average discharge power
 *   - Spark-gap overcut, total kerf width, and toolpath wire compensation offset
 *   - Material-specific volumetric MRR, areal cutting speed (mm^2/min), linear feedrate & cycle time
 *   - Empirical surface finish R_a scaling with discharge pulse energy
 *   - 4-axis UV guide-plane taper offset geometry & wire tension safety factor
 */

export type EdmWorkpieceMaterial =
  | 'tool-steel'
  | 'stainless-steel'
  | 'titanium'
  | 'aluminum'
  | 'carbide';

export interface WireEdmPassInput {
  readonly material: EdmWorkpieceMaterial;
  /** Workpiece cutting height H (mm). */
  readonly workpieceThicknessMM: number;
  /** Wire electrode diameter d_w (mm, e.g. 0.25 or 0.10). */
  readonly wireDiameterMM: number;
  /** Peak discharge current I_p (A). */
  readonly peakCurrentA: number;
  /** Pulse on-time t_on (microseconds). */
  readonly pulseOnUs: number;
  /** Pulse off-time t_off (microseconds). */
  readonly pulseOffUs: number;
  /** Gap discharge voltage V_g (V, default 60 V). */
  readonly gapVoltageV?: number;
  /** Profile contour length to cut (mm). */
  readonly profileLengthMM: number;
  /** Wire tensile load (N, default 12 N for 0.25 mm brass wire). */
  readonly wireTensionN?: number;
  /** Wire ultimate tensile strength at room temperature (MPa, default 900 MPa for hard brass). */
  readonly wireUltimateStrengthMPa?: number;
  /** Desired wall taper angle from vertical (deg, 0..45, default 0). */
  readonly taperAngleDeg?: number;
  /** Upper guide Z height above part bottom plane (mm, default workpieceThicknessMM + 15). */
  readonly upperGuideZMM?: number;
  /** Lower guide Z height relative to part bottom plane (mm, negative, default -15). */
  readonly lowerGuideZMM?: number;
}

export interface WireEdmPassResult {
  readonly dutyFactor: number;
  readonly pulseFrequencyHz: number;
  readonly pulseEnergyMJ: number;
  readonly averagePowerW: number;
  readonly sparkGapMM: number;
  readonly kerfWidthMM: number;
  readonly toolpathOffsetMM: number;
  readonly volumetricMrrMM3PerMin: number;
  readonly arealCuttingRateMM2PerMin: number;
  readonly linearFeedrateMMPerMin: number;
  readonly estimatedRaUm: number;
  readonly estimatedCutTimeMin: number;
  readonly upperGuideUvShiftMM: number;
  readonly lowerGuideUvShiftMM: number;
  readonly totalUvSpanMM: number;
  readonly wireStressMPa: number;
  readonly wireSafetyFactor: number;
  readonly wireBreakRisk: boolean;
}

export interface DieSinkerEdmInput {
  readonly material: EdmWorkpieceMaterial;
  /** Cavity volume to erode (mm^3). */
  readonly cavityVolumeMM3: number;
  /** Peak discharge current (A). */
  readonly peakCurrentA: number;
  /** Pulse on-time (us). */
  readonly pulseOnUs: number;
  /** Pulse off-time (us). */
  readonly pulseOffUs: number;
  /** Gap voltage (V, default 55 V). */
  readonly gapVoltageV?: number;
  /** Relative electrode wear ratio (% volume wear vs workpiece, default 1.5 for graphite/Cu). */
  readonly electrodeWearRatioPct?: number;
}

export interface DieSinkerEdmResult {
  readonly dutyFactor: number;
  readonly pulseEnergyMJ: number;
  readonly averagePowerW: number;
  readonly sparkGapOvercutMM: number;
  readonly volumetricMrrMM3PerMin: number;
  readonly estimatedRaUm: number;
  readonly estimatedBurnTimeMin: number;
  readonly electrodeWearVolumeMM3: number;
}

interface EdmMaterialProps {
  /** Volumetric removal efficiency K_mrr (mm^3 / J). */
  readonly mrrCoeffMM3PerJ: number;
  /** Surface finish constant k_Ra for Ra = k_Ra * (E_mJ)^0.38 (um). */
  readonly raCoeffUm: number;
  /** Spark-gap constant k_g for gap = k_g * (E_mJ)^0.35 (mm). */
  readonly gapCoeffMM: number;
}

const EDM_MATERIALS: Readonly<Record<EdmWorkpieceMaterial, EdmMaterialProps>> = {
  'tool-steel': { mrrCoeffMM3PerJ: 0.018, raCoeffUm: 1.45, gapCoeffMM: 0.018 },
  'stainless-steel': { mrrCoeffMM3PerJ: 0.015, raCoeffUm: 1.40, gapCoeffMM: 0.017 },
  titanium: { mrrCoeffMM3PerJ: 0.011, raCoeffUm: 1.35, gapCoeffMM: 0.016 },
  aluminum: { mrrCoeffMM3PerJ: 0.045, raCoeffUm: 1.85, gapCoeffMM: 0.022 },
  carbide: { mrrCoeffMM3PerJ: 0.008, raCoeffUm: 1.15, gapCoeffMM: 0.014 },
};

export function evaluateWireEdmPass(input: WireEdmPassInput): WireEdmPassResult {
  assertAllFiniteFields(input, 'evaluateWireEdmPass');
  const mat = assertOwnKey(EDM_MATERIALS, input.material, 'EDM material');
  if (input.workpieceThicknessMM <= 0 || input.wireDiameterMM <= 0 || input.profileLengthMM <= 0) {
    throw new Error('workpieceThicknessMM, wireDiameterMM, and profileLengthMM must be positive');
  }
  if (input.peakCurrentA <= 0 || input.pulseOnUs <= 0 || input.pulseOffUs <= 0) {
    throw new Error('peakCurrentA, pulseOnUs, and pulseOffUs must be positive');
  }

  const gapVoltageV = input.gapVoltageV ?? 60;
  const wireTensionN = input.wireTensionN ?? 12;
  const wireUtsMPa = input.wireUltimateStrengthMPa ?? 900;
  const taperAngleDeg = input.taperAngleDeg ?? 0;
  const upperGuideZMM = input.upperGuideZMM ?? input.workpieceThicknessMM + 15;
  const lowerGuideZMM = input.lowerGuideZMM ?? -15;

  if (gapVoltageV <= 0 || wireTensionN < 0 || wireUtsMPa <= 0) {
    throw new Error('gapVoltageV and wireUltimateStrengthMPa must be positive; wireTensionN >= 0');
  }
  if (taperAngleDeg < 0 || taperAngleDeg > 45) {
    throw new Error('taperAngleDeg must be in [0, 45]');
  }
  if (upperGuideZMM <= lowerGuideZMM) {
    throw new Error('upperGuideZMM must be greater than lowerGuideZMM');
  }

  const periodUs = input.pulseOnUs + input.pulseOffUs;
  const dutyFactor = input.pulseOnUs / periodUs;
  const pulseFrequencyHz = 1e6 / periodUs;
  // Energy in millijoules: V * A * us * 1e-3
  const pulseEnergyMJ = gapVoltageV * input.peakCurrentA * input.pulseOnUs * 1e-3;
  const averagePowerW = gapVoltageV * input.peakCurrentA * dutyFactor;

  const sparkGapMM = mat.gapCoeffMM * Math.pow(pulseEnergyMJ, 0.35);
  const kerfWidthMM = input.wireDiameterMM + 2 * sparkGapMM;
  const toolpathOffsetMM = kerfWidthMM / 2;

  const volumetricMrrMM3PerMin = mat.mrrCoeffMM3PerJ * averagePowerW * 60;
  const linearFeedrateMMPerMin =
    volumetricMrrMM3PerMin / (kerfWidthMM * input.workpieceThicknessMM);
  const arealCuttingRateMM2PerMin = linearFeedrateMMPerMin * input.workpieceThicknessMM;
  const estimatedRaUm = mat.raCoeffUm * Math.pow(pulseEnergyMJ, 0.38);
  const estimatedCutTimeMin = input.profileLengthMM / linearFeedrateMMPerMin;

  // 4-axis UV guide-plane taper geometry (relative to program plane Z = 0)
  const tanTaper = Math.tan((taperAngleDeg * Math.PI) / 180);
  const upperGuideUvShiftMM = upperGuideZMM * tanTaper;
  const lowerGuideUvShiftMM = lowerGuideZMM * tanTaper;
  const totalUvSpanMM = (upperGuideZMM - lowerGuideZMM) * tanTaper;

  // Wire tensile stress & thermal derating (high thermal load softens brass wire)
  const wireAreaMM2 = (Math.PI * input.wireDiameterMM * input.wireDiameterMM) / 4;
  const wireStressMPa = wireTensionN / wireAreaMM2;
  const thermalLoadRatio = Math.min(0.6, (averagePowerW / (input.wireDiameterMM * 3500)) * 0.35);
  const effectiveWireStrengthMPa = wireUtsMPa * (1 - thermalLoadRatio);
  const wireSafetyFactor =
    wireStressMPa > 0 ? effectiveWireStrengthMPa / wireStressMPa : Infinity;

  return {
    dutyFactor,
    pulseFrequencyHz,
    pulseEnergyMJ,
    averagePowerW,
    sparkGapMM,
    kerfWidthMM,
    toolpathOffsetMM,
    volumetricMrrMM3PerMin,
    arealCuttingRateMM2PerMin,
    linearFeedrateMMPerMin,
    estimatedRaUm,
    estimatedCutTimeMin,
    upperGuideUvShiftMM,
    lowerGuideUvShiftMM,
    totalUvSpanMM,
    wireStressMPa,
    wireSafetyFactor,
    wireBreakRisk: wireSafetyFactor < 1.5,
  };
}

export function evaluateDieSinkerEdm(input: DieSinkerEdmInput): DieSinkerEdmResult {
  assertAllFiniteFields(input, 'evaluateDieSinkerEdm');
  const mat = assertOwnKey(EDM_MATERIALS, input.material, 'EDM material');
  if (input.cavityVolumeMM3 <= 0) throw new Error('cavityVolumeMM3 must be positive');
  if (input.peakCurrentA <= 0 || input.pulseOnUs <= 0 || input.pulseOffUs <= 0) {
    throw new Error('peakCurrentA, pulseOnUs, and pulseOffUs must be positive');
  }
  const gapVoltageV = input.gapVoltageV ?? 55;
  const wearPct = input.electrodeWearRatioPct ?? 1.5;
  if (gapVoltageV <= 0 || wearPct < 0) {
    throw new Error('gapVoltageV must be positive and electrodeWearRatioPct >= 0');
  }

  const dutyFactor = input.pulseOnUs / (input.pulseOnUs + input.pulseOffUs);
  const pulseEnergyMJ = gapVoltageV * input.peakCurrentA * input.pulseOnUs * 1e-3;
  const averagePowerW = gapVoltageV * input.peakCurrentA * dutyFactor;

  const sparkGapOvercutMM = mat.gapCoeffMM * Math.pow(pulseEnergyMJ, 0.35);
  const volumetricMrrMM3PerMin = mat.mrrCoeffMM3PerJ * averagePowerW * 60;
  const estimatedRaUm = mat.raCoeffUm * Math.pow(pulseEnergyMJ, 0.38);
  const estimatedBurnTimeMin = input.cavityVolumeMM3 / volumetricMrrMM3PerMin;
  const electrodeWearVolumeMM3 = input.cavityVolumeMM3 * (wearPct / 100);

  return {
    dutyFactor,
    pulseEnergyMJ,
    averagePowerW,
    sparkGapOvercutMM,
    volumetricMrrMM3PerMin,
    estimatedRaUm,
    estimatedBurnTimeMin,
    electrodeWearVolumeMM3,
  };
}
