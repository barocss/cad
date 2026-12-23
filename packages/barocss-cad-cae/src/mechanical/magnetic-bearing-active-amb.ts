import { assertAllFiniteFields } from '../internal/validation.js';

/**
 * Active Magnetic Bearing (AMB) Radial Electromagnetic Actuator Analyzer.
 *
 * Reference formulation (Schweitzer & Maslen, Magnetic Bearings: Theory,
 * Design, and Application):
 *  - Differential bias-current attractive force F_net(i_c, x) across opposing poles
 *  - Linearized force-current stiffness k_i (N/A) & negative position stiffness k_x (N/mm)
 *  - Peak pole airgap flux density B_peak, core saturation load capacity & min stability Kp
 *  - Per-pole Maxwell force clamping at magnetic core saturation B_sat
 *  - Opposing electromagnet DC copper losses
 */

export interface ActiveMagneticBearingInput {
  /** Single magnetic pole face area A_g (mm^2). */
  poleFaceAreaMm2: number;
  /** Number of coil turns per pole pair (one horseshoe electromagnet) N. */
  turnsPerPolePair: number;
  /** Nominal centered radial airgap g0 (mm, typically 0.3 - 1.0 mm). */
  nominalAirgapMm: number;
  /** Pole half-angle alpha relative to force axis (deg, 22.5 for 8-pole heteropolar). */
  poleHalfAngleDeg?: number;
  /** Constant linearization bias current I_0 (A). */
  biasCurrentA: number;
  /** Differential control current i_c (A, |i_c| <= I_0, default 0). */
  controlCurrentA?: number;
  /** Rotor radial displacement x toward positive pole (mm, |x| < g0, default 0). */
  rotorDisplacementMm?: number;
  /** Laminated stator core saturation flux density B_sat (T, default 1.5 silicon steel). */
  saturationFluxDensityT?: number;
  /** DC winding resistance per opposing horseshoe magnet R_coil (Ohm, default 0.5). */
  coilResistanceOhm?: number;
}

export interface ActiveMagneticBearingResult {
  /** Magnetic force constant k_mag = 0.25 * mu0 * N^2 * Ag * cos(alpha) (N*m^2/A^2). */
  magneticForceConstantNM2PerA2: number;
  /** Linearized current stiffness k_i = dF/di_c at centered bias point (N/A). */
  currentStiffnessNPerA: number;
  /** Open-loop destabilizing negative position stiffness magnitude |k_x| (N/mm). */
  negativePositionStiffnessNPerMm: number;
  /** Minimum proportional feedback gain K_p_min = |k_x| / k_i required for stability (A/mm). */
  minStabilizingGainAPerMm: number;
  /** Nonlinear differential net electromagnetic force F_net at (i_c, x), bounded by core saturation (N). */
  netForceN: number;
  /** Linearized force approximation k_i * i_c + |k_x| * x (N). */
  linearizedForceN: number;
  /** Peak unsaturated airgap magnetic flux density demand in loaded pole B_peak (T). */
  peakAirgapFluxDensityT: number;
  /** True when peak airgap flux density remains at or below core saturation B_sat. */
  withinLinearFluxRegion: boolean;
  /** Theoretical core-saturation maximum single-axis load capacity F_max_sat (N). */
  saturationLoadCapacityN: number;
  /** Total DC ohmic copper loss across both opposing coils (W). */
  copperLossW: number;
}

const MU0_H_PER_M = 4 * Math.PI * 1e-7;

/**
 * Computes linearized AMB current stiffness k_i (N/A) and negative position
 * stiffness |k_x| (N/mm) at the centered operating point.
 */
export function computeAmbLinearizedStiffness(params: {
  poleFaceAreaMm2: number;
  turnsPerPolePair: number;
  nominalAirgapMm: number;
  biasCurrentA: number;
  poleHalfAngleDeg?: number;
}): {
  magneticForceConstantNM2PerA2: number;
  currentStiffnessNPerA: number;
  negativePositionStiffnessNPerMm: number;
} {
  assertAllFiniteFields(params, 'computeAmbLinearizedStiffness');
  const {
    poleFaceAreaMm2,
    turnsPerPolePair: n,
    nominalAirgapMm,
    biasCurrentA: i0,
    poleHalfAngleDeg = 22.5,
  } = params;

  if (
    poleFaceAreaMm2 <= 0 ||
    n <= 0 ||
    nominalAirgapMm <= 0 ||
    i0 <= 0 ||
    Math.abs(poleHalfAngleDeg) >= 85
  ) {
    throw new RangeError('Pole area, turns, airgap, and bias current must be positive.');
  }

  const agM2 = poleFaceAreaMm2 * 1e-6;
  const g0M = nominalAirgapMm * 1e-3;
  const cosAlpha = Math.cos((poleHalfAngleDeg * Math.PI) / 180);

  const kMag = 0.25 * MU0_H_PER_M * n * n * agM2 * cosAlpha;
  const currentStiffnessNPerA = (4 * kMag * i0) / (g0M * g0M);
  const negStiffNPerM = (4 * kMag * i0 * i0) / (g0M * g0M * g0M);

  return {
    magneticForceConstantNM2PerA2: kMag,
    currentStiffnessNPerA,
    negativePositionStiffnessNPerMm: negStiffNPerM / 1000,
  };
}

