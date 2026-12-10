/**
 * Open-Channel Fluvial Shields Incipient Motion & Bed-Load Sediment Transport Analyzer.
 *
 * Benchmarks HEC-RAS Sediment Transport / Mike 21 / Soulsby (1997) / Meyer-Peter & Mueller (1948):
 *  - Bed shear stress tau_0, shear velocity u_* & dimensionless grain diameter D_*
 *  - Soulsby-Whitehouse (1997) analytical Shields curve critical shear stress tau_*c
 *  - Soulsby (1997) grain settling velocity w_s & Rouse suspension number Z
 *  - Meyer-Peter & Mueller bed-load transport rate q_b (m^2/s, tonnes/day) & stable riprap size
 */

export type SedimentTransportRegime =
  | 'immobile'
  | 'bed-load'
  | 'mixed-load'
  | 'suspended-load';

export interface SedimentTransportInput {
  /** Open-channel hydraulic radius or uniform flow depth h (m). */
  flowDepthM: number;
  /** Channel bed / energy grade slope S0 (m/m, e.g., 0.001). */
  bedSlope: number;
  /** Median bed sediment grain diameter d50 (mm). */
  medianGrainDiameterMm: number;
  /** Channel active bed width B (m, default 10). */
  channelWidthM?: number;
  /** Sediment specific gravity s = rho_s / rho_w (default 2.65 quartz). */
  sedimentSpecificGravity?: number;
  /** Water density rho_w (kg/m^3, default 1000). */
  waterDensityKgM3?: number;
  /** Water kinematic viscosity nu (m^2/s, default 1.004e-6 at 20 C). */
  waterKinematicViscosityM2PerS?: number;
}

export interface SedimentTransportResult {
  /** Bed shear stress tau_0 = rho_w * g * h * S0 (Pa). */
  bedShearStressPa: number;
  /** Bed shear velocity u_* = sqrt(tau_0 / rho_w) (m/s). */
  shearVelocityMPerS: number;
  /** Dimensionless Bonneville/Soulsby grain diameter D_*. */
  dimensionlessGrainDiameter: number;
  /** Applied Shields mobility parameter tau_*. */
  shieldsParameter: number;
  /** Critical Shields parameter for incipient motion tau_*c (Soulsby-Whitehouse 1997). */
  criticalShieldsParameter: number;
  /** Critical bed shear stress for incipient motion tau_c (Pa). */
  criticalShearStressPa: number;
  /** Transport excess ratio tau_* / tau_*c (> 1 indicates sediment motion). */
  mobilityRatio: number;
  /** Grain terminal settling velocity w_s (m/s, Soulsby 1997). */
  settlingVelocityMPerS: number;
  /** Rouse suspension number Z = w_s / (kappa * u_*). */
  rouseNumber: number;
  /** Dominant fluvial sediment transport regime. */
  transportRegime: SedimentTransportRegime;
  /** Meyer-Peter & Mueller dimensionless bed-load transport intensity Phi_b. */
  mpmDimensionlessBedLoad: number;
  /** Volumetric unit bed-load transport rate q_b (m^2/s per meter width). */
  unitBedLoadVolumetricM2PerS: number;
  /** Total dry bed-load mass flux across channel width (kg/s). */
  totalBedLoadMassKgPerS: number;
  /** Total dry bed-load transport rate (metric tonnes/day). */
  totalBedLoadTonnesPerDay: number;
  /** Minimum stable coarse riprap stone diameter for incipient stability (mm). */
  stableRiprapDiameterMm: number;
}

const GRAVITY_M_PER_S2 = 9.80665;
const VON_KARMAN_KAPPA = 0.41;

/**
 * Computes the Soulsby & Whitehouse (1997) analytical Shields critical
 * dimensionless shear stress tau_*c from dimensionless grain diameter D_*.
 */
export function computeCriticalShieldsParameter(dimensionlessGrainDiameter: number): number {
  if (dimensionlessGrainDiameter <= 0) {
    throw new Error('dimensionlessGrainDiameter D* must be positive.');
  }
  return (
    0.3 / (1 + 1.2 * dimensionlessGrainDiameter) +
    0.055 * (1 - Math.exp(-0.02 * dimensionlessGrainDiameter))
  );
}

