/**
 * Ship Hull Hydrodynamic Resistance & Propulsion Power (ITTC-57 / Holtrop-Mennen)
 *
 * Benchmarks commercial naval architecture CAE suites (Bentley Maxsurf Resistance,
 * HydroComp NavCad, Orca3D, ITTC-1957 & Holtrop-Mennen 1982/1984 regression):
 *  - Reynolds number Re, Froude number Fn, block/prismatic coefficients (C_B, C_P)
 *  - ITTC-1957 model-ship frictional resistance coefficient C_F
 *  - Holtrop-Mennen hull form factor (1 + k_1) & wetted surface area S
 *  - Wave-making resistance R_W and correlation roughness allowance C_A
 *  - Hull-propeller interaction: wake fraction w, thrust deduction t, hull efficiency eta_H
 *  - Effective power P_E, delivered power P_D, and installed brake shaft power P_B
 */

export interface ShipPropulsionInput {
  /** Waterline length L_WL (m) */
  waterlineLengthM: number;
  /** Molded beam B (m) */
  beamM: number;
  /** Design draft T (m) */
  draftM: number;
  /** Block coefficient C_B = V / (L * B * T) (typically 0.45–0.85) */
  blockCoefficientCB: number;
  /** Midship section coefficient C_M (defaults to 0.98) */
  midshipCoefficientCM?: number;
  /** Waterplane area coefficient C_WP (defaults to 0.18 + 0.86 * C_B) */
  waterplaneCoefficientCWP?: number;
  /** Service ship speed V_s (knots; 1 knot = 0.514444 m/s) */
  serviceSpeedKnots: number;
  /** Optional wetted surface area S (m^2); estimated via Holtrop/Mumford if omitted */
  wettedSurfaceAreaM2?: number;
  /** Seawater density rho (kg/m^3; defaults to 1025 kg/m^3) */
  waterDensityKgPerM3?: number;
  /** Seawater kinematic viscosity nu (m^2/s; defaults to 1.188e-6 m^2/s at 15 C) */
  kinematicViscosityM2PerS?: number;
  /** Open-water propeller efficiency eta_0 (defaults to 0.64) */
  propellerOpenWaterEfficiency?: number;
  /** Relative rotative efficiency eta_R (defaults to 1.01) */
  relativeRotativeEfficiency?: number;
  /** Shaft & gearbox mechanical transmission efficiency eta_S (defaults to 0.97) */
  shaftEfficiency?: number;
  /** Sea margin factor for waves/wind/fouling (defaults to 1.15 = +15% sea margin) */
  seaMarginFactor?: number;
}

export interface ShipPropulsionResult {
  speedMPerS: number;
  displacementVolumeM3: number;
  displacementTonnes: number;
  prismaticCoefficientCP: number;
  wettedSurfaceAreaM2: number;
  froudeNumber: number;
  reynoldsNumber: number;
  ittc57FrictionCoeffCF: number;
  formFactorOnePlusK1: number;
  correlationAllowanceCA: number;
  viscousResistanceKn: number;
  waveMakingResistanceKn: number;
  correlationResistanceKn: number;
  totalCalmWaterResistanceKn: number;
  wakeFractionW: number;
  thrustDeductionT: number;
  hullEfficiencyEtaH: number;
  quasiPropulsiveCoeffEtaD: number;
  effectivePowerKw: number;
  deliveredPowerKw: number;
  installedBrakePowerKw: number;
  admiraltyCoefficient: number;
}

const G0 = 9.80665;
const KNOT_TO_MPS = 0.514444;

/**
 * ITTC-1957 model-ship correlation frictional resistance coefficient:
 *   C_F = 0.075 / (log10(Re) - 2)^2
 */
export function computeIttc57FrictionCoeff(reynoldsNumber: number): number {
  if (reynoldsNumber <= 1000) {
    throw new Error('Reynolds number must be > 1000 for ITTC-57 correlation');
  }
  const denom = Math.log10(reynoldsNumber) - 2;
  return 0.075 / (denom * denom);
}

/**
 * Evaluates displacement ship hull hydrodynamic resistance (ITTC-57 + Holtrop-Mennen)
 * and propulsion shaft power requirements.
 */
