export interface EspPrecipitatorInput {
  /** Volumetric gas flow rate Q (m^3/s) */
  gasFlowRateM3PerS: number;
  /** Total collecting plate area A (m^2); optional if channel geometry is supplied */
  totalCollectionAreaM2?: number;
  /** Number of parallel gas passages (channels) */
  numChannels?: number;
  /** Plate height H (m) */
  plateHeightM?: number;
  /** Total active collecting field length L (m) */
  activeLengthM?: number;
  /** Plate-to-plate channel spacing 2*s (m); defaults to 0.30 m */
  plateSpacingM?: number;
  /** Effective particle migration velocity w_e (m/s); computed from physics if omitted */
  migrationVelocityMPerS?: number;
  /** Matts-Ohnfeldt exponent k for polydisperse dust (typical 0.4–0.6); defaults to 0.5 */
  mattsOhnfeldtExponent?: number;
  /** Applied peak/average operating electric field strength E_0 (V/m); defaults to 4.0e5 V/m */
  chargingFieldVPerM?: number;
  /** Collecting electric field strength E_p (V/m); defaults to chargingFieldVPerM */
  collectingFieldVPerM?: number;
  /** Representative particle diameter d_p (microns); defaults to 2.0 um */
  particleDiameterUm?: number;
  /** Particle relative dielectric constant epsilon_r; defaults to 5.0 */
  particleDielectricConst?: number;
  /** Gas dynamic viscosity mu (Pa*s); defaults to 2.2e-5 Pa*s (~150 C flue gas) */
  gasViscosityPaS?: number;
  /** Gas mean free path lambda_g (m); defaults to 9.5e-8 m (~150 C air) */
  gasMeanFreePathM?: number;
  /** Inlet dust concentration (mg/Nm^3); defaults to 10000 mg/Nm^3 */
  inletConcentrationMgPerM3?: number;
  /** Target collection efficiency (0..1); defaults to 0.995 (99.5%) */
  targetEfficiency?: number;
  /** Specific corona power density (W/m^2 of collecting plate); defaults to 18 W/m^2 */
  coronaPowerDensityWPerM2?: number;
}

export interface EspPrecipitatorResult {
  gasFlowRateM3PerS: number;
  totalCollectionAreaM2: number;
  specificCollectionAreaSPerM: number;
  gasVelocityMPerS: number;
  residenceTimeS: number;
  cunninghamSlipFactor: number;
  theoreticalMigrationVelocityMPerS: number;
  effectiveMigrationVelocityMPerS: number;
  deutschEfficiency: number;
  deutschPenetration: number;
  mattsOhnfeldtEfficiency: number;
  mattsOhnfeldtPenetration: number;
  inletConcentrationMgPerM3: number;
  outletConcentrationDeutschMgPerM3: number;
  outletConcentrationMattsMgPerM3: number;
  requiredAreaDeutschM2: number;
  requiredAreaMattsM2: number;
  requiredScaDeutschSPerM: number;
  coronaPowerKw: number;
  specificPowerWPerM3PerMin: number;
  meetsTargetEfficiency: boolean;
}

const EPSILON_0 = 8.8541878128e-12; // F/m

/**
 * Cunningham slip correction factor C_c for fine aerosols:
 *   C_c = 1 + (2 * lambda / d_p) * (1.257 + 0.4 * exp(-1.1 * d_p / (2 * lambda)))
 */
export function computeCunninghamSlipFactor(
  particleDiameterM: number,
  gasMeanFreePathM = 9.5e-8,
): number {
  if (particleDiameterM <= 0) {
    throw new Error('Particle diameter must be > 0');
  }
  const kn = (2 * gasMeanFreePathM) / particleDiameterM;
  return 1 + kn * (1.257 + 0.4 * Math.exp(-1.1 / kn));
}

