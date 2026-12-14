// Wave 8 Item 2 (#2289): ISO 14040 Cradle-to-Grave Lifecycle
// Environmental Impact (LCA) & Integrated B-rep Cost/Carbon Eco-Design Trade-Off Engine.
//
// Extracts exact geometric metrics (volume, surface area, bounding box, Buy-to-Fly stock ratio)
// directly from a live Brep solid, bridges into `dfm-cost-estimator.ts` for unit cost, and
// computes the four standard CML-IA lifecycle impact indicators:
//   1. Carbon Footprint (kg CO2e)
//   2. Total Energy Consumed (MJ)
//   3. Air Acidification (kg SO2e)
//   4. Water Eutrophication (kg PO4^3-e)
// across Material, Manufacturing, Transportation, Use Phase, and End-of-Life phases,
// plus multi-alternative Cost-vs-CO2e-vs-Mass Pareto frontier optimization.

import type { Brep } from '@barocss/cad';
import { brepMassProperties, brepSurfaceArea } from '@barocss/cad/brep';
import { tessellateBrep } from '@barocss/cad/brep';
import { assertOwnKey } from '../internal/validation.js';
import {
  DFM_MATERIALS,
  estimateAdditiveCost,
  estimateCncCost,
  estimateInjectionMoldingCost,
  estimateSheetMetalCost,
  type DfmAdditiveDrivers,
  type DfmCncDrivers,
  type DfmInjectionMoldDrivers,
  type DfmMaterialId,
  type DfmMaterialSpec,
  type DfmPartCostInput,
  type DfmSheetMetalDrivers,
  type ManufacturingCostEstimate,
  type ManufacturingProcessKind,
} from '../analysis/dfm-cost-estimator.js';

export type LcaMaterialId =
  | DfmMaterialId
  | 'aluminum-6061-recycled'
  | 'bio-pa11';

export type LcaManufacturingRegion =
  | 'north-america'
  | 'europe'
  | 'asia'
  | 'nordic-hydro'
  | 'global-avg';

export type LcaTransportMode =
  | 'truck'
  | 'rail'
  | 'ocean-ship'
  | 'air-freight';

export interface LcaMaterialProfile {
  readonly id: LcaMaterialId;
  readonly name: string;
  /** Density in g/cm^3. */
  readonly densityGPerCm3: number;
  /** Mapped DFM costing material spec (or custom stock cost override). */
  readonly dfmMaterial: DfmMaterialId | DfmMaterialSpec;
  /** Cradle-to-gate embodied carbon of primary + recycled feedstock (kg CO2e / kg). */
  readonly embodiedCo2ePerKg: number;
  /** Cradle-to-gate embodied primary energy (MJ / kg). */
  readonly embodiedEnergyMJPerKg: number;
  /** Cradle-to-gate air acidification (kg SO2e / kg). */
  readonly acidificationKgSO2ePerKg: number;
  /** Cradle-to-gate water eutrophication (kg PO4^3-e / kg). */
  readonly eutrophicationKgPO4ePerKg: number;
  /** Fraction of feedstock already sourced from post-industrial/post-consumer recyclate [0, 1]. */
  readonly recycledContentFraction: number;
  /** Net avoided primary burden fraction when scrap or EOL mass is recycled [0, 1]. */
  readonly recyclingCreditFraction: number;
  /** Default end-of-life recycling rate [0, 1]. */
  readonly defaultRecycleRate: number;
}

export interface LcaGridProfile {
  readonly region: LcaManufacturingRegion;
  /** Electricity grid carbon intensity (kg CO2e / kWh). */
  readonly co2ePerKwh: number;
  /** Primary energy factor (MJ primary / kWh electrical, accounts for generation efficiency). */
  readonly primaryEnergyMJPerKwh: number;
  /** Grid acidification factor (kg SO2e / kWh). */
  readonly acidificationKgSO2ePerKwh: number;
  /** Grid eutrophication factor (kg PO4^3-e / kWh). */
  readonly eutrophicationKgPO4ePerKwh: number;
}

export interface LcaTransportProfile {
  readonly mode: LcaTransportMode;
  /** Emission intensity in kg CO2e / (tonne * km). */
  readonly co2ePerTonneKm: number;
  /** Energy intensity in MJ / (tonne * km). */
  readonly energyMJPerTonneKm: number;
  /** Acidification in kg SO2e / (tonne * km). */
  readonly acidificationPerTonneKm: number;
  /** Eutrophication in kg PO4^3-e / (tonne * km). */
  readonly eutrophicationPerTonneKm: number;
}

/**
 * Calibrated ISO 14040 / ecoinvent / CES EduPack lifecycle inventory database.
 */
