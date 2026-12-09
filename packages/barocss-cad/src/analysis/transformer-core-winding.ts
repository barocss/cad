/**
 * Wave 37 Item 1 (#2481): Power Transformer Core Area-Product & Winding Loss Solver.
 *
 * Implements McLyman / Erickson & Maksimovic transformer electromagnetics:
 *   - Faraday voltage equation V_rms = K_f * f * N * B_max * A_c
 *   - Core material presets (M6 grain-oriented silicon steel, 3C90 ferrite, 2605 amorphous)
 *   - Steinmetz core loss P_c = m_c * k * f^alpha * B^beta
 *   - Primary/secondary turns, copper cross-section, window fill factor K_u & area product A_p
 *   - Temperature-corrected copper winding loss, efficiency & voltage regulation
 */

export type TransformerCoreMaterial = 'silicon-steel-m6' | 'ferrite-3c90' | 'amorphous-2605';

export interface TransformerDesignInput {
  /** Rated apparent power S (VA, > 0). */
  readonly ratedPowerVA: number;
  /** Operating frequency f (Hz, > 0; e.g. 50, 60, or 50000 for SMPS). */
  readonly frequencyHz: number;
  /** Primary RMS voltage V_1 (V, > 0). */
  readonly primaryVoltageV: number;
  /** Secondary RMS voltage V_2 (V, > 0). */
  readonly secondaryVoltageV: number;
  readonly coreMaterial: TransformerCoreMaterial;
  /** Target peak magnetic flux density B_max (T, > 0). */
  readonly targetFluxDensityT: number;
  /** Effective magnetic core cross-sectional area A_c (cm^2, > 0). */
  readonly coreAreaCm2: number;
  /** Core winding window area W_a (cm^2, > 0). */
  readonly windowAreaCm2: number;
  /** Total magnetic core mass (kg, > 0). */
  readonly coreMassKg: number;
  /** Mean length per winding turn MLT (cm, > 0). */
  readonly meanTurnLengthCm: number;
  /** Design current density J (A/mm^2, default 3.5). */
  readonly currentDensityAMm2?: number;
  /** Waveform factor K_f (4.44 sine wave, 4.0 square wave; default 4.44). */
  readonly waveformFactorKf?: number;
  /** Operating winding temperature (C, default 75 C). */
  readonly windingTempC?: number;
  /** Load power factor (0.1..1, default 0.95). */
  readonly loadPowerFactor?: number;
}

export interface TransformerDesignResult {
  readonly primaryTurns: number;
  readonly secondaryTurns: number;
  readonly turnsRatio: number;
  readonly actualFluxDensityT: number;
  readonly saturationMarginPct: number;
  readonly primaryCurrentA: number;
  readonly secondaryCurrentA: number;
  readonly primaryWireAreaMM2: number;
  readonly secondaryWireAreaMM2: number;
  readonly windowFillFactorKu: number;
  readonly availableAreaProductCm4: number;
  readonly requiredAreaProductCm4: number;
  readonly primaryResistanceOhm: number;
  readonly secondaryResistanceOhm: number;
  readonly coreLossW: number;
  readonly copperLossW: number;
  readonly totalLossW: number;
  readonly efficiencyPct: number;
  readonly resistiveRegulationPct: number;
  readonly magneticallySafe: boolean;
  readonly windowFits: boolean;
}

interface CoreMaterialSpec {
  readonly bSatT: number;
  /** Steinmetz W/kg = k * (f_kHz)^alpha * (B_T)^beta. */
  readonly kWPerKgAt1kHz: number;
  readonly alpha: number;
  readonly beta: number;
}

const CORE_MATERIALS: Readonly<Record<TransformerCoreMaterial, CoreMaterialSpec>> = {
  // M6 grain-oriented silicon steel: ~1.3 W/kg at 60 Hz, 1.5 T
  'silicon-steel-m6': { bSatT: 1.85, kWPerKgAt1kHz: 75, alpha: 1.65, beta: 1.85 },
  // 3C90 MnZn power ferrite: ~35 W/kg (~170 kW/m^3) at 100 kHz, 0.2 T
  'ferrite-3c90': { bSatT: 0.38, kWPerKgAt1kHz: 0.32, alpha: 1.46, beta: 2.65 },
  // Metglas 2605SA1 amorphous alloy: ~0.25 W/kg at 60 Hz, 1.3 T
  'amorphous-2605': { bSatT: 1.56, kWPerKgAt1kHz: 18, alpha: 1.51, beta: 1.74 },
};

const RHO_CU_20C = 1.724e-8; // Ohm·m

