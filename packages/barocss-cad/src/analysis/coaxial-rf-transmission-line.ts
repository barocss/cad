/**
 * RF Coaxial Transmission Line Impedance, Cutoff & Attenuation Analyzer.
 *
 * Benchmarks Ansys HFSS / Keysight ADS / Pozar (Microwave Engineering Ch. 3):
 *  - Exact TEM characteristic impedance Z0, distributed L' (nH/m) & C' (pF/m)
 *  - First higher-order TE11 mode cutoff frequency & single-mode TEM bandwidth check
 *  - Conductor skin-depth surface resistance attenuation alpha_c & dielectric loss alpha_d
 *  - Dielectric peak breakdown voltage & peak RF power handling rating
 */

export interface CoaxialLineInput {
  /** Inner conductor outer diameter d (mm). */
  innerDiameterMm: number;
  /** Outer shield inner diameter D (mm, > d). */
  outerDiameterMm: number;
  /** Operating RF frequency f (GHz). */
  frequencyGHz: number;
  /** Dielectric relative permittivity epsilon_r (default 2.1 PTFE). */
  relativePermittivity?: number;
  /** Dielectric loss tangent tan(delta) (default 0.0002 PTFE). */
  lossTangent?: number;
  /** Conductor electrical conductivity sigma_c (S/m, default 5.8e7 annealed copper). */
  conductorConductivitySPerM?: number;
  /** Dielectric breakdown electric field strength E_bd (kV/mm, default 20 PTFE; 3.0 air). */
  dielectricStrengthKVPerMm?: number;
  /** Cable run length L (m, default 1.0). */
  lengthM?: number;
}

export interface CoaxialLineResult {
  /** Diameter ratio D / d. */
  diameterRatio: number;
  /** Characteristic impedance Z0 (Ohm). */
  characteristicImpedanceOhm: number;
  /** Distributed inductance per unit length L' (nH/m). */
  inductanceNhPerM: number;
  /** Distributed capacitance per unit length C' (pF/m). */
  capacitancePfPerM: number;
  /** Phase velocity factor v_p / c (%). */
  velocityFactorPct: number;
  /** First higher-order TE11 mode cutoff frequency f_c11 (GHz). */
  te11CutoffFrequencyGHz: number;
  /** True when operating frequency is safely below TE11 single-mode cutoff. */
  isSingleModeTem: boolean;
  /** Conductor electromagnetic skin depth delta_s (um). */
  skinDepthUm: number;
  /** Conductor ohmic attenuation alpha_c (dB/m). */
  conductorAttenuationDbPerM: number;
  /** Dielectric loss attenuation alpha_d (dB/m). */
  dielectricAttenuationDbPerM: number;
  /** Total line attenuation alpha = alpha_c + alpha_d (dB/m). */
  totalAttenuationDbPerM: number;
  /** Total insertion loss over lengthM (dB). */
  totalInsertionLossDb: number;
  /** Maximum peak breakdown voltage before dielectric flashover (kV). */
  peakBreakdownVoltageKV: number;
  /** Peak instantaneous RF power handling capacity at breakdown voltage (kW). */
  peakPowerCapacityKW: number;
}

const C0_M_PER_S = 299792458;
const MU0_H_PER_M = 4 * Math.PI * 1e-7;
const EPS0_F_PER_M = 8.8541878128e-12;
const ETA0_OHM = Math.sqrt(MU0_H_PER_M / EPS0_F_PER_M); // 376.7303 Ohm
const NP_TO_DB = 20 / Math.LN10; // 8.6858896 dB/Np

/**
 * Computes coaxial TEM characteristic impedance Z0 (Ohm) and TE11 higher-order
 * mode cutoff frequency (GHz).
 */
export function computeCoaxImpedanceAndCutoff(params: {
  innerDiameterMm: number;
  outerDiameterMm: number;
  relativePermittivity?: number;
}): {
  characteristicImpedanceOhm: number;
  te11CutoffFrequencyGHz: number;
} {
  const { innerDiameterMm: d, outerDiameterMm: bigD, relativePermittivity: er = 2.1 } = params;
  if (d <= 0 || bigD <= d || er < 1) {
    throw new Error('Require outerDiameterMm > innerDiameterMm > 0 and relativePermittivity >= 1.');
  }
  const sqrtEr = Math.sqrt(er);
  const characteristicImpedanceOhm =
    (ETA0_OHM / (2 * Math.PI * sqrtEr)) * Math.log(bigD / d);
  // TE11 cutoff wavelength lambda_c ~ pi * (D + d) / 2 * sqrt(er)
  const meanCircumferenceM = (Math.PI * 0.5 * (bigD + d)) * 1e-3;
  const te11CutoffFrequencyGHz = C0_M_PER_S / (sqrtEr * meanCircumferenceM * 1e9);

  return { characteristicImpedanceOhm, te11CutoffFrequencyGHz };
}

