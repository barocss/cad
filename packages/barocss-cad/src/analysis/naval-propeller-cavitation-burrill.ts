/**
 * Marine Screw Propeller Burrill Cavitation & Hull-Propeller Interaction Solver
 *
 * Benchmarks HydroComp NavCad & Carlton "Marine Propellers and Propulsion":
 * - Taylor wake fraction w, thrust deduction t, advance ratio J & hull efficiency eta_H
 * - Local cavitation number sigma_0.7R & Burrill thrust loading coefficient tau_c
 * - Burrill 2.5%, 5%, and 10% back-cavitation envelope checks
 * - Keller (1966) minimum expanded blade area ratio (AE/A0)_min verification
 */

export type PropellerVesselClass = 'merchant_single' | 'merchant_twin' | 'naval_fast';

export type BurrillCavitationStatus =
  | 'safe_under_2.5pct'
  | 'moderate_2.5_to_5pct'
  | 'heavy_5_to_10pct'
  | 'excessive_over_10pct';

export interface NavalPropellerCavitationInput {
  /** Ship forward speed V_s (knots) */
  shipSpeedKnots: number;
  /** Propeller outer diameter D (m) */
  propellerDiameterM: number;
  /** Propeller shaft speed N (rpm) */
  shaftRpm: number;
  /** Required propeller thrust T (kN) */
  thrustKn: number;
  /** Propeller expanded blade area ratio A_E / A_0 (typically 0.40..1.10) */
  expandedBladeAreaRatio: number;
  /** Number of propeller blades Z (integer 3..7, default 4) */
  bladeCountZ?: number;
  /** Pitch-to-diameter ratio P/D (default 0.95) */
  pitchToDiameterRatio?: number;
  /** Propeller shaft centerline submergence depth h_s below waterline (m) */
  shaftImmersionM: number;
  /** Taylor wake fraction w (0 <= w < 0.6, default 0.25) */
  wakeFractionW?: number;
  /** Thrust deduction fraction t (0 <= t < 0.5, default 0.18) */
  thrustDeductionT?: number;
  /** Vessel class for Keller constant K (default 'merchant_single') */
  vesselClass?: PropellerVesselClass;
  /** Seawater density rho (kg/m^3, default 1025) */
  seawaterDensityKgPerM3?: number;
  /** Water vapor pressure P_v (Pa, default 1705 at 15 C) */
  vaporPressurePa?: number;
  /** Atmospheric surface pressure P_atm (Pa, default 101325) */
  atmosphericPressurePa?: number;
}

export interface NavalPropellerCavitationResult {
  /** Ship speed V_s (m/s) */
  shipSpeedMPerS: number;
  /** Propeller advance speed V_A = V_s * (1 - w) (m/s) */
  advanceSpeedMPerS: number;
  /** Advance coefficient J = V_A / (n * D) */
  advanceCoefficientJ: number;
  /** Hull efficiency eta_H = (1 - t) / (1 - w) */
  hullEfficiency: number;
  /** Effective hull resistance R_T = T * (1 - t) (kN) */
  effectiveHullResistanceKn: number;
  /** Effective tow power P_E = R_T * V_s (kW) */
  effectivePowerKw: number;
  /** Propeller thrust power P_T = T * V_A (kW) */
  thrustPowerKw: number;
  /** Resultant inflow velocity at 0.7R blade section V_0.7R (m/s) */
  resultantVelocity07RMPerS: number;
  /** Net static pressure margin at shaft centerline P_0 - P_v (kPa) */
  netStaticPressureKpa: number;
  /** Local cavitation number at 0.7R sigma_0.7R */
  cavitationNumber07R: number;
  /** Propeller projected blade area A_P (m^2) */
  projectedBladeAreaM2: number;
  /** Burrill thrust loading coefficient tau_c */
  burrillTauC: number;
  /** Burrill 2.5%, 5%, and 10% back-cavitation upper limits on tau_c */
  burrillLimit2_5Pct: number;
  burrillLimit5Pct: number;
  burrillLimit10Pct: number;
  /** Cavitation severity classification against Burrill chart */
  cavitationStatus: BurrillCavitationStatus;
  /** Keller (1966) minimum required expanded blade area ratio (AE/A0)_min */
  kellerMinExpandedAreaRatio: number;
  /** True when provided A_E/A_0 >= Keller minimum */
  meetsKellerAreaRatio: boolean;
}

const KNOT_TO_M_PER_S = 0.514444;
const GRAVITY_M_PER_S2 = 9.80665;

const KELLER_K_CONSTANT: Record<PropellerVesselClass, number> = {
  merchant_single: 0.2,
  merchant_twin: 0.1,
  naval_fast: 0.0,
};

/**
 * Evaluates Burrill back-cavitation diagram upper limits on thrust loading coefficient tau_c
 * as a function of local cavitation number sigma_0.7R.
 */