export function evaluatePowerTransformer(
  input: TransformerDesignInput,
): TransformerDesignResult {
  const mat = CORE_MATERIALS[input.coreMaterial];
  if (!mat) throw new Error(`Unsupported core material: ${String(input.coreMaterial)}`);
  if (
    input.ratedPowerVA <= 0 ||
    input.frequencyHz <= 0 ||
    input.primaryVoltageV <= 0 ||
    input.secondaryVoltageV <= 0
  ) {
    throw new Error('ratedPowerVA, frequencyHz, primaryVoltageV, and secondaryVoltageV must be positive');
  }
  if (
    input.targetFluxDensityT <= 0 ||
    input.coreAreaCm2 <= 0 ||
    input.windowAreaCm2 <= 0 ||
    input.coreMassKg <= 0 ||
    input.meanTurnLengthCm <= 0
  ) {
    throw new Error('core geometry, mass, MLT, and targetFluxDensityT must be positive');
  }

  const J = input.currentDensityAMm2 ?? 3.5;
  const kf = input.waveformFactorKf ?? 4.44288;
  const tWind = input.windingTempC ?? 75;
  const pf = input.loadPowerFactor ?? 0.95;

  if (J <= 0 || kf <= 0 || pf <= 0 || pf > 1) {
    throw new Error('currentDensityAMm2 > 0, waveformFactorKf > 0, and loadPowerFactor in (0, 1] required');
  }

  const acM2 = input.coreAreaCm2 * 1e-4;
  const primaryTurns = Math.max(
    1,
    Math.round(input.primaryVoltageV / (kf * input.frequencyHz * input.targetFluxDensityT * acM2)),
  );
  const secondaryTurns = Math.max(
    1,
    Math.round((primaryTurns * input.secondaryVoltageV) / input.primaryVoltageV),
  );

  const actualFluxDensityT = input.primaryVoltageV / (kf * input.frequencyHz * primaryTurns * acM2);
  const saturationMarginPct = ((mat.bSatT - actualFluxDensityT) / mat.bSatT) * 100;

  const primaryCurrentA = input.ratedPowerVA / input.primaryVoltageV;
  const secondaryCurrentA = input.ratedPowerVA / input.secondaryVoltageV;
  const primaryWireAreaMM2 = primaryCurrentA / J;
  const secondaryWireAreaMM2 = secondaryCurrentA / J;

  const totalCopperAreaMM2 =
    primaryTurns * primaryWireAreaMM2 + secondaryTurns * secondaryWireAreaMM2;
  const windowAreaMM2 = input.windowAreaCm2 * 100;
  const windowFillFactorKu = totalCopperAreaMM2 / windowAreaMM2;

  const availableAreaProductCm4 = input.coreAreaCm2 * input.windowAreaCm2;
  // Standard McLyman area product A_p = 2*S / (K_f * f * B_m * J_A_m2 * K_u_ref) in cm^4 (K_u_ref = 0.40)
  const jAm2 = J * 1e6;
  const requiredAreaProductCm4 =
    ((2 * input.ratedPowerVA) / (kf * input.frequencyHz * actualFluxDensityT * jAm2 * 0.4)) * 1e8;

  // Copper resistance at operating temperature
  const rhoCu = RHO_CU_20C * (1 + 0.00393 * (tWind - 20));
  const mltM = input.meanTurnLengthCm * 1e-2;
  const primaryResistanceOhm = (rhoCu * primaryTurns * mltM) / (primaryWireAreaMM2 * 1e-6);
  const secondaryResistanceOhm = (rhoCu * secondaryTurns * mltM) / (secondaryWireAreaMM2 * 1e-6);
  const copperLossW =
    primaryCurrentA * primaryCurrentA * primaryResistanceOhm +
    secondaryCurrentA * secondaryCurrentA * secondaryResistanceOhm;

  // Steinmetz core loss
  const fKHz = input.frequencyHz / 1000;
  const coreLossW =
    input.coreMassKg *
    mat.kWPerKgAt1kHz *
    Math.pow(fKHz, mat.alpha) *
    Math.pow(actualFluxDensityT, mat.beta);

  const totalLossW = coreLossW + copperLossW;
  const outputPowerW = input.ratedPowerVA * pf;
  const efficiencyPct = (outputPowerW / (outputPowerW + totalLossW)) * 100;
  const resistiveRegulationPct = (copperLossW / input.ratedPowerVA) * 100;

  return {
    primaryTurns,
    secondaryTurns,
    turnsRatio: primaryTurns / secondaryTurns,
    actualFluxDensityT,
    saturationMarginPct,
    primaryCurrentA,
    secondaryCurrentA,
    primaryWireAreaMM2,
    secondaryWireAreaMM2,
    windowFillFactorKu,
    availableAreaProductCm4,
    requiredAreaProductCm4,
    primaryResistanceOhm,
    secondaryResistanceOhm,
    coreLossW,
    copperLossW,
    totalLossW,
    efficiencyPct,
    resistiveRegulationPct,
    magneticallySafe: actualFluxDensityT <= 0.9 * mat.bSatT,
    windowFits: windowFillFactorKu <= 0.45,
  };
}
