/**
 * Architectural Indoor Illumination Solver — IESNA Zonal Cavity Lumen Method
 *
 * Benchmarks DIALux, AGi32 & IES Lighting Handbook interior lighting design:
 * - Room, Ceiling, and Floor Cavity Ratios (RCR, CCR, FCR) & effective cavity reflectances
 * - Coefficient of Utilization (CU) and Light Loss Factor (LLF = LLD * LDD)
 * - Exact Lumen Method luminaire count, rectangular grid layout & S/MH uniformity check
 * - Maintained vs initial illuminance (lux) & ASHRAE 90.1 Lighting Power Density (W/m^2)
 */

export interface LightingLumenMethodInput {
  /** Room length L (m) */
  roomLengthM: number;
  /** Room width W (m) */
  roomWidthM: number;
  /** Total floor-to-ceiling height H (m) */
  ceilingHeightM: number;
  /** Work plane elevation above floor h_fc (m, default 0.75) */
  workPlaneHeightM?: number;
  /** Luminaire suspension distance below ceiling h_cc (m, default 0 for recessed) */
  luminaireSuspensionM?: number;
  /** Ceiling surface reflectance rho_c (0..1, default 0.80) */
  ceilingReflectance?: number;
  /** Wall surface reflectance rho_w (0..1, default 0.50) */
  wallReflectance?: number;
  /** Floor surface reflectance rho_f (0..1, default 0.20) */
  floorReflectance?: number;
  /** Target maintained average illuminance E_target (lux, e.g. 500 for office) */
  targetIlluminanceLux: number;
  /** Initial luminous flux output per luminaire (lumens) */
  luminaireLumens: number;
  /** Input electrical power per luminaire (W) */
  luminaireWatts: number;
  /** Optional explicit photometric Coefficient of Utilization CU (auto-estimated if omitted) */
  coefficientOfUtilization?: number;
  /** Luminaire optical efficiency eta_fix for analytical CU estimation (default 0.85) */
  fixtureOpticalEfficiency?: number;
  /** Lamp Lumen Depreciation factor LLD (default 0.88) */
  lampLumenDepreciation?: number;
  /** Luminaire Dirt Depreciation factor LDD (default 0.90) */
  luminaireDirtDepreciation?: number;
  /** Maximum permissible spacing-to-mounting-height ratio S/MH (default 1.3) */
  maxSpacingToMountingRatio?: number;
  /** ASHRAE 90.1 target Lighting Power Density budget (W/m^2, default 8.5) */
  ashraeMaxLpdWPerM2?: number;
}

export interface LightingLumenMethodResult {
  /** Floor area A = L * W (m^2) */
  roomAreaM2: number;
  /** Luminaire mounting height above work plane h_rc (m) */
  mountingHeightAboveWorkPlaneM: number;
  /** Room, Ceiling, and Floor Cavity Ratios */
  roomCavityRatioRcr: number;
  ceilingCavityRatioCcr: number;
  floorCavityRatioFcr: number;
  /** Effective ceiling and floor cavity reflectances */
  effectiveCeilingReflectance: number;
  effectiveFloorReflectance: number;
  /** Coefficient of Utilization CU used */
  coefficientOfUtilization: number;
  /** Combined Light Loss Factor LLF = LLD * LDD */
  lightLossFactor: number;
  /** Continuous exact luminaire count required */
  exactLuminaireCount: number;
  /** Selected rectangular grid dimensions (rows x cols) */
  gridColumnsAlongLength: number;
  gridRowsAlongWidth: number;
  /** Installed luminaire count in rectangular grid */
  installedLuminaireCount: number;
  /** Center-to-center luminaire spacings (m) */
  spacingAlongLengthM: number;
  spacingAlongWidthM: number;
  /** Governing spacing-to-mounting-height ratio max(Sx, Sy) / h_rc */
  spacingToMountingRatio: number;
  /** True when S/MH <= maxSpacingToMountingRatio */
  meetsUniformitySpacing: boolean;
  /** Achieved maintained average illuminance E_maint (lux) */
  maintainedIlluminanceLux: number;
  /** Initial average illuminance before depreciation E_init (lux) */
  initialIlluminanceLux: number;
  /** Total connected lighting load (W) */
  totalLightingPowerW: number;
  /** Lighting Power Density LPD (W/m^2) */
  lightingPowerDensityWPerM2: number;
  /** Luminaire luminous efficacy (lm/W) */
  luminaireEfficacyLmPerW: number;
  /** True when LPD <= ASHRAE 90.1 budget */
  meetsAshraeLpdBudget: boolean;
}

