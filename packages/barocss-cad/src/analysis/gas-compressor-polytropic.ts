// #2405 Wave 25 Item 4: ASME PTC 10 Polytropic Gas Compressor & Multi-Stage Intercooling Analyzer

const UNIVERSAL_GAS_CONSTANT = 8314.462618; // J/(kmol*K)
const GRAVITY = 9.80665;

export type ProcessGasPreset = 'air' | 'nitrogen' | 'methane' | 'co2' | 'hydrogen' | 'argon';

interface ProcessGasProps {
  readonly molarMassKgKmol: number;
  readonly gamma: number; // cp / cv
  readonly defaultCompressibilityZ: number;
}

const GAS_PRESETS: Record<ProcessGasPreset, ProcessGasProps> = {
  air: { molarMassKgKmol: 28.97, gamma: 1.4, defaultCompressibilityZ: 1.0 },
  nitrogen: { molarMassKgKmol: 28.013, gamma: 1.4, defaultCompressibilityZ: 1.0 },
  methane: { molarMassKgKmol: 16.043, gamma: 1.31, defaultCompressibilityZ: 0.98 },
  co2: { molarMassKgKmol: 44.01, gamma: 1.29, defaultCompressibilityZ: 0.95 },
  hydrogen: { molarMassKgKmol: 2.016, gamma: 1.41, defaultCompressibilityZ: 1.01 },
  argon: { molarMassKgKmol: 39.948, gamma: 1.667, defaultCompressibilityZ: 1.0 },
};

export interface PolytropicCompressorInput {
  /** Process gas preset (or custom molarMassKgKmol & gamma). */
  readonly gas: ProcessGasPreset;
  /** Suction absolute pressure P1 in Pa. */
  readonly suctionPressurePa: number;
  /** Discharge absolute pressure P2 in Pa (> P1). */
  readonly dischargePressurePa: number;
  /** Suction gas temperature T1 in C. */
  readonly suctionTempC: number;
  /** Gas mass flow rate in kg/s. */
  readonly massFlowKgS: number;
  /** Polytropic stage efficiency eta_p in (0, 1] (default 0.80). */
  readonly polytropicEfficiency?: number;
  /** Mechanical/bearing drive efficiency eta_m in (0, 1] (default 0.97). */
  readonly mechanicalEfficiency?: number;
  /** Override average real-gas compressibility factor Z_avg. */
  readonly compressibilityZ?: number;
  /** Override specific heat ratio gamma = cp/cv. */
  readonly gamma?: number;
  /** Override molar mass in kg/kmol. */
  readonly molarMassKgKmol?: number;
}

export interface PolytropicCompressorResult {
  readonly pressureRatio: number;
  readonly specificGasConstantJKgK: number;
  readonly polytropicExponentN: number;
  readonly polytropicHeadKjKg: number;
  readonly polytropicHeadM: number;
  readonly isentropicHeadKjKg: number;
  readonly equivalentIsentropicEfficiency: number;
  readonly dischargeTempC: number;
  readonly suctionVolumetricFlowM3h: number;
  readonly gasPowerKw: number;
  readonly shaftPowerKw: number;
}

export interface MultistageCompressorInput extends PolytropicCompressorInput {
  /** Number of compression stages in series (>= 1). */
  readonly stageCount: number;
  /** Intercooler outlet gas temperature in C entering subsequent stages (default suctionTempC). */
  readonly intercoolerOutletTempC?: number;
  /** Fractional intercooler pressure drop per interstage cooler (default 0.02 = 2%). */
  readonly intercoolerPressureDropFraction?: number;
}

export interface MultistageCompressorStageSummary {
  readonly stageIndex: number;
  readonly inletPressurePa: number;
  readonly outletPressurePa: number;
  readonly inletTempC: number;
  readonly dischargeTempC: number;
  readonly stageShaftPowerKw: number;
  readonly intercoolerHeatRejectionKw: number;
}

export interface MultistageCompressorResult {
  readonly stageCount: number;
  readonly perStagePressureRatio: number;
  readonly stages: readonly MultistageCompressorStageSummary[];
  readonly totalShaftPowerKw: number;
  readonly totalIntercoolerDutyKw: number;
  readonly singleStageBaselinePowerKw: number;
  readonly powerSavingsKw: number;
  readonly powerSavingsPercent: number;
  readonly maxStageDischargeTempC: number;
}

/**
 * Evaluates single-stage gas compression per ASME PTC 10 polytropic thermodynamics:
 * polytropic exponent n, polytropic vs isentropic head, discharge temperature, actual
 * suction volumetric flow, gas power, and shaft power.
 */