export const LCA_MATERIALS: Readonly<Record<LcaMaterialId, LcaMaterialProfile>> = {
  'aluminum-6061': {
    id: 'aluminum-6061',
    name: 'Aluminum 6061-T6 (Primary)',
    densityGPerCm3: 2.70,
    dfmMaterial: 'aluminum-6061',
    embodiedCo2ePerKg: 11.9,
    embodiedEnergyMJPerKg: 190,
    acidificationKgSO2ePerKg: 0.058,
    eutrophicationKgPO4ePerKg: 0.0052,
    recycledContentFraction: 0.15,
    recyclingCreditFraction: 0.80,
    defaultRecycleRate: 0.85,
  },
  'aluminum-6061-recycled': {
    id: 'aluminum-6061-recycled',
    name: 'Aluminum 6061-T6 (85% Secondary Recycled)',
    densityGPerCm3: 2.70,
    dfmMaterial: {
      ...DFM_MATERIALS['aluminum-6061'],
      id: 'aluminum-6061-recycled',
      name: 'Aluminum 6061-T6 (Recycled)',
      stockCostPerKgUSD: 7.2,
    },
    embodiedCo2ePerKg: 2.8,
    embodiedEnergyMJPerKg: 42,
    acidificationKgSO2ePerKg: 0.015,
    eutrophicationKgPO4ePerKg: 0.0014,
    recycledContentFraction: 0.85,
    recyclingCreditFraction: 0.25,
    defaultRecycleRate: 0.85,
  },
  'steel-1018': {
    id: 'steel-1018',
    name: 'Mild Steel 1018',
    densityGPerCm3: 7.87,
    dfmMaterial: 'steel-1018',
    embodiedCo2ePerKg: 2.3,
    embodiedEnergyMJPerKg: 29,
    acidificationKgSO2ePerKg: 0.011,
    eutrophicationKgPO4ePerKg: 0.0012,
    recycledContentFraction: 0.35,
    recyclingCreditFraction: 0.65,
    defaultRecycleRate: 0.88,
  },
  'stainless-304': {
    id: 'stainless-304',
    name: 'Stainless Steel 304',
    densityGPerCm3: 8.00,
    dfmMaterial: 'stainless-304',
    embodiedCo2ePerKg: 6.15,
    embodiedEnergyMJPerKg: 78,
    acidificationKgSO2ePerKg: 0.036,
    eutrophicationKgPO4ePerKg: 0.0031,
    recycledContentFraction: 0.45,
    recyclingCreditFraction: 0.70,
    defaultRecycleRate: 0.85,
  },
  'brass-c360': {
    id: 'brass-c360',
    name: 'Free-Machining Brass C360',
    densityGPerCm3: 8.50,
    dfmMaterial: 'brass-c360',
    embodiedCo2ePerKg: 4.9,
    embodiedEnergyMJPerKg: 62,
    acidificationKgSO2ePerKg: 0.044,
    eutrophicationKgPO4ePerKg: 0.0042,
    recycledContentFraction: 0.50,
    recyclingCreditFraction: 0.70,
    defaultRecycleRate: 0.85,
  },
  'titanium-ti6al4v': {
    id: 'titanium-ti6al4v',
    name: 'Titanium Ti-6Al-4V',
    densityGPerCm3: 4.43,
    dfmMaterial: 'titanium-ti6al4v',
    embodiedCo2ePerKg: 44.0,
    embodiedEnergyMJPerKg: 620,
    acidificationKgSO2ePerKg: 0.21,
    eutrophicationKgPO4ePerKg: 0.018,
    recycledContentFraction: 0.10,
    recyclingCreditFraction: 0.55,
    defaultRecycleRate: 0.65,
  },
  abs: {
    id: 'abs',
    name: 'ABS Thermoplastic',
    densityGPerCm3: 1.04,
    dfmMaterial: 'abs',
    embodiedCo2ePerKg: 3.7,
    embodiedEnergyMJPerKg: 94,
    acidificationKgSO2ePerKg: 0.014,
    eutrophicationKgPO4ePerKg: 0.0018,
    recycledContentFraction: 0.05,
    recyclingCreditFraction: 0.45,
    defaultRecycleRate: 0.25,
  },
  'nylon-pa12': {
    id: 'nylon-pa12',
    name: 'Nylon PA12',
    densityGPerCm3: 1.01,
    dfmMaterial: 'nylon-pa12',
    embodiedCo2ePerKg: 7.4,
    embodiedEnergyMJPerKg: 130,
    acidificationKgSO2ePerKg: 0.025,
    eutrophicationKgPO4ePerKg: 0.0038,
    recycledContentFraction: 0.0,
    recyclingCreditFraction: 0.40,
    defaultRecycleRate: 0.20,
  },
  'bio-pa11': {
    id: 'bio-pa11',
    name: 'Bio-Based Polyamide PA11 (Castor Oil)',
    densityGPerCm3: 1.03,
    dfmMaterial: {
      ...DFM_MATERIALS['nylon-pa12'],
      id: 'bio-pa11',
      name: 'Bio-Based PA11',
      stockCostPerKgUSD: 13.5,
    },
    embodiedCo2ePerKg: 4.1,
    embodiedEnergyMJPerKg: 82,
    acidificationKgSO2ePerKg: 0.018,
    eutrophicationKgPO4ePerKg: 0.0046,
    recycledContentFraction: 0.0,
    recyclingCreditFraction: 0.35,
    defaultRecycleRate: 0.20,
  },
  polycarbonate: {
    id: 'polycarbonate',
    name: 'Polycarbonate (PC)',
    densityGPerCm3: 1.20,
    dfmMaterial: 'polycarbonate',
    embodiedCo2ePerKg: 6.0,
    embodiedEnergyMJPerKg: 112,
    acidificationKgSO2ePerKg: 0.021,
    eutrophicationKgPO4ePerKg: 0.0024,
    recycledContentFraction: 0.05,
    recyclingCreditFraction: 0.45,
    defaultRecycleRate: 0.25,
  },
};