/**
 * Computes effective cavity reflectance for a rectangular cavity given base reflectance,
 * wall reflectance, and IESNA Cavity Ratio (CR).
 */
export function computeEffectiveCavityReflectance(
  baseReflectance: number,
  wallReflectance: number,
  cavityRatio: number
): number {
  if (baseReflectance < 0 || baseReflectance > 1 || wallReflectance < 0 || wallReflectance > 1) {
    throw new Error('Surface reflectances must lie in [0, 1]');
  }
  if (cavityRatio < 0) {
    throw new Error('Cavity ratio must be >= 0');
  }
  if (cavityRatio === 0) return baseReflectance;
  const wallToBaseAreaRatio = 0.4 * cavityRatio;
  const avgRho = (baseReflectance + wallToBaseAreaRatio * wallReflectance) / (1 + wallToBaseAreaRatio);
  return avgRho / (1 + wallToBaseAreaRatio * (1 - avgRho));
}

/**
 * Designs an indoor lighting layout using the IESNA Zonal Cavity Lumen Method.
 */
export function analyzeLightingLumenMethod(
  input: LightingLumenMethodInput
): LightingLumenMethodResult {
  const {
    roomLengthM: L,
    roomWidthM: W,
    ceilingHeightM: H,
    workPlaneHeightM: hFc = 0.75,
    luminaireSuspensionM: hCc = 0,
    ceilingReflectance: rhoC = 0.8,
    wallReflectance: rhoW = 0.5,
    floorReflectance: rhoF = 0.2,
    targetIlluminanceLux: eTarget,
    luminaireLumens,
    luminaireWatts,
    fixtureOpticalEfficiency: etaFix = 0.85,
    lampLumenDepreciation: lld = 0.88,
    luminaireDirtDepreciation: ldd = 0.9,
    maxSpacingToMountingRatio = 1.3,
    ashraeMaxLpdWPerM2 = 8.5,
  } = input;

  if (L <= 0 || W <= 0 || H <= 0 || eTarget <= 0 || luminaireLumens <= 0 || luminaireWatts <= 0) {
    throw new Error('Room dimensions, target illuminance, lumens, and watts must be strictly positive');
  }
  if (hFc < 0 || hCc < 0 || hFc + hCc >= H) {
    throw new Error('Work plane height + suspension must be strictly less than ceiling height');
  }
  if (lld <= 0 || lld > 1 || ldd <= 0 || ldd > 1 || etaFix <= 0 || etaFix > 1) {
    throw new Error('Depreciation factors and optical efficiency must lie in (0, 1]');
  }

  const roomAreaM2 = L * W;
  const mountingHeightAboveWorkPlaneM = H - hFc - hCc;
  const cavityFactor = (5 * (L + W)) / roomAreaM2;

  const roomCavityRatioRcr = cavityFactor * mountingHeightAboveWorkPlaneM;
  const ceilingCavityRatioCcr = cavityFactor * hCc;
  const floorCavityRatioFcr = cavityFactor * hFc;

  const effectiveCeilingReflectance = computeEffectiveCavityReflectance(
    rhoC,
    rhoW,
    ceilingCavityRatioCcr
  );
  const effectiveFloorReflectance = computeEffectiveCavityReflectance(
    rhoF,
    rhoW,
    floorCavityRatioFcr
  );

  let coefficientOfUtilization: number;
  if (input.coefficientOfUtilization !== undefined) {
    if (input.coefficientOfUtilization <= 0 || input.coefficientOfUtilization > 1.2) {
      throw new Error('Explicit Coefficient of Utilization must be in (0, 1.2]');
    }
    coefficientOfUtilization = input.coefficientOfUtilization;
  } else {
    const directFrac = Math.exp(-0.135 * roomCavityRatioRcr);
    const interrefFactor =
      (rhoW * (0.35 + 0.35 * effectiveCeilingReflectance)) /
      (1 - 0.45 * rhoW - 0.2 * effectiveCeilingReflectance * effectiveFloorReflectance);
    coefficientOfUtilization = Math.min(
      0.95,
      etaFix * (directFrac + (1 - directFrac) * interrefFactor)
    );
  }

  const lightLossFactor = lld * ldd;
  const exactLuminaireCount =
    (eTarget * roomAreaM2) / (luminaireLumens * coefficientOfUtilization * lightLossFactor);
  const minCount = Math.ceil(exactLuminaireCount);

  // Pick cleanest rectangular grid (nx * ny >= minCount) matching room aspect ratio L / W
  const aspect = L / W;
  const nxBase = Math.max(1, Math.round(Math.sqrt(minCount * aspect)));
  let bestNx = nxBase;
  let bestNy = Math.ceil(minCount / nxBase);
  let bestScore = Infinity;

  for (let nx = Math.max(1, nxBase - 2); nx <= nxBase + 3; nx++) {
    const ny = Math.max(1, Math.ceil(minCount / nx));
    const count = nx * ny;
    const sx = L / nx;
    const sy = W / ny;
    const ratioPenalty = Math.abs(Math.log(sx / sy));
    const oversizePenalty = (count - minCount) / minCount;
    const score = oversizePenalty + 0.35 * ratioPenalty;
    if (score < bestScore) {
      bestScore = score;
      bestNx = nx;
      bestNy = ny;
    }
  }

  const installedLuminaireCount = bestNx * bestNy;
  const spacingAlongLengthM = L / bestNx;
  const spacingAlongWidthM = W / bestNy;
  const spacingToMountingRatio =
    Math.max(spacingAlongLengthM, spacingAlongWidthM) / mountingHeightAboveWorkPlaneM;
  const meetsUniformitySpacing = spacingToMountingRatio <= maxSpacingToMountingRatio;

  const maintainedIlluminanceLux =
    (installedLuminaireCount * luminaireLumens * coefficientOfUtilization * lightLossFactor) /
    roomAreaM2;
  const initialIlluminanceLux = maintainedIlluminanceLux / lightLossFactor;
  const totalLightingPowerW = installedLuminaireCount * luminaireWatts;
  const lightingPowerDensityWPerM2 = totalLightingPowerW / roomAreaM2;
  const luminaireEfficacyLmPerW = luminaireLumens / luminaireWatts;
  const meetsAshraeLpdBudget = lightingPowerDensityWPerM2 <= ashraeMaxLpdWPerM2;

  return {
    roomAreaM2,
    mountingHeightAboveWorkPlaneM,
    roomCavityRatioRcr,
    ceilingCavityRatioCcr,
    floorCavityRatioFcr,
    effectiveCeilingReflectance,
    effectiveFloorReflectance,
    coefficientOfUtilization,
    lightLossFactor,
    exactLuminaireCount,
    gridColumnsAlongLength: bestNx,
    gridRowsAlongWidth: bestNy,
    installedLuminaireCount,
    spacingAlongLengthM,
    spacingAlongWidthM,
    spacingToMountingRatio,
    meetsUniformitySpacing,
    maintainedIlluminanceLux,
    initialIlluminanceLux,
    totalLightingPowerW,
    lightingPowerDensityWPerM2,
    luminaireEfficacyLmPerW,
    meetsAshraeLpdBudget,
  };
}