/**
 * Theoretical electrostatic drift (migration) velocity w_th (m/s)
 * under field charging (Pauthenier saturation charge):
 *   p = 3 * epsilon_r / (epsilon_r + 2)
 *   q_s = pi * epsilon_0 * p * E_0 * d_p^2
 *   w_th = (q_s * E_p * C_c) / (3 * pi * mu * d_p)
 *        = (epsilon_0 * p * E_0 * E_p * d_p * C_c) / (3 * mu)
 */
export function computeEspMigrationVelocity(
  particleDiameterUm: number,
  chargingFieldVPerM: number,
  collectingFieldVPerM: number,
  particleDielectricConst = 5.0,
  gasViscosityPaS = 2.2e-5,
  gasMeanFreePathM = 9.5e-8,
): { migrationVelocityMPerS: number; cunninghamSlipFactor: number } {
  const dp = particleDiameterUm * 1e-6;
  const cc = computeCunninghamSlipFactor(dp, gasMeanFreePathM);
  const p = (3 * particleDielectricConst) / (particleDielectricConst + 2);
  const wTh =
    (EPSILON_0 * p * chargingFieldVPerM * collectingFieldVPerM * dp * cc) /
    (3 * gasViscosityPaS);
  return { migrationVelocityMPerS: wTh, cunninghamSlipFactor: cc };
}

/**
 * Deutsch-Anderson collection efficiency:
 *   eta = 1 - exp(-w_e * A / Q) = 1 - exp(-w_e * SCA)
 */
export function computeDeutschEfficiency(
  migrationVelocityMPerS: number,
  scaSPerM: number,
): number {
  if (migrationVelocityMPerS < 0 || scaSPerM < 0) {
    throw new Error('Migration velocity and SCA must be >= 0');
  }
  return 1 - Math.exp(-migrationVelocityMPerS * scaSPerM);
}

/**
 * Matts-Ohnfeldt modified Deutsch equation for polydisperse industrial dusts:
 *   eta = 1 - exp(-(w_k * A / Q)^k)
 */
export function computeMattsOhnfeldtEfficiency(
  migrationVelocityMPerS: number,
  scaSPerM: number,
  exponentK = 0.5,
): number {
  if (migrationVelocityMPerS < 0 || scaSPerM < 0 || exponentK <= 0) {
    throw new Error('Migration velocity, SCA >= 0 and exponent k > 0 required');
  }
  return 1 - Math.exp(-Math.pow(migrationVelocityMPerS * scaSPerM, exponentK));
}

/**
 * Evaluates an industrial Electrostatic Precipitator (ESP) for flue gas
 * particulate collection using Deutsch-Anderson and Matts-Ohnfeldt models,
 * Specific Collection Area (SCA), gas velocity, residence time, and corona power.
 */