export const LCA_GRID_INTENSITY: Readonly<Record<LcaManufacturingRegion, LcaGridProfile>> = {
  'north-america': {
    region: 'north-america',
    co2ePerKwh: 0.39,
    primaryEnergyMJPerKwh: 9.2,
    acidificationKgSO2ePerKwh: 0.0014,
    eutrophicationKgPO4ePerKwh: 0.00022,
  },
  europe: {
    region: 'europe',
    co2ePerKwh: 0.26,
    primaryEnergyMJPerKwh: 7.8,
    acidificationKgSO2ePerKwh: 0.0009,
    eutrophicationKgPO4ePerKwh: 0.00016,
  },
  asia: {
    region: 'asia',
    co2ePerKwh: 0.62,
    primaryEnergyMJPerKwh: 10.6,
    acidificationKgSO2ePerKwh: 0.0029,
    eutrophicationKgPO4ePerKwh: 0.00038,
  },
  'nordic-hydro': {
    region: 'nordic-hydro',
    co2ePerKwh: 0.04,
    primaryEnergyMJPerKwh: 4.2,
    acidificationKgSO2ePerKwh: 0.00015,
    eutrophicationKgPO4ePerKwh: 0.00004,
  },
  'global-avg': {
    region: 'global-avg',
    co2ePerKwh: 0.48,
    primaryEnergyMJPerKwh: 9.6,
    acidificationKgSO2ePerKwh: 0.0020,
    eutrophicationKgPO4ePerKwh: 0.00028,
  },
};

export const LCA_TRANSPORT_FACTORS: Readonly<Record<LcaTransportMode, LcaTransportProfile>> = {
  truck: {
    mode: 'truck',
    co2ePerTonneKm: 0.105,
    energyMJPerTonneKm: 1.55,
    acidificationPerTonneKm: 0.00052,
    eutrophicationPerTonneKm: 0.00011,
  },
  rail: {
    mode: 'rail',
    co2ePerTonneKm: 0.028,
    energyMJPerTonneKm: 0.45,
    acidificationPerTonneKm: 0.00014,
    eutrophicationPerTonneKm: 0.00003,
  },
  'ocean-ship': {
    mode: 'ocean-ship',
    co2ePerTonneKm: 0.014,
    energyMJPerTonneKm: 0.21,
    acidificationPerTonneKm: 0.00026,
    eutrophicationPerTonneKm: 0.00004,
  },
  'air-freight': {
    mode: 'air-freight',
    co2ePerTonneKm: 0.602,
    energyMJPerTonneKm: 8.90,
    acidificationPerTonneKm: 0.00220,
    eutrophicationPerTonneKm: 0.00035,
  },
};

export interface BrepManufacturingProfile {
  /** Axis-aligned bounding box [sizeX, sizeY, sizeZ] in mm. */
  readonly boundingBoxMM: readonly [number, number, number];
  /** Exact solid volume in mm^3 from Brep mass integration. */
  readonly volumeMM3: number;
  /** Exact surface area in mm^2. */
  readonly surfaceAreaMM2: number;
  /** Raw billet envelope volume in mm^3 including stock allowance. */
  readonly stockVolumeMM3: number;
  /** Material volume removed as chips/scrap in subtractive processes (mm^3). */
  readonly removedVolumeMM3: number;
  /** Buy-to-Fly ratio = stockVolumeMM3 / volumeMM3 (>= 1). */
  readonly buyToFlyRatio: number;
  /** Surface-area-to-volume ratio (1/mm), proxy for thin-wall / geometric complexity. */
  readonly surfaceToVolumeRatioPerMM: number;
  /** Number of faces in the B-rep solid. */
  readonly faceCount: number;
}

export interface LcaTransportLeg {
  readonly mode: LcaTransportMode;
  readonly distanceKm: number;
}

export interface LcaUsePhaseSpec {
  /** Active electrical power consumed by the part/assembly in Watts (optional). */
  readonly powerWatts?: number;
  /** Operating hours per year (optional). */
  readonly hoursPerYear?: number;
  /** Service life in years (default 5 if powerWatts specified). */
  readonly serviceLifeYears?: number;
  /** Electricity grid region during use phase (defaults to manufacturing region). */
  readonly useRegion?: LcaManufacturingRegion;
  /**
   * Mobile / aerospace / EV mass-dependent fuel/energy penalty over lifetime
   * in kg CO2e per kg of part mass (e.g., ~15 kg CO2e/kg for passenger car, ~500 for airliner).
   */
  readonly vehicleMassPenaltyKgCO2ePerKg?: number;
}

export interface LcaEndOfLifeSpec {
  /** Fraction recycled at end of life [0, 1] (defaults to material's defaultRecycleRate). */
  readonly recycleFraction?: number;
  /** Fraction incinerated with energy recovery [0, 1]. */
  readonly incinerateFraction?: number;
  /** Fraction landfilled [0, 1] (remainder if omitted). */
  readonly landfillFraction?: number;
  /** Fraction of subtractive CNC chips / sheet-metal offcuts recycled [0, 1] (default 0.85 for metals, 0.25 for polymers). */
  readonly scrapRecoveryFraction?: number;
}

