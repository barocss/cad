/**
 * Two-Phase Vapor-Liquid Pipe Flow (Lockhart-Martinelli / Chisholm / Zivi)
 *
 * Benchmarks commercial multiphase process & refrigeration CAE suites
 * (Aspen HYSYS, Schlumberger OLGA, HTRI Xist, Whalley Two-Phase Flow) for
 * boiling, condensing, and gas-liquid pipe flows:
 *  - Superficial liquid & vapor velocities (j_L, j_G) and phase Reynolds numbers
 *  - Lockhart-Martinelli parameter X (tt, vt, tv, vv regimes)
 *  - Chisholm two-phase friction multipliers phi_L^2 and phi_G^2
 *  - Zivi slip-ratio & homogeneous vapor void fractions (alpha_Zivi, alpha_hom)
 *  - Frictional, gravitational (inclined pipe), and phase-change accelerational
 *    pressure drop components
 *  - Simplified Taitel-Dukler / Baker horizontal flow regime classification
 */

export type TwoPhaseViscosityRegime = 'tt' | 'vt' | 'tv' | 'vv';

export type HorizontalFlowRegime =
  | 'stratified'
  | 'slug-intermittent'
  | 'annular'
  | 'dispersed-bubble';

export interface TwoPhasePipeFlowInput {
  /** Total two-phase mass flow rate m_dot (kg/s) */
  totalMassFlowKgPerS: number;
  /** Vapor mass quality x (0 < x < 1) */
  vaporQuality: number;
  /** Pipe internal diameter D (m) */
  pipeDiameterM: number;
  /** Pipe length L (m) */
  pipeLengthM: number;
  /** Pipe inclination angle theta from horizontal (deg; +90 vertical up, 0 horizontal; defaults to 0) */
  inclinationDeg?: number;
  /** Liquid density rho_L (kg/m^3) */
  liquidDensityKgPerM3: number;
  /** Vapor density rho_G (kg/m^3) */
  vaporDensityKgPerM3: number;
  /** Liquid dynamic viscosity mu_L (Pa*s) */
  liquidViscosityPaS: number;
  /** Vapor dynamic viscosity mu_G (Pa*s) */
  vaporViscosityPaS: number;
  /** Optional outlet vapor quality x_out for evaporation/condensation acceleration dP */
  outletVaporQuality?: number;
  /** Surface tension sigma (N/m; defaults to 0.015 N/m typical refrigerant/hydrocarbon) */
  surfaceTensionNPerM?: number;
}

export interface TwoPhasePipeFlowResult {
  totalMassFluxKgPerM2S: number;
  superficialLiquidVelMPerS: number;
  superficialVaporVelMPerS: number;
  reynoldsLiquid: number;
  reynoldsVapor: number;
  viscosityRegime: TwoPhaseViscosityRegime;
  chisholmC: number;
  lockhartMartinelliX: number;
  phiLiquidSquared: number;
  phiVaporSquared: number;
  liquidOnlyFrictionGradientPaPerM: number;
  vaporOnlyFrictionGradientPaPerM: number;
  twoPhaseFrictionGradientPaPerM: number;
  homogeneousVoidFraction: number;
  ziviVoidFraction: number;
  mixtureDensityKgPerM3: number;
  frictionalPressureDropPa: number;
  gravitationalPressureDropPa: number;
  accelerationalPressureDropPa: number;
  totalPressureDropPa: number;
  flowRegime: HorizontalFlowRegime;
}

const G0 = 9.80665;

/**
 * Fanning friction factor f for smooth pipe (laminar 16/Re or Blasius 0.079*Re^-0.25).
 */
function smoothFanningFriction(re: number): number {
  const r = Math.max(1e-3, re);
  if (r < 2300) {
    return 16 / r;
  }
  return 0.079 * Math.pow(r, -0.25);
}

/**
 * Zivi minimum-entropy-production two-phase void fraction:
 *   S = (rho_L / rho_G)^(1/3)
 *   alpha = 1 / (1 + ((1 - x)/x) * (rho_G / rho_L) * S)
 *         = 1 / (1 + ((1 - x)/x) * (rho_G / rho_L)^(2/3))
 */
export function computeZiviVoidFraction(
  quality: number,
  liquidDensityKgPerM3: number,
  vaporDensityKgPerM3: number,
): number {
  if (quality <= 0) return 0;
  if (quality >= 1) return 1;
  const slipTerm = ((1 - quality) / quality) * Math.pow(vaporDensityKgPerM3 / liquidDensityKgPerM3, 2 / 3);
  return 1 / (1 + slipTerm);
}

/**
 * Homogeneous (no-slip, S = 1) two-phase void fraction:
 *   alpha_H = 1 / (1 + ((1 - x)/x) * (rho_G / rho_L))
 */
export function computeHomogeneousVoidFraction(
  quality: number,
  liquidDensityKgPerM3: number,
  vaporDensityKgPerM3: number,
): number {
  if (quality <= 0) return 0;
  if (quality >= 1) return 1;
  return 1 / (1 + ((1 - quality) / quality) * (vaporDensityKgPerM3 / liquidDensityKgPerM3));
}

/**
 * Evaluates two-phase vapor-liquid pipe flow using Lockhart-Martinelli & Chisholm
 * correlations, Zivi void fraction, and frictional + gravity + acceleration dP.
 */
