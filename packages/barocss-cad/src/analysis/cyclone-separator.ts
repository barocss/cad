// #2417 Wave 27 Item 3: Industrial Cyclone Dust Separator (Stairmand / Lapple / Swift) Cut-Size d50 & Pressure Drop

export type CycloneGeometryFamily = 'stairmand-he' | 'lapple-gp' | 'swift-ht';

interface CycloneRatios {
  readonly aOverD: number; // Inlet height / D
  readonly bOverD: number; // Inlet width / D
  readonly deOverD: number; // Gas outlet vortex finder diameter / D
  readonly sOverD: number; // Vortex finder immersion length / D
  readonly hOverD: number; // Cylinder body height / D
  readonly HOverD: number; // Total cyclone height / D
  readonly BOverD: number; // Dust outlet diameter / D
}

const CYCLONE_FAMILIES: Record<CycloneGeometryFamily, CycloneRatios> = {
  'stairmand-he': {
    aOverD: 0.5,
    bOverD: 0.2,
    deOverD: 0.5,
    sOverD: 0.5,
    hOverD: 1.5,
    HOverD: 4.0,
    BOverD: 0.375,
  },
  'lapple-gp': {
    aOverD: 0.5,
    bOverD: 0.25,
    deOverD: 0.5,
    sOverD: 0.625,
    hOverD: 2.0,
    HOverD: 4.0,
    BOverD: 0.25,
  },
  'swift-ht': {
    aOverD: 0.8,
    bOverD: 0.35,
    deOverD: 0.75,
    sOverD: 0.85,
    hOverD: 1.7,
    HOverD: 3.7,
    BOverD: 0.4,
  },
};

export interface ParticleSizeBin {
  /** Representative particle aerodynamic diameter in micrometers. */
  readonly diameterUm: number;
  /** Mass fraction in [0, 1] for this size bin. */
  readonly massFraction: number;
}

export interface CycloneSeparatorInput {
  /** Standard cyclone proportion family (default 'stairmand-he'). */
  readonly family?: CycloneGeometryFamily;
  /** Cyclone cylindrical body diameter D in meters. */
  readonly bodyDiameterM: number;
  /** Volumetric gas flow rate Q in m^3/s. */
  readonly gasFlowRateM3s: number;
  /** Particle true solid density rho_p in kg/m^3 (e.g. 2500 kg/m^3 dust). */
  readonly particleDensityKgM3: number;
  /** Gas density rho_g in kg/m^3 (default 1.204 kg/m^3 air at 20 C). */
  readonly gasDensityKgM3?: number;
  /** Gas dynamic viscosity mu_g in Pa*s (default 1.81e-5 Pa*s air at 20 C). */
  readonly gasViscosityPaS?: number;
  /** Shepherd-Lapple pressure drop constant K (16 standard tangential inlet, 7.5 with neutral vane). */
  readonly pressureDropConstantK?: number;
  /** Optional inlet dust particle size distribution for weighted overall collection efficiency. */
  readonly particleBins?: readonly ParticleSizeBin[];
}

export interface ParticleBinEfficiencyResult {
  readonly diameterUm: number;
  readonly massFraction: number;
  readonly gradeEfficiency: number;
}

export interface CycloneSeparatorResult {
  readonly family: CycloneGeometryFamily;
  readonly inletHeightM: number;
  readonly inletWidthM: number;
  readonly vortexFinderDiameterM: number;
  readonly totalHeightM: number;
  readonly inletVelocityMs: number;
  readonly inletVelocityInDesignWindow: boolean;
  readonly effectiveVortexTurnsNe: number;
  readonly cutDiameterD50Um: number;
  readonly velocityHeadCountHv: number;
  readonly pressureDropPa: number;
  readonly fanPowerW: number;
  readonly binEfficiencies: readonly ParticleBinEfficiencyResult[];
  readonly overallCollectionEfficiency: number | null;
}