export interface BrepSustainabilityLcaOptions {
  readonly material: LcaMaterialId | LcaMaterialProfile;
  readonly process: ManufacturingProcessKind;
  readonly quantity: number;
  readonly region?: LcaManufacturingRegion;
  /** Stock machining allowance per side in mm for CNC billet sizing (default 2.0 mm). */
  readonly stockAllowanceMM?: number;
  /** Transport legs from factory to customer/use site (default: 800 km truck). */
  readonly transportLegs?: readonly LcaTransportLeg[];
  /** Optional use-phase electrical or vehicle-mass impact. */
  readonly usePhase?: LcaUsePhaseSpec;
  /** Optional end-of-life & production scrap recycling assumptions. */
  readonly endOfLife?: LcaEndOfLifeSpec;
  /** Process-specific DFM cost drivers forwarded to `dfm-cost-estimator.ts`. */
  readonly cnc?: DfmCncDrivers;
  readonly sheetMetal?: DfmSheetMetalDrivers;
  readonly injectionMold?: DfmInjectionMoldDrivers;
  readonly additive?: DfmAdditiveDrivers;
}

export interface LcaImpactVector {
  readonly carbonFootprintKgCO2e: number;
  readonly totalEnergyMJ: number;
  readonly airAcidificationKgSO2e: number;
  readonly waterEutrophicationKgPO4e: number;
}

export interface BrepSustainabilityLcaResult {
  readonly materialId: string;
  readonly materialName: string;
  readonly process: ManufacturingProcessKind;
  readonly region: LcaManufacturingRegion;
  readonly quantity: number;
  readonly geometry: BrepManufacturingProfile;
  /** Finished part mass in kg. */
  readonly partMassKg: number;
  /** Raw input material mass per part (including billet/runner/support/nesting scrap) in kg. */
  readonly feedstockMassKg: number;
  /** Manufacturing process scrap mass per part in kg. */
  readonly processScrapMassKg: number;
  /** Electrical energy consumed on the shop floor per part (kWh). */
  readonly manufacturingElectricityKwh: number;
  /** Per-part environmental impact broken down by ISO 14040 lifecycle phase. */
  readonly phases: {
    readonly material: LcaImpactVector;
    readonly manufacturing: LcaImpactVector;
    readonly transportation: LcaImpactVector;
    readonly usePhase: LcaImpactVector;
    readonly endOfLife: LcaImpactVector;
  };
  /** Total cradle-to-grave impact per part. */
  readonly perUnit: LcaImpactVector;
  /** Total cradle-to-grave impact for the full batch (`quantity` parts). */
  readonly batchTotal: LcaImpactVector;
  /** Integrated DFM manufacturing cost estimate computed from the exact B-rep profile. */
  readonly cost: ManufacturingCostEstimate;
}

export interface EcoDesignAlternative {
  readonly id: string;
  readonly label?: string;
  readonly options: BrepSustainabilityLcaOptions;
}

export interface EcoDesignAlternativeSummary {
  readonly id: string;
  readonly label: string;
  readonly result: BrepSustainabilityLcaResult;
  /** Percentage delta vs baseline (negative = reduction / improvement). */
  readonly deltaVsBaseline: {
    readonly carbonPercent: number;
    readonly energyPercent: number;
    readonly unitCostPercent: number;
    readonly massPercent: number;
  };
  /** True if no other evaluated design strictly improves on Cost, CO2e, AND Mass simultaneously. */
  readonly isParetoOptimal: boolean;
}

export interface EcoDesignComparisonReport {
  readonly baselineId: string;
  readonly alternatives: readonly EcoDesignAlternativeSummary[];
  readonly paretoFrontierIds: readonly string[];
  readonly lowestCarbonId: string;
  readonly lowestCostId: string;
  readonly lowestMassId: string;
  /** Balanced recommendation minimizing normalized (CO2e + Cost + Mass) score among Pareto-optimal candidates. */
  readonly recommendedId: string;
}

function zeroImpact(): LcaImpactVector {
  return {
    carbonFootprintKgCO2e: 0,
    totalEnergyMJ: 0,
    airAcidificationKgSO2e: 0,
    waterEutrophicationKgPO4e: 0,
  };
}

function addImpacts(...items: readonly LcaImpactVector[]): LcaImpactVector {
  let c = 0, e = 0, a = 0, w = 0;
  for (const x of items) {
    c += x.carbonFootprintKgCO2e;
    e += x.totalEnergyMJ;
    a += x.airAcidificationKgSO2e;
    w += x.waterEutrophicationKgPO4e;
  }
  return {
    carbonFootprintKgCO2e: c,
    totalEnergyMJ: e,
    airAcidificationKgSO2e: a,
    waterEutrophicationKgPO4e: w,
  };
}