/**
 * Analyzes an RF coaxial transmission line for characteristic impedance,
 * distributed RLCG parameters, TE11 cutoff, attenuation, and peak power rating.
 */
export function analyzeCoaxialTransmissionLine(
  input: CoaxialLineInput,
): CoaxialLineResult {
  const er = input.relativePermittivity ?? 2.1;
  const tanDelta = input.lossTangent ?? 0.0002;
  const sigmaC = input.conductorConductivitySPerM ?? 5.8e7;
  const eBdKVPerMm = input.dielectricStrengthKVPerMm ?? 20;
  const lengthM = input.lengthM ?? 1.0;

  if (
    input.frequencyGHz <= 0 ||
    tanDelta < 0 ||
    sigmaC <= 0 ||
    eBdKVPerMm <= 0 ||
    lengthM <= 0
  ) {
    throw new Error('Frequency, conductivity, dielectric strength, and length must be positive.');
  }

  const base = computeCoaxImpedanceAndCutoff({
    innerDiameterMm: input.innerDiameterMm,
    outerDiameterMm: input.outerDiameterMm,
    relativePermittivity: er,
  });

  const aM = (input.innerDiameterMm / 2) * 1e-3;
  const bM = (input.outerDiameterMm / 2) * 1e-3;
  const lnRatio = Math.log(bM / aM);
  const sqrtEr = Math.sqrt(er);
  const freqHz = input.frequencyGHz * 1e9;

  const inductanceNhPerM = ((MU0_H_PER_M / (2 * Math.PI)) * lnRatio) * 1e9;
  const capacitancePfPerM = ((2 * Math.PI * EPS0_F_PER_M * er) / lnRatio) * 1e12;
  const velocityFactorPct = 100 / sqrtEr;

  // Skin depth delta_s & surface resistance R_s
  const skinDepthM = 1 / Math.sqrt(Math.PI * freqHz * MU0_H_PER_M * sigmaC);
  const surfaceResistanceOhm = 1 / (sigmaC * skinDepthM);

  // Conductor attenuation (Pozar Eq. 3.30) & dielectric attenuation (Np/m -> dB/m)
  const etaDielectric = ETA0_OHM / sqrtEr;
  const alphaCNpPerM =
    (surfaceResistanceOhm / (2 * etaDielectric * lnRatio)) * (1 / aM + 1 / bM);
  const alphaDNpPerM = (Math.PI * freqHz * sqrtEr * tanDelta) / C0_M_PER_S;

  const conductorAttenuationDbPerM = alphaCNpPerM * NP_TO_DB;
  const dielectricAttenuationDbPerM = alphaDNpPerM * NP_TO_DB;
  const totalAttenuationDbPerM =
    conductorAttenuationDbPerM + dielectricAttenuationDbPerM;
  const totalInsertionLossDb = totalAttenuationDbPerM * lengthM;

  // Peak electric field occurs at inner conductor surface r = a: V_peak = E_bd * a * ln(b/a)
  const aMm = input.innerDiameterMm / 2;
  const peakBreakdownVoltageKV = eBdKVPerMm * aMm * lnRatio;
  const peakBreakdownV = peakBreakdownVoltageKV * 1000;
  const peakPowerCapacityKW =
    (peakBreakdownV * peakBreakdownV) / (2 * base.characteristicImpedanceOhm * 1000);

  return {
    diameterRatio: input.outerDiameterMm / input.innerDiameterMm,
    characteristicImpedanceOhm: base.characteristicImpedanceOhm,
    inductanceNhPerM,
    capacitancePfPerM,
    velocityFactorPct,
    te11CutoffFrequencyGHz: base.te11CutoffFrequencyGHz,
    isSingleModeTem: input.frequencyGHz < base.te11CutoffFrequencyGHz,
    skinDepthUm: skinDepthM * 1e6,
    conductorAttenuationDbPerM,
    dielectricAttenuationDbPerM,
    totalAttenuationDbPerM,
    totalInsertionLossDb,
    peakBreakdownVoltageKV,
    peakPowerCapacityKW,
  };
}