export function analyzeGasCompressorPolytropic(
  input: PolytropicCompressorInput,
): PolytropicCompressorResult {
  if (input.suctionPressurePa <= 0 || input.dischargePressurePa <= input.suctionPressurePa) {
    throw new Error('Require dischargePressurePa > suctionPressurePa > 0.');
  }
  if (input.massFlowKgS <= 0) throw new Error('massFlowKgS must be positive.');

  const preset = GAS_PRESETS[input.gas];
  const M = input.molarMassKgKmol ?? preset.molarMassKgKmol;
  const gamma = input.gamma ?? preset.gamma;
  const Z = input.compressibilityZ ?? preset.defaultCompressibilityZ;
  const etaP = input.polytropicEfficiency ?? 0.8;
  const etaM = input.mechanicalEfficiency ?? 0.97;
  const t1K = input.suctionTempC + 273.15;

  if (M <= 0 || gamma <= 1 || Z <= 0 || etaP <= 0 || etaP > 1 || etaM <= 0 || etaM > 1 || t1K <= 0) {
    throw new Error('Invalid gas properties, efficiencies, or suction temperature.');
  }

  const R = UNIVERSAL_GAS_CONSTANT / M;
  const rp = input.dischargePressurePa / input.suctionPressurePa;

  // (n - 1) / n = (gamma - 1) / (gamma * eta_p)
  const sigmaP = (gamma - 1) / (gamma * etaP);
  const sigmaS = (gamma - 1) / gamma;
  if (sigmaP >= 1) {
    throw new Error('Polytropic efficiency too low for valid polytropic exponent (sigma_p >= 1).');
  }
  const n = 1 / (1 - sigmaP);

  const rpTermP = Math.pow(rp, sigmaP) - 1;
  const rpTermS = Math.pow(rp, sigmaS) - 1;

  const polytropicHeadJKg = (Z * R * t1K * rpTermP) / sigmaP;
  const isentropicHeadJKg = (Z * R * t1K * rpTermS) / sigmaS;
  const equivalentIsentropicEfficiency = rpTermS / rpTermP;

  const t2K = t1K * Math.pow(rp, sigmaP);
  const gasPowerKw = (input.massFlowKgS * polytropicHeadJKg) / (etaP * 1000);
  const shaftPowerKw = gasPowerKw / etaM;

  // Inlet density rho1 = P1 / (Z * R * T1)
  const rho1 = input.suctionPressurePa / (Z * R * t1K);
  const suctionVolumetricFlowM3h = (input.massFlowKgS / rho1) * 3600;

  return {
    pressureRatio: rp,
    specificGasConstantJKgK: R,
    polytropicExponentN: n,
    polytropicHeadKjKg: polytropicHeadJKg / 1000,
    polytropicHeadM: polytropicHeadJKg / GRAVITY,
    isentropicHeadKjKg: isentropicHeadJKg / 1000,
    equivalentIsentropicEfficiency,
    dischargeTempC: t2K - 273.15,
    suctionVolumetricFlowM3h,
    gasPowerKw,
    shaftPowerKw,
  };
}

/**
 * Evaluates a multi-stage intercooled gas compressor with equal per-stage pressure ratios,
 * accounting for interstage cooler pressure drop and computing power savings vs single-stage.
 */
export function analyzeMultistageIntercooledCompressor(
  input: MultistageCompressorInput,
): MultistageCompressorResult {
  const nStages = Math.max(1, Math.round(input.stageCount));
  const icTempC = input.intercoolerOutletTempC ?? input.suctionTempC;
  const icDrop = input.intercoolerPressureDropFraction ?? 0.02;
  if (icDrop < 0 || icDrop >= 0.25) {
    throw new Error('intercoolerPressureDropFraction must be in [0, 0.25).');
  }

  const singleStageBaseline = analyzeGasCompressorPolytropic(input);
  const overallRatio = input.dischargePressurePa / input.suctionPressurePa;
  // Equal stage ratio compensating for (nStages - 1) intercooler pressure drops
  const effectiveRatio = overallRatio / Math.pow(1 - icDrop, nStages - 1);
  const perStagePressureRatio = Math.pow(effectiveRatio, 1 / nStages);

  const preset = GAS_PRESETS[input.gas];
  const M = input.molarMassKgKmol ?? preset.molarMassKgKmol;
  const gamma = input.gamma ?? preset.gamma;
  const R = UNIVERSAL_GAS_CONSTANT / M;
  const cp = (gamma * R) / (gamma - 1); // J/(kg*K)

  const stages: MultistageCompressorStageSummary[] = [];
  let curP = input.suctionPressurePa;
  let curT = input.suctionTempC;
  let totalShaftPowerKw = 0;
  let totalIntercoolerDutyKw = 0;
  let maxStageDischargeTempC = -Infinity;

  for (let s = 1; s <= nStages; s++) {
    const outP = s === nStages ? input.dischargePressurePa : curP * perStagePressureRatio;
    const stageRes = analyzeGasCompressorPolytropic({
      ...input,
      suctionPressurePa: curP,
      dischargePressurePa: outP,
      suctionTempC: curT,
    });
    totalShaftPowerKw += stageRes.shaftPowerKw;
    if (stageRes.dischargeTempC > maxStageDischargeTempC) {
      maxStageDischargeTempC = stageRes.dischargeTempC;
    }

    const icDutyKw =
      s < nStages
        ? (input.massFlowKgS * cp * Math.max(0, stageRes.dischargeTempC - icTempC)) / 1000
        : 0;
    totalIntercoolerDutyKw += icDutyKw;

    stages.push({
      stageIndex: s,
      inletPressurePa: curP,
      outletPressurePa: outP,
      inletTempC: curT,
      dischargeTempC: stageRes.dischargeTempC,
      stageShaftPowerKw: stageRes.shaftPowerKw,
      intercoolerHeatRejectionKw: icDutyKw,
    });

    curP = outP * (1 - icDrop);
    curT = icTempC;
  }

  const powerSavingsKw = singleStageBaseline.shaftPowerKw - totalShaftPowerKw;
  const powerSavingsPercent =
    singleStageBaseline.shaftPowerKw > 0
      ? (powerSavingsKw / singleStageBaseline.shaftPowerKw) * 100
      : 0;

  return {
    stageCount: nStages,
    perStagePressureRatio,
    stages,
    totalShaftPowerKw,
    totalIntercoolerDutyKw,
    singleStageBaselinePowerKw: singleStageBaseline.shaftPowerKw,
    powerSavingsKw,
    powerSavingsPercent,
    maxStageDischargeTempC,
  };
}