function scaleImpact(v: LcaImpactVector, factor: number): LcaImpactVector {
  return {
    carbonFootprintKgCO2e: v.carbonFootprintKgCO2e * factor,
    totalEnergyMJ: v.totalEnergyMJ * factor,
    airAcidificationKgSO2e: v.airAcidificationKgSO2e * factor,
    waterEutrophicationKgPO4e: v.waterEutrophicationKgPO4e * factor,
  };
}

function resolveLcaMaterial(m: LcaMaterialId | LcaMaterialProfile): LcaMaterialProfile {
  return typeof m === 'string' ? assertOwnKey(LCA_MATERIALS, m, 'LCA material') : m;
}

/**
 * Extracts exact geometric metrics from a live Brep solid for manufacturing cost & LCA analysis.
 */
export function extractBrepManufacturingProfile(
  brep: Brep,
  stockAllowanceMM = 2.0,
): BrepManufacturingProfile {
  const mass = brepMassProperties(brep, 1.0);
  const volumeMM3 = Math.max(0, mass.volume);
  const surfaceAreaMM2 = Math.max(0, brepSurfaceArea(brep));

  const mesh = tessellateBrep(brep, { segmentsPerQuarter: 12 });
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const pos = mesh.positions;
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i], y = pos[i + 1], z = pos[i + 2];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  if (!Number.isFinite(minX)) {
    minX = minY = minZ = 0;
    maxX = maxY = maxZ = 0;
  }

  const sizeX = Math.max(0, maxX - minX);
  const sizeY = Math.max(0, maxY - minY);
  const sizeZ = Math.max(0, maxZ - minZ);
  const allowance = Math.max(0, stockAllowanceMM);
  const stockVolumeMM3 = Math.max(
    volumeMM3,
    (sizeX + 2 * allowance) * (sizeY + 2 * allowance) * (sizeZ + 2 * allowance),
  );
  const removedVolumeMM3 = Math.max(0, stockVolumeMM3 - volumeMM3);
  const buyToFlyRatio = volumeMM3 > 1e-9 ? stockVolumeMM3 / volumeMM3 : 1;
  const surfaceToVolumeRatioPerMM = volumeMM3 > 1e-9 ? surfaceAreaMM2 / volumeMM3 : 0;

  return {
    boundingBoxMM: [sizeX, sizeY, sizeZ],
    volumeMM3,
    surfaceAreaMM2,
    stockVolumeMM3,
    removedVolumeMM3,
    buyToFlyRatio,
    surfaceToVolumeRatioPerMM,
    faceCount: brep.faces.length,
  };
}

function estimateProcessElectricityKwhAndFeedstock(
  profile: BrepManufacturingProfile,
  partMassKg: number,
  mat: LcaMaterialProfile,
  options: BrepSustainabilityLcaOptions,
): { readonly feedstockMassKg: number; readonly processScrapMassKg: number; readonly electricityKwh: number } {
  const densityKgPerMM3 = mat.densityGPerCm3 * 1e-6;
  const proc = options.process;

  if (proc === 'cnc-milling') {
    const stockMassKg = Math.max(partMassKg, profile.stockVolumeMM3 * densityKgPerMM3);
    const removedMassKg = Math.max(0, stockMassKg - partMassKg);
    const removedCm3 = profile.removedVolumeMM3 * 1e-3;
    // Specific cutting + spindle/auxiliary machine energy: ~0.008 kWh/cm^3 scaled inversely by machinability
    const dfmMat =
    typeof mat.dfmMaterial === 'string'
      ? assertOwnKey(DFM_MATERIALS, mat.dfmMaterial, 'DFM material')
      : mat.dfmMaterial;
    const mach = Math.max(0.15, dfmMat.machinability);
    const setupFactor = 1 + 0.12 * Math.max(0, (options.cnc?.setupCount ?? 1) - 1);
    const electricityKwh = ((removedCm3 * 0.0085) / mach + 0.35) * setupFactor;
    return { feedstockMassKg: stockMassKg, processScrapMassKg: removedMassKg, electricityKwh };
  }

  if (proc === 'sheet-metal') {
    const util = Math.min(0.95, Math.max(0.35, options.sheetMetal?.nestingUtilization ?? 0.75));
    const feedstockMassKg = partMassKg / util;
    const processScrapMassKg = Math.max(0, feedstockMassKg - partMassKg);
    const bends = options.sheetMetal?.bendCount ?? 2;
    const cutLenM = (options.sheetMetal?.cutPerimeterMM ?? (2 * (profile.boundingBoxMM[0] + profile.boundingBoxMM[1]))) / 1000;
    // Fiber laser cutting (~0.18 kWh/m) + press brake (~0.025 kWh/bend) + base standby
    const electricityKwh = cutLenM * 0.18 + bends * 0.025 + 0.08;
    return { feedstockMassKg, processScrapMassKg, electricityKwh };
  }

  if (proc === 'injection-molding') {
    // Runner & sprue overhead (~8% for hot/cold runner blend)
    const feedstockMassKg = partMassKg * 1.08;
    const processScrapMassKg = feedstockMassKg - partMassKg;
    // Typical electric/hydraulic injection molding SEC: ~1.4 kWh/kg polymer + amortized mold energy
    const qty = Math.max(1, options.quantity);
    const moldEmbodiedKwhPerPart = 1800 / qty;
    const electricityKwh = feedstockMassKg * 1.45 + moldEmbodiedKwhPerPart;
    return { feedstockMassKg, processScrapMassKg, electricityKwh };
  }

  // Additive processes (FDM, SLA, SLS, DMLS)
  const infill = options.additive?.infillFraction ?? (proc === 'additive-fdm' ? 0.25 : 1.0);
  const supportVolMM3 = options.additive?.supportVolumeMM3
    ?? (proc === 'additive-sls' ? 0 : profile.volumeMM3 * 0.15);
  const effectivePartMassKg = partMassKg * (proc === 'additive-fdm' ? (0.35 + 0.65 * infill) : 1.0);
  const supportMassKg = supportVolMM3 * densityKgPerMM3;
  // SLS has ~20% unrecyclable powder cake waste
  const powderWasteKg = proc === 'additive-sls' ? effectivePartMassKg * 0.20 : 0;
  const feedstockMassKg = effectivePartMassKg + supportMassKg + powderWasteKg;
  const processScrapMassKg = supportMassKg + powderWasteKg;

  // Specific electrical energy consumption (kWh/kg deposited) from literature (Baumers / Kellens)
  const secKwhPerKg: Record<'additive-fdm' | 'additive-sla' | 'additive-sls' | 'additive-dmls', number> = {
    'additive-fdm': 14.0,
    'additive-sla': 22.0,
    'additive-sls': 32.0,
    'additive-dmls': 85.0,
  };
  const electricityKwh = feedstockMassKg * secKwhPerKg[proc] + 0.15;
  return { feedstockMassKg, processScrapMassKg, electricityKwh };
}

