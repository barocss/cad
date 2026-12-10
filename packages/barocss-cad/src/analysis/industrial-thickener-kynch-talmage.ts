/**
 * Mineral Processing Gravity Thickener & Clarifier Solver (Kynch & Talmage-Fitch)
 *
 * Benchmarks Outotec, FLSmidth & METSIM continuous thickener sizing:
 * - Feed, underflow, and clear overflow mass & volumetric pulp balances
 * - Talmage-Fitch (1955) Kynch flux-limited unit thickening area & critical solids flux G_L
 * - Free-settling clarification overflow rise-rate check & governing diameter selection
 * - Continuous rake drive torque sizing (T = K * D^2), tip speed & drive motor power
 */

export type ThickenerGoverningMode = 'thickening_limited' | 'clarification_limited';

export interface IndustrialThickenerInput {
  /** Dry ore/tailings solids feed rate W_s (metric tonnes/hr) */
  drySolidsFeedTph: number;
  /** Feed slurry solids mass fraction w_F (0 < w_F < w_U) */
  feedSolidsMassFraction: number;
  /** Target underflow slurry solids mass fraction w_U (w_F < w_U < 0.85) */
  underflowSolidsMassFraction: number;
  /** Solid particle density rho_s (kg/m^3, e.g. 2700) */
  solidDensityKgPerM3: number;
  /** Carrier liquid density rho_l (kg/m^3, default 1000) */
  liquidDensityKgPerM3?: number;
  /** Initial batch settling cylinder height H_0 (m) */
  batchInitialHeightM: number;
  /** Initial batch settling solids concentration C_0 (kg/m^3) */
  batchInitialConcKgPerM3: number;
  /** Talmage-Fitch underflow tangent intersection time t_u (hours) */
  talmageUnderflowTimeHr: number;
  /** Free-settling hindered interface velocity in clarification zone v_free (m/hr) */
  freeSettlingVelocityMPerHr: number;
  /** Engineering area safety/scale-up factor SF_A (default 1.25) */
  areaSafetyFactor?: number;
  /** Rake torque duty factor K (N*m/m^2: light 75, standard 150, heavy 250, paste 450; default 150) */
  rakeTorqueFactorK?: number;
  /** Peripheral rake tip speed v_tip (m/s, default 0.10) */
  rakeTipSpeedMPerS?: number;
}

export interface IndustrialThickenerResult {
  /** Feed and underflow pulp densities (kg/m^3) */
  feedPulpDensityKgPerM3: number;
  underflowPulpDensityKgPerM3: number;
  /** Feed and underflow volumetric solids concentrations (kg/m^3) */
  feedSolidsConcKgPerM3: number;
  underflowSolidsConcKgPerM3: number;
  /** Volumetric slurry/water flow rates (m^3/hr) */
  feedSlurryRateM3PerHr: number;
  underflowSlurryRateM3PerHr: number;
  overflowWaterRateM3PerHr: number;
  /** Talmage-Fitch critical limiting solids flux G_L (kg / (m^2 * hr)) */
  criticalSolidsFluxKgPerM2Hr: number;
  /** Net Talmage-Fitch unit thickening area UA (m^2 / (tonne/day)) */
  unitThickeningAreaM2PerTpd: number;
  /** Required thickening-zone & clarification-zone areas including safety factor (m^2) */
  requiredThickeningAreaM2: number;
  requiredClarificationAreaM2: number;
  /** Governing thickener design area (m^2) & limiting regime */
  governingAreaM2: number;
  governingMode: ThickenerGoverningMode;
  /** Required thickener tank diameter D (m) */
  thickenerDiameterM: number;
  /** Operating overflow liquid rise velocity (m/hr) */
  operatingRiseRateMPerHr: number;
  /** Operating dry solids flux loading (t / (m^2 * hr)) */
  operatingSolidsFluxTPerM2Hr: number;
  /** Continuous rake drive torque T = K * D^2 (kN*m) */
  rakeDesignTorqueKnM: number;
  /** Rake shaft rotational speed (rpm) */
  rakeShaftRpm: number;
  /** Continuous rake drive shaft mechanical power (kW) */
  rakeDrivePowerKw: number;
}

/**
 * Computes Kynch / Talmage-Fitch critical solids flux G_L (kg/(m^2*hr)) and unit area (m^2/tpd)
 * from a batch settling cylinder test (H_0, C_0, t_u).
 */
export function computeTalmageFitchUnitArea(
  batchInitialHeightM: number,
  batchInitialConcKgPerM3: number,
  talmageUnderflowTimeHr: number
): { criticalFluxKgPerM2Hr: number; unitAreaM2PerTpd: number } {
  if (batchInitialHeightM <= 0 || batchInitialConcKgPerM3 <= 0 || talmageUnderflowTimeHr <= 0) {
    throw new Error('Batch height, initial solids concentration, and Talmage time tu must be positive');
  }
  const criticalFluxKgPerM2Hr = (batchInitialConcKgPerM3 * batchInitialHeightM) / talmageUnderflowTimeHr;
  const unitAreaM2PerTpd = 1000 / (24 * criticalFluxKgPerM2Hr);
  return { criticalFluxKgPerM2Hr, unitAreaM2PerTpd };
}