/**
 * Evaluates a reverse-flow tangential-inlet cyclone dust separator (Stairmand HE, Lapple GP,
 * or Swift HT): effective vortex turns, Lapple 50% cut diameter d50, fractional grade-efficiency
 * curve, overall weighted dust collection efficiency, and Shepherd-Lapple pressure drop.
 */
export function analyzeCycloneSeparator(
  input: CycloneSeparatorInput,
): CycloneSeparatorResult {
  const D = input.bodyDiameterM;
  if (D <= 0 || input.gasFlowRateM3s <= 0 || input.particleDensityKgM3 <= 0) {
    throw new Error('bodyDiameterM, gasFlowRateM3s, and particleDensityKgM3 must be positive.');
  }
  const family: CycloneGeometryFamily = input.family ?? 'stairmand-he';
  const r = CYCLONE_FAMILIES[family];
  const rhoG = input.gasDensityKgM3 ?? 1.204;
  const muG = input.gasViscosityPaS ?? 1.81e-5;
  const K = input.pressureDropConstantK ?? 16;
  if (rhoG <= 0 || muG <= 0 || K <= 0 || input.particleDensityKgM3 <= rhoG) {
    throw new Error('Invalid gas/particle densities, viscosity, or pressureDropConstantK.');
  }

  const a = r.aOverD * D;
  const b = r.bOverD * D;
  const de = r.deOverD * D;
  const h = r.hOverD * D;
  const H = r.HOverD * D;

  const inletVelocityMs = input.gasFlowRateM3s / (a * b);
  // Practical industrial cyclone design window: 10..28 m/s (avoid settling below or re-entrainment above)
  const inletVelocityInDesignWindow = inletVelocityMs >= 10 && inletVelocityMs <= 28;

  // Lapple effective number of vortex turns N_e = (1/a) * (h + (H - h)/2)
  const effectiveVortexTurnsNe = (h + 0.5 * (H - h)) / a;

  // Lapple 50% cut diameter: d_50 = sqrt(9 * mu * b / (2 * pi * N_e * v_i * (rho_p - rho_g)))
  const d50M = Math.sqrt(
    (9 * muG * b) /
      (2 * Math.PI * effectiveVortexTurnsNe * inletVelocityMs * (input.particleDensityKgM3 - rhoG)),
  );
  const cutDiameterD50Um = d50M * 1e6;

  // Shepherd-Lapple pressure drop: H_v = K * a * b / D_e^2, dP = 0.5 * rho_g * v_i^2 * H_v
  const velocityHeadCountHv = (K * a * b) / (de * de);
  const pressureDropPa = 0.5 * rhoG * inletVelocityMs * inletVelocityMs * velocityHeadCountHv;
  const fanPowerW = input.gasFlowRateM3s * pressureDropPa;

  const binEfficiencies: ParticleBinEfficiencyResult[] = [];
  let overallCollectionEfficiency: number | null = null;
  if (input.particleBins && input.particleBins.length > 0) {
    let fracSum = 0;
    let weightedEff = 0;
    for (const bin of input.particleBins) {
      if (bin.diameterUm <= 0 || bin.massFraction < 0) {
        throw new Error('Particle diameterUm must be positive and massFraction non-negative.');
      }
      const ratio = cutDiameterD50Um / bin.diameterUm;
      const eff = 1 / (1 + ratio * ratio);
      binEfficiencies.push({
        diameterUm: bin.diameterUm,
        massFraction: bin.massFraction,
        gradeEfficiency: eff,
      });
      fracSum += bin.massFraction;
      weightedEff += bin.massFraction * eff;
    }
    overallCollectionEfficiency = fracSum > 0 ? weightedEff / fracSum : 0;
  }

  return {
    family,
    inletHeightM: a,
    inletWidthM: b,
    vortexFinderDiameterM: de,
    totalHeightM: H,
    inletVelocityMs,
    inletVelocityInDesignWindow,
    effectiveVortexTurnsNe,
    cutDiameterD50Um,
    velocityHeadCountHv,
    pressureDropPa,
    fanPowerW,
    binEfficiencies,
    overallCollectionEfficiency,
  };
}