function computeIntegratedDfmCost(
  profile: BrepManufacturingProfile,
  mat: LcaMaterialProfile,
  options: BrepSustainabilityLcaOptions,
): ManufacturingCostEstimate {
  const input: DfmPartCostInput = {
    boundingBoxMM: profile.boundingBoxMM,
    partVolumeMM3: Math.max(1, profile.volumeMM3),
    surfaceAreaMM2: Math.max(1, profile.surfaceAreaMM2),
    material: mat.dfmMaterial,
    quantity: Math.max(1, Math.round(options.quantity)),
    cnc: options.cnc,
    sheetMetal: options.sheetMetal ?? (
      options.process === 'sheet-metal'
        ? { sheetThicknessMM: Math.max(0.5, Math.min(...profile.boundingBoxMM)) }
        : undefined
    ),
    injectionMold: options.injectionMold,
    additive: options.additive,
  };

  switch (options.process) {
    case 'cnc-milling': return estimateCncCost(input);
    case 'sheet-metal': return estimateSheetMetalCost(input);
    case 'injection-molding': return estimateInjectionMoldingCost(input);
    default: return estimateAdditiveCost(input, options.process);
  }
}

/**
 * Performs a full ISO 14040 Cradle-to-Grave Lifecycle Environmental Impact (LCA) and
 * integrated DFM manufacturing cost analysis directly on a live B-rep solid.
 */