/**
 * Analyzes an opposing-pair radial Active Magnetic Bearing (AMB) actuator for
 * nonlinear & linearized forces, stiffnesses, core saturation limits, and copper loss.
 */
export function analyzeActiveMagneticBearing(
  input: ActiveMagneticBearingInput,
): ActiveMagneticBearingResult {
  assertAllFiniteFields(input, 'analyzeActiveMagneticBearing');
  const poleHalfAngleDeg = input.poleHalfAngleDeg ?? 22.5;
  const ic = input.controlCurrentA ?? 0;
  const xMm = input.rotorDisplacementMm ?? 0;
  const bSat = input.saturationFluxDensityT ?? 1.5;
  const rCoil = input.coilResistanceOhm ?? 0.5;

  if (
    Math.abs(ic) > input.biasCurrentA + 1e-9 ||
    Math.abs(xMm) >= input.nominalAirgapMm * 0.95 ||
    bSat <= 0 ||
    rCoil < 0
  ) {
    throw new RangeError(
      'Require |controlCurrentA| <= biasCurrentA, |rotorDisplacementMm| < 0.95*g0, and valid B_sat/R_coil.',
    );
  }

  const lin = computeAmbLinearizedStiffness({
    poleFaceAreaMm2: input.poleFaceAreaMm2,
    turnsPerPolePair: input.turnsPerPolePair,
    nominalAirgapMm: input.nominalAirgapMm,
    biasCurrentA: input.biasCurrentA,
    poleHalfAngleDeg,
  });

  const g0M = input.nominalAirgapMm * 1e-3;
  const xM = xMm * 1e-3;
  const iPlus = input.biasCurrentA + ic;
  const iMinus = input.biasCurrentA - ic;
  const gPlus = g0M - xM;
  const gMinus = g0M + xM;

  // Theoretical core saturation force limit F_max = B_sat^2 * Ag * cos(alpha) / mu0
  const agM2 = input.poleFaceAreaMm2 * 1e-6;
  const cosAlpha = Math.cos((poleHalfAngleDeg * Math.PI) / 180);
  const saturationLoadCapacityN = (bSat * bSat * agM2 * cosAlpha) / MU0_H_PER_M;

  // Peak unsaturated airgap magnetic flux density B = mu0 * N * I / (2 * g)
  const bPlus = (MU0_H_PER_M * input.turnsPerPolePair * iPlus) / (2 * gPlus);
  const bMinus = (MU0_H_PER_M * input.turnsPerPolePair * iMinus) / (2 * gMinus);
  const peakAirgapFluxDensityT = Math.max(bPlus, bMinus);
  const withinLinearFluxRegion = peakAirgapFluxDensityT <= bSat + 1e-9;

  // Cap each pole's physical attractive Maxwell force at ferromagnetic core saturation B_sat
  const fPlusRaw = lin.magneticForceConstantNM2PerA2 * (iPlus / gPlus) ** 2;
  const fMinusRaw = lin.magneticForceConstantNM2PerA2 * (iMinus / gMinus) ** 2;
  const fPlus = Math.min(fPlusRaw, saturationLoadCapacityN);
  const fMinus = Math.min(fMinusRaw, saturationLoadCapacityN);
  const netForceN = fPlus - fMinus;

  const linearizedForceN =
    lin.currentStiffnessNPerA * ic + lin.negativePositionStiffnessNPerMm * xMm;

  const minStabilizingGainAPerMm =
    lin.negativePositionStiffnessNPerMm / lin.currentStiffnessNPerA;
  const copperLossW = rCoil * (iPlus * iPlus + iMinus * iMinus);

  return {
    magneticForceConstantNM2PerA2: lin.magneticForceConstantNM2PerA2,
    currentStiffnessNPerA: lin.currentStiffnessNPerA,
    negativePositionStiffnessNPerMm: lin.negativePositionStiffnessNPerMm,
    minStabilizingGainAPerMm,
    netForceN,
    linearizedForceN,
    peakAirgapFluxDensityT,
    withinLinearFluxRegion,
    saturationLoadCapacityN,
    copperLossW,
  };
}
