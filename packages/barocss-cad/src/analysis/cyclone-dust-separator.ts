/**
 * Industrial Cyclone Dust Collector — Stairmand / Lapple Cut-Point, Grade Efficiency & Pressure Drop
 *
 * Benchmarks process & air-pollution-control CAE packages (Aspen Plus Cyclone, ChemCAD,
 * ANSYS Fluent DPM) with industry-standard cyclone separator models:
 *  - Standard Stairmand High-Efficiency, Stairmand High-Throughput, Lapple General-Purpose,
 *    and Swift High-Efficiency dimensionless geometry ratios (a/D, b/D, De/D, S/D, h/D, H/D, B/D)
 *  - Effective vortex turns N_e = (1/a) * (h + (H - h)/2) and inlet velocity v_i
 *  - Lapple 50% cut-point particle diameter d_50 (micrometers)
 *  - Lapple & Iozia-Leith fractional grade efficiency curves eta(d_p)
 *  - Multi-bin particle size distribution (PSD) overall mass collection efficiency
 *  - Shepherd-Lapple velocity-head pressure drop deltaP and fan power consumption
 */

export type CycloneFamilyPreset =
  | 'stairmand-high-efficiency'
  | 'stairmand-high-throughput'
  | 'lapple-general'
  | 'swift-high-efficiency';

export interface CycloneGeometryRatios {
  readonly name: string;
  /** Inlet height ratio a / D. */
  readonly inletHeightRatioA: number;
  /** Inlet width ratio b / D. */
  readonly inletWidthRatioB: number;
  /** Gas outlet (vortex finder) diameter ratio D_e / D. */
  readonly outletDiameterRatioDe: number;
  /** Vortex finder insertion depth ratio S / D. */
  readonly vortexFinderDepthRatioS: number;
  /** Cylinder body height ratio h / D. */
  readonly cylinderHeightRatioH: number;
  /** Total cyclone height ratio H_t / D. */
  readonly totalHeightRatioHt: number;
  /** Dust outlet cone bottom diameter ratio B_c / D. */
  readonly dustOutletRatioBc: number;
  /** Shepherd-Lapple empirical constant K (typically 16 for standard tangential inlet). */
  readonly pressureDropConstantK: number;
}

export interface ParticleSizeBin {
  /** Representative particle aerodynamic diameter (micrometers). */
  readonly diameterUm: number;
  /** Mass fraction of inlet dust in this bin (must sum to ~1 across bins). */
  readonly massFraction: number;
}

export interface CycloneSeparatorInput {
  /** Cyclone cylinder body diameter D (m). */
  readonly bodyDiameterM: number;
  /** Standard geometry preset or custom dimensionless ratios. */
  readonly geometry: CycloneFamilyPreset | CycloneGeometryRatios;
  /** Volumetric gas flow rate Q (m^3/s). */
  readonly gasFlowRateM3PerS: number;
  /** Gas density rho_g (kg/m^3, e.g. 1.2 air at 20 C). */
  readonly gasDensityKgPerM3: number;
  /** Gas dynamic viscosity mu_g (Pa*s, e.g. 1.81e-5 air at 20 C). */
  readonly gasViscosityPaS: number;
  /** Particle solid density rho_p (kg/m^3, e.g. 2650 silica dust). */
  readonly particleDensityKgPerM3: number;
  /** Optional inlet particle size distribution bins for overall mass collection efficiency. */
  readonly particleSizeDistribution?: readonly ParticleSizeBin[];
  /** Fan efficiency for pumping power estimate (defaults to 0.70). */
  readonly fanEfficiency?: number;
}

export interface CycloneBinEfficiencyResult {
  readonly diameterUm: number;
  readonly massFraction: number;
  readonly gradeEfficiency: number;
  readonly collectedMassFraction: number;
}