export function analyzeBrepSustainabilityLca(
  brep: Brep,
  options: BrepSustainabilityLcaOptions,
): BrepSustainabilityLcaResult {
  const mat = resolveLcaMaterial(options.material);
  const region: LcaManufacturingRegion = options.region ?? 'global-avg';
  const grid = assertOwnKey(LCA_GRID_INTENSITY, region, 'region');
  const quantity = Math.max(1, Math.round(options.quantity));

  const geometry = extractBrepManufacturingProfile(brep, options.stockAllowanceMM ?? 2.0);
  const densityKgPerMM3 = mat.densityGPerCm3 * 1e-6;
  const partMassKg = geometry.volumeMM3 * densityKgPerMM3;

  const { feedstockMassKg, processScrapMassKg, electricityKwh } =
    estimateProcessElectricityKwhAndFeedstock(geometry, partMassKg, mat, options);

  // 1. Material Phase (feedstock extraction + refining, less closed-loop scrap recovery credit)
  const dfmMat =
    typeof mat.dfmMaterial === 'string'
      ? assertOwnKey(DFM_MATERIALS, mat.dfmMaterial, 'DFM material')
      : mat.dfmMaterial;
  const defaultScrapRecovery = dfmMat.isMetal ? 0.85 : 0.25;
  const scrapRecovery = Math.min(1, Math.max(0, options.endOfLife?.scrapRecoveryFraction ?? defaultScrapRecovery));
  const netMaterialMassEquivalent = Math.max(
    partMassKg * 0.2,
    feedstockMassKg - processScrapMassKg * scrapRecovery * mat.recyclingCreditFraction,
  );
  const materialPhase: LcaImpactVector = {
    carbonFootprintKgCO2e: netMaterialMassEquivalent * mat.embodiedCo2ePerKg,
    totalEnergyMJ: netMaterialMassEquivalent * mat.embodiedEnergyMJPerKg,
    airAcidificationKgSO2e: netMaterialMassEquivalent * mat.acidificationKgSO2ePerKg,
    waterEutrophicationKgPO4e: netMaterialMassEquivalent * mat.eutrophicationKgPO4ePerKg,
  };

  // 2. Manufacturing Phase (electricity grid impact of machining / molding / printing)
  const manufacturingPhase: LcaImpactVector = {
    carbonFootprintKgCO2e: electricityKwh * grid.co2ePerKwh,
    totalEnergyMJ: electricityKwh * grid.primaryEnergyMJPerKwh,
    airAcidificationKgSO2e: electricityKwh * grid.acidificationKgSO2ePerKwh,
    waterEutrophicationKgPO4e: electricityKwh * grid.eutrophicationKgPO4ePerKwh,
  };

  // 3. Transportation Phase (finished part mass * tonne-km across all freight legs)
  const legs: readonly LcaTransportLeg[] = options.transportLegs ?? [{ mode: 'truck', distanceKm: 800 }];
  const partTonnes = partMassKg / 1000;
  let transCo2 = 0, transMJ = 0, transAcid = 0, transEut = 0;
  for (const leg of legs) {
    const tf = assertOwnKey(LCA_TRANSPORT_FACTORS, leg.mode, 'transport mode');
    const tkm = partTonnes * Math.max(0, leg.distanceKm);
    transCo2 += tkm * tf.co2ePerTonneKm;
    transMJ += tkm * tf.energyMJPerTonneKm;
    transAcid += tkm * tf.acidificationPerTonneKm;
    transEut += tkm * tf.eutrophicationPerTonneKm;
  }
  const transportationPhase: LcaImpactVector = {
    carbonFootprintKgCO2e: transCo2,
    totalEnergyMJ: transMJ,
    airAcidificationKgSO2e: transAcid,
    waterEutrophicationKgPO4e: transEut,
  };

  // 4. Use Phase (active electrical load + mobile vehicle lightweighting fuel/energy penalty)
  let usePhase = zeroImpact();
  if (options.usePhase) {
    const useGrid = assertOwnKey(LCA_GRID_INTENSITY, options.usePhase.useRegion ?? region, 'useRegion');
    const lifeYrs = Math.max(0, options.usePhase.serviceLifeYears ?? 5);
    const elecKwh =
      ((options.usePhase.powerWatts ?? 0) * (options.usePhase.hoursPerYear ?? 0) * lifeYrs) / 1000;
    const vehCo2 = partMassKg * Math.max(0, options.usePhase.vehicleMassPenaltyKgCO2ePerKg ?? 0);
    // ~14.2 MJ/kg CO2e average transport fuel energy conversion
    const vehMJ = vehCo2 * 14.2;
    usePhase = {
      carbonFootprintKgCO2e: elecKwh * useGrid.co2ePerKwh + vehCo2,
      totalEnergyMJ: elecKwh * useGrid.primaryEnergyMJPerKwh + vehMJ,
      airAcidificationKgSO2e: elecKwh * useGrid.acidificationKgSO2ePerKwh + vehCo2 * 0.0035,
      waterEutrophicationKgPO4e: elecKwh * useGrid.eutrophicationKgPO4ePerKwh + vehCo2 * 0.0005,
    };
  }

  // 5. End-of-Life Phase (recycling burden-avoidance credit + incineration + landfill)
  const recycleFrac = Math.min(1, Math.max(0, options.endOfLife?.recycleFraction ?? mat.defaultRecycleRate));
  const incinerateFrac = Math.min(
    1 - recycleFrac,
    Math.max(0, options.endOfLife?.incinerateFraction ?? (dfmMat.isThermoplastic ? 0.25 : 0.0)),
  );
  const landfillFrac = Math.max(0, 1 - recycleFrac - incinerateFrac);

  // Net EOL recycling credit only applies to virgin share to prevent double-counting recycled input
  const virginShare = Math.max(0, 1 - mat.recycledContentFraction);
  const eolCreditMass = partMassKg * recycleFrac * virginShare * mat.recyclingCreditFraction * 0.6;
  const incinerateCo2 = partMassKg * incinerateFrac * (dfmMat.isThermoplastic ? 2.6 : 0.05);
  const landfillCo2 = partMassKg * landfillFrac * 0.03;

  const endOfLifePhase: LcaImpactVector = {
    carbonFootprintKgCO2e: incinerateCo2 + landfillCo2 - eolCreditMass * mat.embodiedCo2ePerKg,
    totalEnergyMJ: partMassKg * landfillFrac * 0.25 - eolCreditMass * mat.embodiedEnergyMJPerKg,
    airAcidificationKgSO2e: incinerateCo2 * 0.002 - eolCreditMass * mat.acidificationKgSO2ePerKg,
    waterEutrophicationKgPO4e: partMassKg * landfillFrac * 0.0004 - eolCreditMass * mat.eutrophicationKgPO4ePerKg,
  };

  const perUnit = addImpacts(
    materialPhase,
    manufacturingPhase,
    transportationPhase,
    usePhase,
    endOfLifePhase,
  );
  const batchTotal = scaleImpact(perUnit, quantity);
  const cost = computeIntegratedDfmCost(geometry, mat, options);

  return {
    materialId: mat.id,
    materialName: mat.name,
    process: options.process,
    region,
    quantity,
    geometry,
    partMassKg,
    feedstockMassKg,
    processScrapMassKg,
    manufacturingElectricityKwh: electricityKwh,
    phases: {
      material: materialPhase,
      manufacturing: manufacturingPhase,
      transportation: transportationPhase,
      usePhase,
      endOfLife: endOfLifePhase,
    },
    perUnit,
    batchTotal,
    cost,
  };
}