/**
 * Sizes a continuous gravity thickener/clarifier using Talmage-Fitch thickening flux,
 * clarification rise-rate screening, and Outotec K*D^2 rake torque scaling.
 */
export function analyzeIndustrialThickener(
  input: IndustrialThickenerInput
): IndustrialThickenerResult {
  const {
    drySolidsFeedTph: ws,
    feedSolidsMassFraction: wF,
    underflowSolidsMassFraction: wU,
    solidDensityKgPerM3: rhoS,
    liquidDensityKgPerM3: rhoL = 1000,
    batchInitialHeightM,
    batchInitialConcKgPerM3,
    talmageUnderflowTimeHr,
    freeSettlingVelocityMPerHr: vFree,
    areaSafetyFactor: sf = 1.25,
    rakeTorqueFactorK: K = 150,
    rakeTipSpeedMPerS: vTip = 0.1,
  } = input;

  if (ws <= 0 || rhoS <= rhoL || rhoL <= 0 || vFree <= 0 || sf <= 0 || K <= 0 || vTip <= 0) {
    throw new Error('Feed rate, densities (rho_s > rho_l), settling velocity, safety factor, and rake params must be valid');
  }
  if (wF <= 0 || wF >= wU || wU >= 0.9) {
    throw new Error('Solids mass fractions must satisfy 0 < wF < wU < 0.90');
  }

  const pulpDensity = (w: number): number => 1 / (w / rhoS + (1 - w) / rhoL);
  const feedPulpDensityKgPerM3 = pulpDensity(wF);
  const underflowPulpDensityKgPerM3 = pulpDensity(wU);
  const feedSolidsConcKgPerM3 = wF * feedPulpDensityKgPerM3;
  const underflowSolidsConcKgPerM3 = wU * underflowPulpDensityKgPerM3;

  const feedDilution = (1 - wF) / wF;
  const underflowDilution = (1 - wU) / wU;
  const solidsKgPerHr = ws * 1000;

  const overflowWaterRateM3PerHr = (solidsKgPerHr * (feedDilution - underflowDilution)) / rhoL;
  const underflowSlurryRateM3PerHr = solidsKgPerHr / underflowSolidsConcKgPerM3;
  const feedSlurryRateM3PerHr = solidsKgPerHr / feedSolidsConcKgPerM3;

  const tf = computeTalmageFitchUnitArea(
    batchInitialHeightM,
    batchInitialConcKgPerM3,
    talmageUnderflowTimeHr
  );

  const requiredThickeningAreaM2 = sf * (solidsKgPerHr / tf.criticalFluxKgPerM2Hr);
  const requiredClarificationAreaM2 = sf * (overflowWaterRateM3PerHr / vFree);

  const governingMode: ThickenerGoverningMode =
    requiredThickeningAreaM2 >= requiredClarificationAreaM2
      ? 'thickening_limited'
      : 'clarification_limited';
  const governingAreaM2 = Math.max(requiredThickeningAreaM2, requiredClarificationAreaM2);
  const thickenerDiameterM = Math.sqrt((4 * governingAreaM2) / Math.PI);

  const operatingRiseRateMPerHr = overflowWaterRateM3PerHr / governingAreaM2;
  const operatingSolidsFluxTPerM2Hr = ws / governingAreaM2;

  const rakeDesignTorqueNm = K * thickenerDiameterM * thickenerDiameterM;
  const rakeDesignTorqueKnM = rakeDesignTorqueNm / 1000;
  const rakeOmegaRadPerS = (2 * vTip) / thickenerDiameterM;
  const rakeShaftRpm = (rakeOmegaRadPerS * 60) / (2 * Math.PI);
  const rakeDrivePowerKw = (rakeDesignTorqueNm * rakeOmegaRadPerS) / 1000;

  return {
    feedPulpDensityKgPerM3,
    underflowPulpDensityKgPerM3,
    feedSolidsConcKgPerM3,
    underflowSolidsConcKgPerM3,
    feedSlurryRateM3PerHr,
    underflowSlurryRateM3PerHr,
    overflowWaterRateM3PerHr,
    criticalSolidsFluxKgPerM2Hr: tf.criticalFluxKgPerM2Hr,
    unitThickeningAreaM2PerTpd: tf.unitAreaM2PerTpd,
    requiredThickeningAreaM2,
    requiredClarificationAreaM2,
    governingAreaM2,
    governingMode,
    thickenerDiameterM,
    operatingRiseRateMPerHr,
    operatingSolidsFluxTPerM2Hr,
    rakeDesignTorqueKnM,
    rakeShaftRpm,
    rakeDrivePowerKw,
  };
}