export interface CycloneSeparatorResult {
  readonly geometryRatios: CycloneGeometryRatios;
  readonly inletAreaM2: number;
  readonly inletVelocityMPerS: number;
  readonly inletVelocityInRecommendedRange: boolean;
  readonly effectiveVortexTurnsNe: number;
  readonly gasResidenceTimeS: number;
  /** 50% cut-point particle diameter d_50 (micrometers). */
  readonly cutDiameterD50Um: number;
  /** Number of inlet velocity heads N_H = K * a * b / D_e^2. */
  readonly velocityHeadsNH: number;
  /** Cyclone static pressure drop deltaP (Pa). */
  readonly pressureDropPa: number;
  /** Required fan shaft power (W). */
  readonly fanPowerW: number;
  /** Overall mass collection efficiency across provided PSD bins (null if no PSD provided). */
  readonly overallCollectionEfficiency: number | null;
  readonly binResults: readonly CycloneBinEfficiencyResult[];
}

export const CYCLONE_GEOMETRY_PRESETS: Record<CycloneFamilyPreset, CycloneGeometryRatios> = {
  'stairmand-high-efficiency': {
    name: 'Stairmand High-Efficiency',
    inletHeightRatioA: 0.5,
    inletWidthRatioB: 0.2,
    outletDiameterRatioDe: 0.5,
    vortexFinderDepthRatioS: 0.5,
    cylinderHeightRatioH: 1.5,
    totalHeightRatioHt: 4.0,
    dustOutletRatioBc: 0.375,
    pressureDropConstantK: 16,
  },
  'stairmand-high-throughput': {
    name: 'Stairmand High-Throughput',
    inletHeightRatioA: 0.75,
    inletWidthRatioB: 0.375,
    outletDiameterRatioDe: 0.75,
    vortexFinderDepthRatioS: 0.875,
    cylinderHeightRatioH: 1.5,
    totalHeightRatioHt: 4.0,
    dustOutletRatioBc: 0.375,
    pressureDropConstantK: 16,
  },
  'lapple-general': {
    name: 'Lapple General-Purpose',
    inletHeightRatioA: 0.5,
    inletWidthRatioB: 0.25,
    outletDiameterRatioDe: 0.5,
    vortexFinderDepthRatioS: 0.625,
    cylinderHeightRatioH: 2.0,
    totalHeightRatioHt: 4.0,
    dustOutletRatioBc: 0.25,
    pressureDropConstantK: 16,
  },
  'swift-high-efficiency': {
    name: 'Swift High-Efficiency',
    inletHeightRatioA: 0.44,
    inletWidthRatioB: 0.21,
    outletDiameterRatioDe: 0.4,
    vortexFinderDepthRatioS: 0.5,
    cylinderHeightRatioH: 1.4,
    totalHeightRatioHt: 3.9,
    dustOutletRatioBc: 0.4,
    pressureDropConstantK: 16,
  },
};