/**
 * Analyzes open-channel fluvial sediment incipient motion, Rouse suspension
 * classification, Meyer-Peter & Mueller bed-load transport, and riprap stability.
 */
export function analyzeSedimentTransportShields(
  input: SedimentTransportInput,
): SedimentTransportResult {
  const channelWidthM = input.channelWidthM ?? 10;
  const s = input.sedimentSpecificGravity ?? 2.65;
  const rhoW = input.waterDensityKgM3 ?? 1000;
  const nu = input.waterKinematicViscosityM2PerS ?? 1.004e-6;

  if (
    input.flowDepthM <= 0 ||
    input.bedSlope <= 0 ||
    input.medianGrainDiameterMm <= 0 ||
    channelWidthM <= 0 ||
    s <= 1.01 ||
    rhoW <= 0 ||
    nu <= 0
  ) {
    throw new Error('Flow depth, slope, grain diameter, width, and fluid/sediment properties must be valid positive values.');
  }

  const d50M = input.medianGrainDiameterMm * 1e-3;
  const rhoS = s * rhoW;
  const bedShearStressPa = rhoW * GRAVITY_M_PER_S2 * input.flowDepthM * input.bedSlope;
  const shearVelocityMPerS = Math.sqrt(bedShearStressPa / rhoW);

  const dimensionlessGrainDiameter =
    d50M * Math.cbrt(((s - 1) * GRAVITY_M_PER_S2) / (nu * nu));
  const criticalShieldsParameter = computeCriticalShieldsParameter(
    dimensionlessGrainDiameter,
  );

  const submergedUnitWeight = (rhoS - rhoW) * GRAVITY_M_PER_S2;
  const shieldsParameter = bedShearStressPa / (submergedUnitWeight * d50M);
  const criticalShearStressPa =
    criticalShieldsParameter * submergedUnitWeight * d50M;
  const mobilityRatio = shieldsParameter / criticalShieldsParameter;

  // Soulsby (1997) settling velocity equation
  const settlingVelocityMPerS =
    (nu / d50M) *
    (Math.sqrt(10.36 * 10.36 + 1.049 * Math.pow(dimensionlessGrainDiameter, 3)) -
      10.36);

  const rouseNumber =
    settlingVelocityMPerS / (VON_KARMAN_KAPPA * Math.max(shearVelocityMPerS, 1e-12));

  let transportRegime: SedimentTransportRegime;
  if (mobilityRatio <= 1.0) {
    transportRegime = 'immobile';
  } else if (rouseNumber > 2.5) {
    transportRegime = 'bed-load';
  } else if (rouseNumber > 1.2) {
    transportRegime = 'mixed-load';
  } else {
    transportRegime = 'suspended-load';
  }

  // Meyer-Peter & Mueller (1948) bed-load transport rate
  const excessShields = Math.max(0, shieldsParameter - criticalShieldsParameter);
  const mpmDimensionlessBedLoad = 8 * Math.pow(excessShields, 1.5);
  const unitBedLoadVolumetricM2PerS =
    mpmDimensionlessBedLoad * Math.sqrt((s - 1) * GRAVITY_M_PER_S2 * d50M ** 3);
  const totalBedLoadMassKgPerS =
    unitBedLoadVolumetricM2PerS * channelWidthM * rhoS;
  const totalBedLoadTonnesPerDay = (totalBedLoadMassKgPerS * 86400) / 1000;

  // Coarse gravel/riprap rough-turbulent threshold tau_*c = 0.055
  const stableRiprapDiameterMm =
    (bedShearStressPa / (0.055 * submergedUnitWeight)) * 1000;

  return {
    bedShearStressPa,
    shearVelocityMPerS,
    dimensionlessGrainDiameter,
    shieldsParameter,
    criticalShieldsParameter,
    criticalShearStressPa,
    mobilityRatio,
    settlingVelocityMPerS,
    rouseNumber,
    transportRegime,
    mpmDimensionlessBedLoad,
    unitBedLoadVolumetricM2PerS,
    totalBedLoadMassKgPerS,
    totalBedLoadTonnesPerDay,
    stableRiprapDiameterMm,
  };
}