export function analyzeElectrostaticPrecipitator(
  input: EspPrecipitatorInput,
): EspPrecipitatorResult {
  const {
    gasFlowRateM3PerS: Q,
    plateSpacingM = 0.3,
    mattsOhnfeldtExponent: k = 0.5,
    chargingFieldVPerM = 4.0e5,
    collectingFieldVPerM = chargingFieldVPerM,
    particleDiameterUm = 2.0,
    particleDielectricConst = 5.0,
    gasViscosityPaS = 2.2e-5,
    gasMeanFreePathM = 9.5e-8,
    inletConcentrationMgPerM3 = 10000,
    targetEfficiency = 0.995,
    coronaPowerDensityWPerM2 = 18,
  } = input;

  if (Q <= 0) {
    throw new Error('Gas flow rate Q must be > 0');
  }
  if (targetEfficiency <= 0 || targetEfficiency >= 1) {
    throw new Error('Target efficiency must be in (0, 1)');
  }

  let totalAreaM2: number;
  let gasVelocityMPerS: number;
  let residenceTimeS: number;

  if (
    input.numChannels !== undefined &&
    input.plateHeightM !== undefined &&
    input.activeLengthM !== undefined
  ) {
    if (input.numChannels <= 0 || input.plateHeightM <= 0 || input.activeLengthM <= 0) {
      throw new Error('ESP channel geometry dimensions must be > 0');
    }
    // Each channel has 2 active collecting plate surfaces
    totalAreaM2 =
      input.totalCollectionAreaM2 ??
      2 * input.numChannels * input.plateHeightM * input.activeLengthM;
    const crossSectionArea = input.numChannels * input.plateHeightM * plateSpacingM;
    gasVelocityMPerS = Q / crossSectionArea;
    residenceTimeS = input.activeLengthM / gasVelocityMPerS;
  } else if (input.totalCollectionAreaM2 !== undefined && input.totalCollectionAreaM2 > 0) {
    totalAreaM2 = input.totalCollectionAreaM2;
    // Estimate gas velocity from typical 1.2 m/s if channel geometry not provided
    gasVelocityMPerS = 1.2;
    // SCA = A / Q = (2 * L) / (s_spacing * v) => t_res = L / v = SCA * s_spacing / 2
    residenceTimeS = (totalAreaM2 / Q) * (plateSpacingM / 2);
  } else {
    throw new Error('Provide either totalCollectionAreaM2 or (numChannels, plateHeightM, activeLengthM)');
  }

  const sca = totalAreaM2 / Q;

  const { migrationVelocityMPerS: wTh, cunninghamSlipFactor } =
    computeEspMigrationVelocity(
      particleDiameterUm,
      chargingFieldVPerM,
      collectingFieldVPerM,
      particleDielectricConst,
      gasViscosityPaS,
      gasMeanFreePathM,
    );

  // Typical industrial effective migration velocity is ~0.3-0.5 of ideal Pauthenier drift
  // due to rapping re-entrainment and gas sneakage when not explicitly given.
  const wEff = input.migrationVelocityMPerS ?? 0.35 * wTh;
  if (wEff <= 0) {
    throw new Error('Effective migration velocity must be > 0');
  }

  const etaDeutsch = computeDeutschEfficiency(wEff, sca);
  const penDeutsch = 1 - etaDeutsch;

  const etaMatts = computeMattsOhnfeldtEfficiency(wEff, sca, k);
  const penMatts = 1 - etaMatts;

  const outletDeutsch = inletConcentrationMgPerM3 * penDeutsch;
  const outletMatts = inletConcentrationMgPerM3 * penMatts;

  // Required area for target efficiency
  const lnFactor = -Math.log(1 - targetEfficiency);
  const reqScaDeutsch = lnFactor / wEff;
  const reqAreaDeutsch = reqScaDeutsch * Q;
  const reqAreaMatts = (Math.pow(lnFactor, 1 / k) / wEff) * Q;

  const coronaPowerKw = (coronaPowerDensityWPerM2 * totalAreaM2) / 1000;
  const flowM3PerMin = Q * 60;
  const specificPowerWPerM3PerMin = (coronaPowerKw * 1000) / flowM3PerMin;

  return {
    gasFlowRateM3PerS: Q,
    totalCollectionAreaM2: totalAreaM2,
    specificCollectionAreaSPerM: sca,
    gasVelocityMPerS,
    residenceTimeS,
    cunninghamSlipFactor,
    theoreticalMigrationVelocityMPerS: wTh,
    effectiveMigrationVelocityMPerS: wEff,
    deutschEfficiency: etaDeutsch,
    deutschPenetration: penDeutsch,
    mattsOhnfeldtEfficiency: etaMatts,
    mattsOhnfeldtPenetration: penMatts,
    inletConcentrationMgPerM3,
    outletConcentrationDeutschMgPerM3: outletDeutsch,
    outletConcentrationMattsMgPerM3: outletMatts,
    requiredAreaDeutschM2: reqAreaDeutsch,
    requiredAreaMattsM2: reqAreaMatts,
    requiredScaDeutschSPerM: reqScaDeutsch,
    coronaPowerKw,
    specificPowerWPerM3PerMin: specificPowerWPerM3PerMin,
    meetsTargetEfficiency: etaDeutsch >= targetEfficiency,
  };
}