/**
 * Compares a baseline design against candidate material/process/region eco-design alternatives
 * on the same live B-rep solid, computing percentage reductions and the 3D Pareto frontier
 * across (Unit Cost, Carbon Footprint, Part Mass).
 */
export function compareEcoDesignAlternatives(
  brep: Brep,
  baseline: EcoDesignAlternative,
  alternatives: readonly EcoDesignAlternative[],
): EcoDesignComparisonReport {
  const allDefs: readonly EcoDesignAlternative[] = [baseline, ...alternatives];
  const evaluated = allDefs.map(def => ({
    id: def.id,
    label: def.label ?? def.id,
    result: analyzeBrepSustainabilityLca(brep, def.options),
  }));

  const base = evaluated[0].result;
  const pct = (val: number, ref: number): number =>
    Math.abs(ref) > 1e-12 ? ((val - ref) / Math.abs(ref)) * 100 : 0;

  // 3D Pareto dominance check: minimize [unitCostUSD, carbonFootprintKgCO2e, partMassKg]
  const paretoFlags = evaluated.map((a, idxA) => {
    const costA = a.result.cost.unitCostUSD;
    const co2A = a.result.perUnit.carbonFootprintKgCO2e;
    const massA = a.result.partMassKg;
    for (let idxB = 0; idxB < evaluated.length; idxB++) {
      if (idxA === idxB) continue;
      const b = evaluated[idxB].result;
      const costB = b.cost.unitCostUSD;
      const co2B = b.perUnit.carbonFootprintKgCO2e;
      const massB = b.partMassKg;
      const noWorse = costB <= costA + 1e-9 && co2B <= co2A + 1e-9 && massB <= massA + 1e-9;
      const strictlyBetter = costB < costA - 1e-9 || co2B < co2A - 1e-9 || massB < massA - 1e-9;
      if (noWorse && strictlyBetter) return false;
    }
    return true;
  });

  const summaries: EcoDesignAlternativeSummary[] = evaluated.map((item, i) => ({
    id: item.id,
    label: item.label,
    result: item.result,
    deltaVsBaseline: {
      carbonPercent: pct(item.result.perUnit.carbonFootprintKgCO2e, base.perUnit.carbonFootprintKgCO2e),
      energyPercent: pct(item.result.perUnit.totalEnergyMJ, base.perUnit.totalEnergyMJ),
      unitCostPercent: pct(item.result.cost.unitCostUSD, base.cost.unitCostUSD),
      massPercent: pct(item.result.partMassKg, base.partMassKg),
    },
    isParetoOptimal: paretoFlags[i],
  }));

  const paretoFrontierIds = summaries.filter(s => s.isParetoOptimal).map(s => s.id);
  const lowestCarbonId = [...summaries].sort(
    (a, b) => a.result.perUnit.carbonFootprintKgCO2e - b.result.perUnit.carbonFootprintKgCO2e,
  )[0].id;
  const lowestCostId = [...summaries].sort(
    (a, b) => a.result.cost.unitCostUSD - b.result.cost.unitCostUSD,
  )[0].id;
  const lowestMassId = [...summaries].sort(
    (a, b) => a.result.partMassKg - b.result.partMassKg,
  )[0].id;

  // Normalized min-max composite score among Pareto-optimal candidates (equal weight Cost/CO2e/Mass)
  const minCost = Math.min(...summaries.map(s => s.result.cost.unitCostUSD));
  const maxCost = Math.max(...summaries.map(s => s.result.cost.unitCostUSD));
  const minCo2 = Math.min(...summaries.map(s => s.result.perUnit.carbonFootprintKgCO2e));
  const maxCo2 = Math.max(...summaries.map(s => s.result.perUnit.carbonFootprintKgCO2e));
  const minMass = Math.min(...summaries.map(s => s.result.partMassKg));
  const maxMass = Math.max(...summaries.map(s => s.result.partMassKg));
  const norm = (v: number, lo: number, hi: number): number => (hi - lo > 1e-9 ? (v - lo) / (hi - lo) : 0);

  const paretoCandidates = summaries.filter(s => s.isParetoOptimal);
  const recommendedId = [...paretoCandidates].sort((a, b) => {
    const scoreA =
      norm(a.result.cost.unitCostUSD, minCost, maxCost) +
      norm(a.result.perUnit.carbonFootprintKgCO2e, minCo2, maxCo2) +
      norm(a.result.partMassKg, minMass, maxMass);
    const scoreB =
      norm(b.result.cost.unitCostUSD, minCost, maxCost) +
      norm(b.result.perUnit.carbonFootprintKgCO2e, minCo2, maxCo2) +
      norm(b.result.partMassKg, minMass, maxMass);
    return scoreA - scoreB;
  })[0].id;

  return {
    baselineId: baseline.id,
    alternatives: summaries,
    paretoFrontierIds,
    lowestCarbonId,
    lowestCostId,
    lowestMassId,
    recommendedId,
  };
}