export function analyzeTwoPhasePipeFlow(
  input: TwoPhasePipeFlowInput,
): TwoPhasePipeFlowResult {
  const {
    totalMassFlowKgPerS: mDot,
    vaporQuality: x,
    pipeDiameterM: D,
    pipeLengthM: L,
    inclinationDeg = 0,
    liquidDensityKgPerM3: rhoL,
    vaporDensityKgPerM3: rhoG,
    liquidViscosityPaS: muL,
    vaporViscosityPaS: muG,
    outletVaporQuality,
  } = input;

  if (mDot <= 0 || D <= 0 || L <= 0 || rhoL <= 0 || rhoG <= 0 || muL <= 0 || muG <= 0) {
    throw new Error('Mass flow, pipe geometry, and fluid properties must be > 0');
  }
  if (x <= 0 || x >= 1) {
    throw new Error('Two-phase vaporQuality x must be strictly between 0 and 1');
  }

  const area = (Math.PI * D * D) / 4;
  const G = mDot / area; // total mass flux kg/(m^2*s)
  const gL = G * (1 - x);
  const gG = G * x;

  const jL = gL / rhoL;
  const jG = gG / rhoG;

  const reL = (gL * D) / muL;
  const reG = (gG * D) / muG;

  const fL = smoothFanningFriction(reL);
  const fG = smoothFanningFriction(reG);

  // Single-phase pressure gradients (dp/dz = 2 * f_Fanning * G_phase^2 / (rho * D))
  const dpDzL = (2 * fL * gL * gL) / (rhoL * D);
  const dpDzG = (2 * fG * gG * gG) / (rhoG * D);

  // Lockhart-Martinelli parameter X = sqrt((dp/dz)_L / (dp/dz)_G)
  const X = Math.sqrt(dpDzL / Math.max(1e-18, dpDzG));

  // Chisholm C parameter by laminar (<2000) vs turbulent (>=2000) phase regime
  const liqTurb = reL >= 2000;
  const vapTurb = reG >= 2000;
  let viscosityRegime: TwoPhaseViscosityRegime;
  let C: number;
  if (liqTurb && vapTurb) {
    viscosityRegime = 'tt';
    C = 20;
  } else if (!liqTurb && vapTurb) {
    viscosityRegime = 'vt';
    C = 12;
  } else if (liqTurb && !vapTurb) {
    viscosityRegime = 'tv';
    C = 10;
  } else {
    viscosityRegime = 'vv';
    C = 5;
  }

  // Chisholm multipliers: phi_L^2 = 1 + C/X + 1/X^2, phi_G^2 = 1 + C*X + X^2
  const phiL2 = 1 + C / X + 1 / (X * X);
  const phiG2 = 1 + C * X + X * X;
  const dpDzTwoPhase = phiL2 * dpDzL;

  const alphaHom = computeHomogeneousVoidFraction(x, rhoL, rhoG);
  const alphaZivi = computeZiviVoidFraction(x, rhoL, rhoG);
  const rhoMix = alphaZivi * rhoG + (1 - alphaZivi) * rhoL;

  const dpFriction = dpDzTwoPhase * L;
  const thetaRad = (inclinationDeg * Math.PI) / 180;
  const dpGravity = rhoMix * G0 * L * Math.sin(thetaRad);

  // Accelerational pressure drop due to quality change x -> x_out
  let dpAccel = 0;
  if (outletVaporQuality !== undefined && outletVaporQuality !== x) {
    const xIn = x;
    const xOut = Math.max(0.001, Math.min(0.999, outletVaporQuality));
    const aIn = computeZiviVoidFraction(xIn, rhoL, rhoG);
    const aOut = computeZiviVoidFraction(xOut, rhoL, rhoG);
    const momIn = (xIn * xIn) / (rhoG * aIn) + ((1 - xIn) * (1 - xIn)) / (rhoL * (1 - aIn));
    const momOut = (xOut * xOut) / (rhoG * aOut) + ((1 - xOut) * (1 - xOut)) / (rhoL * (1 - aOut));
    dpAccel = G * G * (momOut - momIn);
  }

  // Simplified flow regime classification using dimensionless vapor velocity j*_G & void fraction
  const jStarG = jG * Math.sqrt(rhoG / (G0 * D * Math.max(1, rhoL - rhoG)));
  let flowRegime: HorizontalFlowRegime;
  if (alphaZivi > 0.72 && jStarG > 0.8) {
    flowRegime = 'annular';
  } else if (jL > 1.5 && alphaZivi < 0.35) {
    flowRegime = 'dispersed-bubble';
  } else if (jStarG < 0.35 && jL < 0.4) {
    flowRegime = 'stratified';
  } else {
    flowRegime = 'slug-intermittent';
  }

  return {
    totalMassFluxKgPerM2S: G,
    superficialLiquidVelMPerS: jL,
    superficialVaporVelMPerS: jG,
    reynoldsLiquid: reL,
    reynoldsVapor: reG,
    viscosityRegime,
    chisholmC: C,
    lockhartMartinelliX: X,
    phiLiquidSquared: phiL2,
    phiVaporSquared: phiG2,
    liquidOnlyFrictionGradientPaPerM: dpDzL,
    vaporOnlyFrictionGradientPaPerM: dpDzG,
    twoPhaseFrictionGradientPaPerM: dpDzTwoPhase,
    homogeneousVoidFraction: alphaHom,
    ziviVoidFraction: alphaZivi,
    mixtureDensityKgPerM3: rhoMix,
    frictionalPressureDropPa: dpFriction,
    gravitationalPressureDropPa: dpGravity,
    accelerationalPressureDropPa: dpAccel,
    totalPressureDropPa: dpFriction + dpGravity + dpAccel,
    flowRegime,
  };
}