export function evaluateBurrillCavitationLimits(sigma07R: number): {
  limit2_5Pct: number;
  limit5Pct: number;
  limit10Pct: number;
} {
  if (!Number.isFinite(sigma07R) || sigma07R <= 0) {
    throw new Error('Local cavitation number sigma_0.7R must be finite and strictly positive');
  }
  const sPow = Math.pow(sigma07R, 0.74);
  return {
    limit2_5Pct: 0.28 * sPow,
    limit5Pct: 0.38 * sPow,
    limit10Pct: 0.48 * sPow,
  };
}

/**
 * Analyzes marine screw propeller hull interaction, Burrill back-cavitation margin,
 * and Keller minimum expanded blade area ratio.
 */
export function analyzeNavalPropellerCavitation(
  input: NavalPropellerCavitationInput
): NavalPropellerCavitationResult {
  const {
    shipSpeedKnots,
    propellerDiameterM: D,
    shaftRpm,
    thrustKn,
    expandedBladeAreaRatio: ear,
    bladeCountZ: Z = 4,
    pitchToDiameterRatio: pd = 0.95,
    shaftImmersionM: hs,
    wakeFractionW: w = 0.25,
    thrustDeductionT: t = 0.18,
    vesselClass = 'merchant_single',
    seawaterDensityKgPerM3: rho = 1025,
    vaporPressurePa: pv = 1705,
    atmosphericPressurePa: patm = 101325,
  } = input;

  if (shipSpeedKnots <= 0 || D <= 0 || shaftRpm <= 0 || thrustKn <= 0 || ear <= 0 || hs <= 0) {
    throw new Error('Speed, diameter, RPM, thrust, blade area ratio, and immersion must be positive');
  }
  if (!Number.isInteger(Z) || Z < 2 || Z > 12) {
    throw new Error('Blade count Z must be an integer between 2 and 12');
  }
  if (pd <= 0 || pd >= 4.0) {
    throw new Error('Pitch-to-diameter ratio P/D must lie in (0, 4.0)');
  }
  if (w < 0 || w >= 0.8 || t < 0 || t >= 0.8) {
    throw new Error('Wake fraction w and thrust deduction t must lie in [0, 0.8)');
  }

  const shipSpeedMPerS = shipSpeedKnots * KNOT_TO_M_PER_S;
  const advanceSpeedMPerS = shipSpeedMPerS * (1 - w);
  const nRevPerS = shaftRpm / 60;
  const advanceCoefficientJ = advanceSpeedMPerS / (nRevPerS * D);

  const hullEfficiency = (1 - t) / (1 - w);
  const effectiveHullResistanceKn = thrustKn * (1 - t);
  const effectivePowerKw = effectiveHullResistanceKn * shipSpeedMPerS;
  const thrustPowerKw = thrustKn * advanceSpeedMPerS;

  const vTangential07R = 0.7 * Math.PI * nRevPerS * D;
  const resultantVelocity07RMPerS = Math.hypot(advanceSpeedMPerS, vTangential07R);

  const netStaticPressurePa = patm + rho * GRAVITY_M_PER_S2 * hs - pv;
  const q07R = 0.5 * rho * resultantVelocity07RMPerS * resultantVelocity07RMPerS;
  const cavitationNumber07R = netStaticPressurePa / q07R;

  const discAreaM2 = (Math.PI / 4) * D * D;
  const expandedAreaM2 = ear * discAreaM2;
  const projectedFactor = Math.max(0.2, 1.067 - 0.229 * pd);
  const projectedBladeAreaM2 = expandedAreaM2 * projectedFactor;

  const thrustN = thrustKn * 1000;
  const burrillTauC = thrustN / (q07R * projectedBladeAreaM2);
  const limits = evaluateBurrillCavitationLimits(cavitationNumber07R);

  let cavitationStatus: BurrillCavitationStatus;
  if (burrillTauC <= limits.limit2_5Pct) {
    cavitationStatus = 'safe_under_2.5pct';
  } else if (burrillTauC <= limits.limit5Pct) {
    cavitationStatus = 'moderate_2.5_to_5pct';
  } else if (burrillTauC <= limits.limit10Pct) {
    cavitationStatus = 'heavy_5_to_10pct';
  } else {
    cavitationStatus = 'excessive_over_10pct';
  }

  const kellerK = KELLER_K_CONSTANT[vesselClass];
  const kellerMinExpandedAreaRatio =
    ((1.3 + 0.3 * Z) * thrustN) / (netStaticPressurePa * D * D) + kellerK;
  const meetsKellerAreaRatio = ear >= kellerMinExpandedAreaRatio;

  return {
    shipSpeedMPerS,
    advanceSpeedMPerS,
    advanceCoefficientJ,
    hullEfficiency,
    effectiveHullResistanceKn,
    effectivePowerKw,
    thrustPowerKw,
    resultantVelocity07RMPerS,
    netStaticPressureKpa: netStaticPressurePa / 1000,
    cavitationNumber07R,
    projectedBladeAreaM2,
    burrillTauC,
    burrillLimit2_5Pct: limits.limit2_5Pct,
    burrillLimit5Pct: limits.limit5Pct,
    burrillLimit10Pct: limits.limit10Pct,
    cavitationStatus,
    kellerMinExpandedAreaRatio,
    meetsKellerAreaRatio,
  };
}