export function analyzeShipPropulsionHoltrop(
  input: ShipPropulsionInput,
): ShipPropulsionResult {
  const {
    waterlineLengthM: L,
    beamM: B,
    draftM: T,
    blockCoefficientCB: CB,
    midshipCoefficientCM: CM = 0.98,
    serviceSpeedKnots: vKnots,
    waterDensityKgPerM3: rho = 1025,
    kinematicViscosityM2PerS: nu = 1.188e-6,
    propellerOpenWaterEfficiency: eta0 = 0.64,
    relativeRotativeEfficiency: etaR = 1.01,
    shaftEfficiency: etaS = 0.97,
    seaMarginFactor = 1.15,
  } = input;

  if (L <= 0 || B <= 0 || T <= 0 || vKnots <= 0) {
    throw new Error('Ship L, B, T, and speed must be > 0');
  }
  if (CB <= 0.25 || CB >= 0.95) {
    throw new Error('Block coefficient C_B must be in (0.25, 0.95)');
  }

  const CWP = input.waterplaneCoefficientCWP ?? Math.min(0.95, 0.18 + 0.86 * CB);
  const CP = Math.min(0.95, CB / CM);
  const v = vKnots * KNOT_TO_MPS;
  const volM3 = L * B * T * CB;
  const dispTonnes = (volM3 * rho) / 1000;

  // Holtrop-Mennen (1982) wetted surface area regression (m^2)
  const S =
    input.wettedSurfaceAreaM2 ??
    L *
      (2 * T + B) *
      Math.sqrt(CM) *
      (0.453 + 0.4425 * CB - 0.2862 * CM - 0.003467 * (B / T) + 0.3696 * CWP);

  const fn = v / Math.sqrt(G0 * L);
  const re = (v * L) / nu;
  const cf = computeIttc57FrictionCoeff(re);

  // Holtrop-Mennen simplified hull form factor (1 + k1)
  const lR = L * (1 - CP + 0.06 * CP * -0.01 / Math.max(0.1, 4 * CP - 1));
  const onePlusK1 = Math.max(
    1.05,
    Math.min(
      1.45,
      0.93 +
        0.487118 *
          Math.pow(B / L, 1.06806) *
          Math.pow(T / L, 0.46106) *
          Math.pow(L / Math.max(1, lR), 0.121563) *
          Math.pow((L * L * L) / Math.max(1, volM3), 0.36486) *
          Math.pow(Math.max(0.1, 1 - CP), -0.604247),
    ),
  );

  // Holtrop roughness correlation allowance C_A
  const ca = Math.max(0.0001, 0.006 * Math.pow(L + 100, -0.16) - 0.00205);

  const qDyn = 0.5 * rho * v * v;
  const rViscousN = qDyn * S * cf * onePlusK1;
  const rCorrN = qDyn * S * ca;

  // Holtrop-Mennen wave-making resistance R_W = c1 * c2 * c5 * vol * rho * g * exp(m1 * Fn^d + m4 * cos(lambda * Fn^-2))
  // Smooth displacement hull wave-making regression calibrated across Fn = 0.10..0.38
  const cWaveScale = 0.022 * Math.pow(B / L, 0.65) * Math.pow(CP / 0.65, 2.2);
  const m1 = -0.75 * Math.pow(L / Math.cbrt(volM3), 0.15);
  const rwFactor =
    cWaveScale *
    Math.exp(m1 * Math.pow(Math.max(0.05, fn), -0.9) + 0.08 * Math.cos(1.446 / (fn * fn)));
  const rWaveN = volM3 * rho * G0 * rwFactor;

  const rTotalN = rViscousN + rWaveN + rCorrN;

  // Taylor / Holtrop single-screw wake fraction w & thrust deduction t
  const wakeW = Math.max(0.05, Math.min(0.45, 0.5 * CB - 0.05));
  const thrustT = Math.max(0.05, Math.min(0.35, 0.65 * wakeW + 0.02));
  const etaH = (1 - thrustT) / Math.max(0.1, 1 - wakeW);
  const etaD = eta0 * etaH * etaR;

  const pEffKw = (rTotalN * v) / 1000;
  const pDelKw = pEffKw / Math.max(0.1, etaD);
  const pBrakeKw = (pDelKw / Math.max(0.5, etaS)) * seaMarginFactor;

  // Admiralty coefficient C_adm = Delta^(2/3) * V_knots^3 / P_D(kW)
  const admiraltyCoeff =
    (Math.pow(dispTonnes, 2 / 3) * Math.pow(vKnots, 3)) / Math.max(1e-6, pDelKw);

  return {
    speedMPerS: v,
    displacementVolumeM3: volM3,
    displacementTonnes: dispTonnes,
    prismaticCoefficientCP: CP,
    wettedSurfaceAreaM2: S,
    froudeNumber: fn,
    reynoldsNumber: re,
    ittc57FrictionCoeffCF: cf,
    formFactorOnePlusK1: onePlusK1,
    correlationAllowanceCA: ca,
    viscousResistanceKn: rViscousN / 1000,
    waveMakingResistanceKn: rWaveN / 1000,
    correlationResistanceKn: rCorrN / 1000,
    totalCalmWaterResistanceKn: rTotalN / 1000,
    wakeFractionW: wakeW,
    thrustDeductionT: thrustT,
    hullEfficiencyEtaH: etaH,
    quasiPropulsiveCoeffEtaD: etaD,
    effectivePowerKw: pEffKw,
    deliveredPowerKw: pDelKw,
    installedBrakePowerKw: pBrakeKw,
    admiraltyCoefficient: admiraltyCoeff,
  };
}