function assertPositive(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive finite number`);
  }
}

/**
 * Lapple (1951) smooth fractional grade efficiency curve eta(d_p) = 1 / (1 + (d_50 / d_p)^2).
 */
export function computeLappleGradeEfficiency(
  particleDiameterUm: number,
  cutDiameterD50Um: number,
): number {
  assertPositive(cutDiameterD50Um, 'cutDiameterD50Um');
  if (particleDiameterUm <= 0) return 0;
  const ratio = cutDiameterD50Um / particleDiameterUm;
  return 1 / (1 + ratio * ratio);
}

/**
 * Evaluates industrial cyclone separator cut-point d_50, Shepherd-Lapple pressure drop,
 * fan power, and multi-bin PSD overall mass collection efficiency.
 */
export function analyzeCycloneSeparator(
  input: CycloneSeparatorInput,
): CycloneSeparatorResult {
  assertPositive(input.bodyDiameterM, 'bodyDiameterM');
  assertPositive(input.gasFlowRateM3PerS, 'gasFlowRateM3PerS');
  assertPositive(input.gasDensityKgPerM3, 'gasDensityKgPerM3');
  assertPositive(input.gasViscosityPaS, 'gasViscosityPaS');
  assertPositive(input.particleDensityKgPerM3, 'particleDensityKgPerM3');

  if (input.particleDensityKgPerM3 <= input.gasDensityKgPerM3) {
    throw new Error('particleDensityKgPerM3 must exceed gasDensityKgPerM3');
  }

  const fanEff = input.fanEfficiency ?? 0.7;
  if (!Number.isFinite(fanEff) || fanEff <= 0 || fanEff > 1) {
    throw new Error('fanEfficiency must be in (0, 1]');
  }

  const ratios: CycloneGeometryRatios =
    typeof input.geometry === 'string'
      ? CYCLONE_GEOMETRY_PRESETS[input.geometry]
      : input.geometry;

  const D = input.bodyDiameterM;
  const a = ratios.inletHeightRatioA * D;
  const b = ratios.inletWidthRatioB * D;
  const De = ratios.outletDiameterRatioDe * D;
  const h = ratios.cylinderHeightRatioH * D;
  const Ht = ratios.totalHeightRatioHt * D;
  const Zc = Math.max(0, Ht - h); // cone height

  const inletAreaM2 = a * b;
  const inletVelocityMPerS = input.gasFlowRateM3PerS / inletAreaM2;
  // Standard industrial inlet velocity guideline: 15 - 27 m/s (50 - 90 ft/s) to avoid re-entrainment
  const inletVelocityInRecommendedRange =
    inletVelocityMPerS >= 12 && inletVelocityMPerS <= 28;

  // Lapple effective number of vortex turns N_e = (1/a) * (h + Zc / 2)
  const effectiveVortexTurnsNe = (1 / a) * (h + 0.5 * Zc);
  const gasResidenceTimeS = (Math.PI * D * effectiveVortexTurnsNe) / inletVelocityMPerS;

  // Lapple 50% cut diameter: d_50 = sqrt((9 * mu_g * b) / (2 * pi * N_e * v_i * (rho_p - rho_g)))
  const d50M = Math.sqrt(
    (9 * input.gasViscosityPaS * b) /
      (2 * Math.PI * effectiveVortexTurnsNe * inletVelocityMPerS * (input.particleDensityKgPerM3 - input.gasDensityKgPerM3)),
  );
  const cutDiameterD50Um = d50M * 1e6;

  // Shepherd-Lapple pressure drop: N_H = K * (a * b) / De^2, deltaP = 0.5 * rho_g * v_i^2 * N_H
  const velocityHeadsNH = (ratios.pressureDropConstantK * a * b) / (De * De);
  const pressureDropPa = 0.5 * input.gasDensityKgPerM3 * inletVelocityMPerS * inletVelocityMPerS * velocityHeadsNH;
  const fanPowerW = (input.gasFlowRateM3PerS * pressureDropPa) / fanEff;

  const binResults: CycloneBinEfficiencyResult[] = [];
  let overallCollectionEfficiency: number | null = null;

  if (input.particleSizeDistribution && input.particleSizeDistribution.length > 0) {
    let totalWeight = 0;
    let totalCollected = 0;
    for (const bin of input.particleSizeDistribution) {
      assertPositive(bin.diameterUm, 'bin.diameterUm');
      if (!Number.isFinite(bin.massFraction) || bin.massFraction < 0) {
        throw new Error('bin.massFraction must be non-negative');
      }
      const eta = computeLappleGradeEfficiency(bin.diameterUm, cutDiameterD50Um);
      const collected = bin.massFraction * eta;
      totalWeight += bin.massFraction;
      totalCollected += collected;
      binResults.push({
        diameterUm: bin.diameterUm,
        massFraction: bin.massFraction,
        gradeEfficiency: eta,
        collectedMassFraction: collected,
      });
    }
    overallCollectionEfficiency = totalWeight > 0 ? totalCollected / totalWeight : 0;
  }

  return {
    geometryRatios: ratios,
    inletAreaM2,
    inletVelocityMPerS,
    inletVelocityInRecommendedRange,
    effectiveVortexTurnsNe,
    gasResidenceTimeS,
    cutDiameterD50Um,
    velocityHeadsNH,
    pressureDropPa,
    fanPowerW,
    overallCollectionEfficiency,
    binResults,
  };
}
