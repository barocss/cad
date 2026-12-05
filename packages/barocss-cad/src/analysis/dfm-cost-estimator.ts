// #1583: DFM-to-Cost Real-Time Manufacturing Cost Estimation & Multi-Process Trade-Off Engine
// Supports CNC Milling, Sheet Metal Laser+Bending, Injection Molding, and Additive Manufacturing (FDM/SLA/SLS/DMLS)
// with itemized DFM cost drivers and batch-quantity breakeven crossover analysis.

export type ManufacturingProcessKind =
  | 'cnc-milling'
  | 'sheet-metal'
  | 'injection-molding'
  | 'additive-fdm'
  | 'additive-sla'
  | 'additive-sls'
  | 'additive-dmls';

export type DfmMaterialId =
  | 'aluminum-6061'
  | 'steel-1018'
  | 'stainless-304'
  | 'brass-c360'
  | 'titanium-ti6al4v'
  | 'abs'
  | 'nylon-pa12'
  | 'polycarbonate';

export interface DfmMaterialSpec {
  readonly id: string;
  readonly name: string;
  /** Density in g/cm^3. */
  readonly densityGPerCm3: number;
  /** Raw stock / pellet / powder cost in USD/kg. */
  readonly stockCostPerKgUSD: number;
  /** Relative machinability factor (Aluminum 6061 = 1.0, higher = faster MRR). */
  readonly machinability: number;
  readonly isMetal: boolean;
  readonly isThermoplastic: boolean;
}

export const DFM_MATERIALS: Readonly<Record<DfmMaterialId, DfmMaterialSpec>> = {
  'aluminum-6061': {
    id: 'aluminum-6061',
    name: 'Aluminum 6061-T6',
    densityGPerCm3: 2.70,
    stockCostPerKgUSD: 7.5,
    machinability: 1.0,
    isMetal: true,
    isThermoplastic: false,
  },
  'steel-1018': {
    id: 'steel-1018',
    name: 'Mild Steel 1018',
    densityGPerCm3: 7.87,
    stockCostPerKgUSD: 3.2,
    machinability: 0.55,
    isMetal: true,
    isThermoplastic: false,
  },
  'stainless-304': {
    id: 'stainless-304',
    name: 'Stainless Steel 304',
    densityGPerCm3: 8.00,
    stockCostPerKgUSD: 9.0,
    machinability: 0.35,
    isMetal: true,
    isThermoplastic: false,
  },
  'brass-c360': {
    id: 'brass-c360',
    name: 'Free-Machining Brass C360',
    densityGPerCm3: 8.50,
    stockCostPerKgUSD: 14.0,
    machinability: 1.25,
    isMetal: true,
    isThermoplastic: false,
  },
  'titanium-ti6al4v': {
    id: 'titanium-ti6al4v',
    name: 'Titanium Ti-6Al-4V',
    densityGPerCm3: 4.43,
    stockCostPerKgUSD: 68.0,
    machinability: 0.20,
    isMetal: true,
    isThermoplastic: false,
  },
  abs: {
    id: 'abs',
    name: 'ABS Thermoplastic',
    densityGPerCm3: 1.04,
    stockCostPerKgUSD: 3.8,
    machinability: 1.4,
    isMetal: false,
    isThermoplastic: true,
  },
  'nylon-pa12': {
    id: 'nylon-pa12',
    name: 'Nylon PA12',
    densityGPerCm3: 1.01,
    stockCostPerKgUSD: 9.5,
    machinability: 1.3,
    isMetal: false,
    isThermoplastic: true,
  },
  polycarbonate: {
    id: 'polycarbonate',
    name: 'Polycarbonate (PC)',
    densityGPerCm3: 1.20,
    stockCostPerKgUSD: 5.5,
    machinability: 1.2,
    isMetal: false,
    isThermoplastic: true,
  },
};

export interface DfmCncDrivers {
  /** Number of fixturing setups / orientations (default: 1). */
  readonly setupCount?: number;
  /** Number of features requiring tight tolerances <= ±0.025 mm (default: 0). */
  readonly tightToleranceFeatures?: number;
  /** Number of deep pockets (depth > 4x tool diameter, default: 0). */
  readonly deepPocketsCount?: number;
  /** Number of tapped / threaded holes (default: 0). */
  readonly threadedHolesCount?: number;
  /** True if geometry requires 5-axis indexing/simultaneous milling. */
  readonly fiveAxisRequired?: boolean;
  /** Required surface roughness Ra in micrometers (default: 3.2 um). */
  readonly surfaceFinishRa?: number;
  /** Machine hourly rate in USD/hr (default: 85 for 3-axis, 145 for 5-axis). */
  readonly machineRatePerHrUSD?: number;
}

export interface DfmSheetMetalDrivers {
  readonly sheetThicknessMM: number;
  readonly bendCount?: number;
  readonly cutPerimeterMM?: number;
  readonly pierceCount?: number;
  /** Nesting sheet utilization ratio in (0, 1] (default: 0.72). */
  readonly nestingUtilization?: number;
  readonly hardwareInsertsCount?: number;
}

export interface DfmInjectionMoldDrivers {
  readonly cavityCount?: number;
  /** Number of side-action sliders or lifters needed for undercuts (default: 0). */
  readonly sideActionsCount?: number;
  /** Nominal wall thickness in mm (governs cooling cycle time ~ t^2, default: 2.5 mm). */
  readonly wallThicknessMM?: number;
  readonly moldClass?: 'prototype-aluminum' | 'production-p20' | 'high-volume-h13';
}

export interface DfmAdditiveDrivers {
  /** Estimated support structure volume in mm^3 (default: 15% of part volume for FDM/SLA/DMLS, 0 for SLS). */
  readonly supportVolumeMM3?: number;
  /** Infill fraction in (0, 1] (default: 0.25 for FDM, 1.0 for SLA/SLS/DMLS). */
  readonly infillFraction?: number;
  /** Layer height in mm (default: 0.20 FDM, 0.05 SLA, 0.10 SLS, 0.04 DMLS). */
  readonly layerHeightMM?: number;
}

export interface DfmPartCostInput {
  /** Bounding box dimensions [sizeX, sizeY, sizeZ] in mm. */
  readonly boundingBoxMM: readonly [number, number, number];
  /** Solid part volume in mm^3. */
  readonly partVolumeMM3: number;
  /** Total part surface area in mm^2. */
  readonly surfaceAreaMM2: number;
  /** Production batch quantity (>= 1). */
  readonly quantity: number;
  /** Material ID from DFM_MATERIALS or custom DfmMaterialSpec. */
  readonly material: DfmMaterialId | DfmMaterialSpec;
  readonly cnc?: DfmCncDrivers;
  readonly sheetMetal?: DfmSheetMetalDrivers;
  readonly injectionMold?: DfmInjectionMoldDrivers;
  readonly additive?: DfmAdditiveDrivers;
}

export interface DfmCostDriverItem {
  readonly code: string;
  readonly label: string;
  readonly impactPerUnitUSD: number;
  readonly impactTotalUSD: number;
  readonly severity: 'info' | 'warning' | 'high';
  readonly suggestion: string;
}

export interface ManufacturingCostEstimate {
  readonly process: ManufacturingProcessKind;
  readonly materialId: string;
  readonly quantity: number;
  readonly partMassKg: number;
  readonly materialCostPerUnitUSD: number;
  readonly machiningOrCycleCostPerUnitUSD: number;
  readonly setupCostPerUnitUSD: number;
  readonly toolingCostTotalUSD: number;
  readonly amortizedToolingPerUnitUSD: number;
  readonly unitCostUSD: number;
  readonly totalCostUSD: number;
  readonly cycleTimeMinPerUnit: number;
  readonly estimatedLeadTimeDays: number;
  readonly drivers: readonly DfmCostDriverItem[];
}

/** A pairwise change in the strictly cheaper option, not a global process recommendation. */
export interface ProcessCrossoverPoint {
  readonly lowVolumeProcess: ManufacturingProcessKind;
  readonly highVolumeProcess: ManufacturingProcessKind;
  /** First integer quantity where the new winner is strictly cheaper. */
  readonly breakevenQuantity: number;
}

export interface ProcessComparisonResult {
  readonly quantity: number;
  readonly recommendedProcess: ManufacturingProcessKind;
  /** All evaluated estimates sorted ascending by unitCostUSD. */
  readonly estimates: readonly ManufacturingCostEstimate[];
  readonly crossovers: readonly ProcessCrossoverPoint[];
}

const IM_P20_START = 5_000;
const IM_TWO_CAVITY_START = 10_000;
const IM_FOUR_CAVITY_START = 50_000;
const IM_H13_START = 100_000;
const AM_BUILD_CAPACITY = 4;
const SLS_BUILD_CAPACITY = 12;
const CROSSOVER_MAX_QUANTITY = 100_000;

function resolveMaterial(mat: DfmMaterialId | DfmMaterialSpec): DfmMaterialSpec {
  return typeof mat === 'string' ? DFM_MATERIALS[mat] : mat;
}

function partMassKg(volumeMM3: number, mat: DfmMaterialSpec): number {
  // 1 cm^3 = 1000 mm^3; mass(g) = (mm^3 / 1000) * g/cm^3; mass(kg) = mass(g) / 1000
  return (Math.max(0, volumeMM3) * mat.densityGPerCm3) / 1_000_000;
}

/**
 * Estimates CNC Milling manufacturing cost with itemized DFM cost drivers
 * (billet buy-to-fly waste, MRR roughing + surface finishing, multi-setup, tight tolerances, deep pockets, 5-axis).
 */
export function estimateCncCost(input: DfmPartCostInput): ManufacturingCostEstimate {
  const mat = resolveMaterial(input.material);
  const qty = Math.max(1, Math.floor(input.quantity));
  const [sx, sy, sz] = input.boundingBoxMM;
  const cnc = input.cnc ?? {};

  // Billet stock with 3 mm machining allowance per axis
  const stockVolMM3 = Math.max(input.partVolumeMM3, (sx + 6) * (sy + 6) * (sz + 6));
  const removedVolCm3 = Math.max(0, (stockVolMM3 - input.partVolumeMM3) / 1000);
  const stockMassKg = partMassKg(stockVolMM3, mat);
  const massKg = partMassKg(input.partVolumeMM3, mat);
  const materialCostPerUnitUSD = stockMassKg * mat.stockCostPerKgUSD;

  const fiveAxis = Boolean(cnc.fiveAxisRequired);
  const machineRatePerHr = cnc.machineRatePerHrUSD ?? (fiveAxis ? 145 : 85);
  const setups = Math.max(1, Math.floor(cnc.setupCount ?? 1));
  const setupTotalUSD = setups * (fiveAxis ? 140 : 75);
  const setupCostPerUnitUSD = setupTotalUSD / qty;

  // Base MRR for Aluminum 6061 roughing: ~28 cm^3/min; finishing rate: ~160 cm^2/min
  const mrrCm3PerMin = 28 * Math.max(0.1, mat.machinability);
  const roughMin = removedVolCm3 / mrrCm3PerMin;
  const areaCm2 = Math.max(0, input.surfaceAreaMM2 / 100);
  const ra = cnc.surfaceFinishRa ?? 3.2;
  const finishMult = ra <= 0.8 ? 2.2 : ra <= 1.6 ? 1.45 : 1.0;
  const finishMin = (areaCm2 / (160 * Math.max(0.2, mat.machinability))) * finishMult;

  const tightCount = Math.max(0, Math.floor(cnc.tightToleranceFeatures ?? 0));
  const deepPockets = Math.max(0, Math.floor(cnc.deepPocketsCount ?? 0));
  const threadedHoles = Math.max(0, Math.floor(cnc.threadedHolesCount ?? 0));

  const tightExtraMin = tightCount * 1.8;
  const deepExtraMin = deepPockets * 3.5;
  const threadExtraMin = threadedHoles * 0.6;
  const loadUnloadMin = 1.5 + (setups - 1) * 1.2;

  const cycleTimeMinPerUnit = roughMin + finishMin + tightExtraMin + deepExtraMin + threadExtraMin + loadUnloadMin;
  const machiningCostPerUnit = (cycleTimeMinPerUnit / 60) * machineRatePerHr;

  const drivers: DfmCostDriverItem[] = [];
  const buyToFly = stockVolMM3 / Math.max(1e-6, input.partVolumeMM3);
  if (buyToFly > 3.0) {
    const wasteUSD = Math.max(0, (stockMassKg - massKg) * mat.stockCostPerKgUSD);
    drivers.push({
      code: 'HIGH_BUY_TO_FLY',
      label: `High billet-to-part ratio (${buyToFly.toFixed(1)}x)`,
      impactPerUnitUSD: wasteUSD,
      impactTotalUSD: wasteUSD * qty,
      severity: buyToFly > 6 ? 'high' : 'warning',
      suggestion: 'Reduce bounding envelope, split into bolted sub-parts, or consider casting/sheet metal.',
    });
  }
  if (setups > 1) {
    const extraSetupPerUnit = ((setups - 1) * (fiveAxis ? 140 : 75)) / qty + ((setups - 1) * 1.2 / 60) * machineRatePerHr;
    drivers.push({
      code: 'MULTI_SETUP',
      label: `${setups} machining setups required`,
      impactPerUnitUSD: extraSetupPerUnit,
      impactTotalUSD: extraSetupPerUnit * qty,
      severity: setups >= 3 ? 'high' : 'warning',
      suggestion: 'Consolidate features onto 1–2 orthogonal faces to reduce fixture setups.',
    });
  }
  if (tightCount > 0) {
    const imp = (tightExtraMin / 60) * machineRatePerHr;
    drivers.push({
      code: 'TIGHT_TOLERANCES',
      label: `${tightCount} tight-tolerance feature(s) (<= ±0.025 mm)`,
      impactPerUnitUSD: imp,
      impactTotalUSD: imp * qty,
      severity: tightCount >= 4 ? 'high' : 'warning',
      suggestion: 'Relax non-critical mating tolerances to standard ISO 2768-m (±0.1 mm).',
    });
  }
  if (deepPockets > 0) {
    const imp = (deepExtraMin / 60) * machineRatePerHr;
    drivers.push({
      code: 'DEEP_POCKETS',
      label: `${deepPockets} deep pocket(s) (> 4x tool diameter)`,
      impactPerUnitUSD: imp,
      impactTotalUSD: imp * qty,
      severity: 'warning',
      suggestion: 'Increase internal corner radii or reduce pocket depth-to-width ratio.',
    });
  }
  if (fiveAxis) {
    const imp = (cycleTimeMinPerUnit / 60) * (145 - 85);
    drivers.push({
      code: 'FIVE_AXIS_RATE',
      label: '5-axis CNC machine rate premium',
      impactPerUnitUSD: imp,
      impactTotalUSD: imp * qty,
      severity: 'high',
      suggestion: 'Align angled holes/bosses to primary axes if 3-axis machining is feasible.',
    });
  }

  const unitCostUSD = materialCostPerUnitUSD + machiningCostPerUnit + setupCostPerUnitUSD;
  return {
    process: 'cnc-milling',
    materialId: mat.id,
    quantity: qty,
    partMassKg: massKg,
    materialCostPerUnitUSD,
    machiningOrCycleCostPerUnitUSD: machiningCostPerUnit,
    setupCostPerUnitUSD,
    toolingCostTotalUSD: 0,
    amortizedToolingPerUnitUSD: 0,
    unitCostUSD,
    totalCostUSD: unitCostUSD * qty,
    cycleTimeMinPerUnit,
    estimatedLeadTimeDays: Math.ceil(3 + (cycleTimeMinPerUnit * qty) / (60 * 10)),
    drivers,
  };
}

/**
 * Estimates Sheet Metal Laser Cutting + Press-Brake Bending cost.
 */
export function estimateSheetMetalCost(input: DfmPartCostInput): ManufacturingCostEstimate {
  const mat = resolveMaterial(input.material);
  const qty = Math.max(1, Math.floor(input.quantity));
  const [sx, sy, sz] = input.boundingBoxMM;
  const sm = input.sheetMetal ?? { sheetThicknessMM: Math.min(sx, sy, sz) || 2.0 };
  const t = Math.max(0.3, sm.sheetThicknessMM);
  const util = Math.max(0.2, Math.min(0.98, sm.nestingUtilization ?? 0.72));

  const flatAreaMM2 = Math.max(input.partVolumeMM3 / t, input.surfaceAreaMM2 * 0.45);
  const blankVolMM3 = (flatAreaMM2 / util) * t;
  const blankMassKg = partMassKg(blankVolMM3, mat);
  const massKg = partMassKg(input.partVolumeMM3, mat);
  const materialCostPerUnitUSD = blankMassKg * mat.stockCostPerKgUSD * 1.15;

  const perimeterMM = sm.cutPerimeterMM ?? 2 * (sx + sy);
  const pierces = Math.max(1, Math.floor(sm.pierceCount ?? 2));
  const bends = Math.max(0, Math.floor(sm.bendCount ?? 0));
  const inserts = Math.max(0, Math.floor(sm.hardwareInsertsCount ?? 0));

  // Fiber laser cutting speed scales inversely with sheet thickness
  const laserSpeedMMPerMin = Math.max(400, (9000 / Math.max(1, t)) * Math.max(0.5, mat.machinability));
  const laserMin = perimeterMM / laserSpeedMMPerMin + pierces * 0.03;
  const bendMin = bends * 0.25;
  const insertMin = inserts * 0.45;
  const cycleTimeMinPerUnit = laserMin + bendMin + insertMin + 0.35;

  const laserRatePerHr = 110;
  const brakeRatePerHr = 70;
  const cycleCostPerUnit = (laserMin / 60) * laserRatePerHr + ((bendMin + insertMin + 0.35) / 60) * brakeRatePerHr + inserts * 0.35;

  const setupTotalUSD = 45 + bends * 18;
  const setupCostPerUnitUSD = setupTotalUSD / qty;

  const drivers: DfmCostDriverItem[] = [];
  if (util < 0.65) {
    const scrapUSD = blankMassKg * (1 - util) * mat.stockCostPerKgUSD;
    drivers.push({
      code: 'LOW_NESTING_UTILIZATION',
      label: `Low sheet nesting utilization (${(util * 100).toFixed(0)}%)`,
      impactPerUnitUSD: scrapUSD,
      impactTotalUSD: scrapUSD * qty,
      severity: 'warning',
      suggestion: 'Adjust flange layout or allow non-grain-locked rotation to improve sheet nesting.',
    });
  }
  if (bends > 6) {
    const imp = ((bends - 6) * 0.25 / 60) * brakeRatePerHr + ((bends - 6) * 18) / qty;
    drivers.push({
      code: 'HIGH_BEND_COUNT',
      label: `High bend count (${bends} bends)`,
      impactPerUnitUSD: imp,
      impactTotalUSD: imp * qty,
      severity: 'warning',
      suggestion: 'Combine sequential flanges or simplify return bends to cut press-brake time.',
    });
  }

  const unitCostUSD = materialCostPerUnitUSD + cycleCostPerUnit + setupCostPerUnitUSD;
  return {
    process: 'sheet-metal',
    materialId: mat.id,
    quantity: qty,
    partMassKg: massKg,
    materialCostPerUnitUSD,
    machiningOrCycleCostPerUnitUSD: cycleCostPerUnit,
    setupCostPerUnitUSD,
    toolingCostTotalUSD: 0,
    amortizedToolingPerUnitUSD: 0,
    unitCostUSD,
    totalCostUSD: unitCostUSD * qty,
    cycleTimeMinPerUnit,
    estimatedLeadTimeDays: Math.ceil(2 + (cycleTimeMinPerUnit * qty) / (60 * 12)),
    drivers,
  };
}

/**
 * Estimates Injection Molding cost (amortized steel/aluminum mold tooling NRE + resin + cooling cycle).
 */
export function estimateInjectionMoldingCost(input: DfmPartCostInput): ManufacturingCostEstimate {
  const mat = resolveMaterial(input.material);
  const qty = Math.max(1, Math.floor(input.quantity));
  const [sx, sy, sz] = input.boundingBoxMM;
  const im = input.injectionMold ?? {};

  const cavities = Math.max(1, Math.floor(im.cavityCount ?? (qty >= IM_FOUR_CAVITY_START ? 4 : qty >= IM_TWO_CAVITY_START ? 2 : 1)));
  const sideActions = Math.max(0, Math.floor(im.sideActionsCount ?? 0));
  const wallT = Math.max(0.8, im.wallThicknessMM ?? 2.5);
  const moldClass = im.moldClass ?? (qty >= IM_H13_START ? 'high-volume-h13' : qty >= IM_P20_START ? 'production-p20' : 'prototype-aluminum');

  const classMult = moldClass === 'high-volume-h13' ? 2.4 : moldClass === 'production-p20' ? 1.55 : 1.0;
  const envCm3 = Math.max(10, (sx * sy * sz) / 1000);
  const baseMoldUSD = (2800 + Math.pow(envCm3, 0.55) * 85) * classMult;
  const cavityMult = 1 + (cavities - 1) * 0.55;
  const sideActionUSD = sideActions * 1650 * classMult;
  const toolingCostTotalUSD = baseMoldUSD * cavityMult + sideActionUSD;
  const amortizedToolingPerUnitUSD = toolingCostTotalUSD / qty;

  // Shot mass includes ~12% sprue/runner scrap
  const massKg = partMassKg(input.partVolumeMM3, mat);
  const materialCostPerUnitUSD = massKg * 1.12 * mat.stockCostPerKgUSD;

  // Cooling time scales as t^2 (~2.2 * wallT^2 seconds) + mold open/close (~8s)
  const cycleSecPerShot = 8 + 2.2 * wallT * wallT;
  const cycleTimeMinPerUnit = cycleSecPerShot / (60 * cavities);
  const pressRatePerHr = 65 + Math.min(120, (sx * sy) / 600);
  const cycleCostPerUnit = (cycleTimeMinPerUnit / 60) * pressRatePerHr;

  const setupCostPerUnitUSD = 250 / qty;

  const drivers: DfmCostDriverItem[] = [];
  if (sideActions > 0) {
    drivers.push({
      code: 'SIDE_ACTIONS',
      label: `${sideActions} undercut side-action slider(s)/lifter(s)`,
      impactPerUnitUSD: sideActionUSD / qty,
      impactTotalUSD: sideActionUSD,
      severity: 'high',
      suggestion: 'Redesign undercuts with pass-through shutoffs to eliminate mechanical sliders.',
    });
  }
  if (wallT > 3.5) {
    const baselineCycleMin = (8 + 2.2 * 2.5 * 2.5) / (60 * cavities);
    const extraPerUnit = (Math.max(0, cycleTimeMinPerUnit - baselineCycleMin) / 60) * pressRatePerHr;
    drivers.push({
      code: 'THICK_WALL_COOLING',
      label: `Thick nominal wall (${wallT.toFixed(1)} mm) slows cooling cycle`,
      impactPerUnitUSD: extraPerUnit,
      impactTotalUSD: extraPerUnit * qty,
      severity: 'warning',
      suggestion: 'Core out thick sections to 2.0–3.0 mm nominal wall thickness with ribs.',
    });
  }

  const unitCostUSD = materialCostPerUnitUSD + cycleCostPerUnit + setupCostPerUnitUSD + amortizedToolingPerUnitUSD;
  return {
    process: 'injection-molding',
    materialId: mat.id,
    quantity: qty,
    partMassKg: massKg,
    materialCostPerUnitUSD,
    machiningOrCycleCostPerUnitUSD: cycleCostPerUnit,
    setupCostPerUnitUSD,
    toolingCostTotalUSD,
    amortizedToolingPerUnitUSD,
    unitCostUSD,
    totalCostUSD: unitCostUSD * qty,
    cycleTimeMinPerUnit,
    estimatedLeadTimeDays: moldClass === 'prototype-aluminum' ? 12 : moldClass === 'production-p20' ? 24 : 38,
    drivers,
  };
}

/**
 * Estimates Additive Manufacturing cost for FDM, SLA, SLS, or DMLS metal 3D printing.
 */
export function estimateAdditiveCost(
  input: DfmPartCostInput,
  amProcess: 'additive-fdm' | 'additive-sla' | 'additive-sls' | 'additive-dmls',
): ManufacturingCostEstimate {
  const mat = resolveMaterial(input.material);
  const qty = Math.max(1, Math.floor(input.quantity));
  const [, , sz] = input.boundingBoxMM;
  const am = input.additive ?? {};

  const cfg = {
    'additive-fdm': { matMult: 6.0, rateHr: 12, depCm3Hr: 18, recoatSec: 0.4, defaultLayer: 0.20, defaultInfill: 0.25, defaultSupFrac: 0.15, postMin: 8 },
    'additive-sla': { matMult: 18.0, rateHr: 28, depCm3Hr: 25, recoatSec: 3.5, defaultLayer: 0.05, defaultInfill: 1.0, defaultSupFrac: 0.18, postMin: 15 },
    'additive-sls': { matMult: 14.0, rateHr: 55, depCm3Hr: 45, recoatSec: 8.0, defaultLayer: 0.10, defaultInfill: 1.0, defaultSupFrac: 0.0, postMin: 12 },
    'additive-dmls': { matMult: 12.0, rateHr: 135, depCm3Hr: 14, recoatSec: 12.0, defaultLayer: 0.04, defaultInfill: 1.0, defaultSupFrac: 0.20, postMin: 35 },
  }[amProcess];

  const infill = Math.max(0.1, Math.min(1.0, am.infillFraction ?? cfg.defaultInfill));
  const layerH = Math.max(0.02, am.layerHeightMM ?? cfg.defaultLayer);
  const supportVolMM3 = am.supportVolumeMM3 ?? input.partVolumeMM3 * cfg.defaultSupFrac;

  const effectivePartVolMM3 = input.partVolumeMM3 * (0.35 + 0.65 * infill);
  const totalVolCm3 = (effectivePartVolMM3 + supportVolMM3) / 1000;
  const massKg = partMassKg(effectivePartVolMM3, mat);
  const usedMassKg = partMassKg(effectivePartVolMM3 + supportVolMM3, mat);
  const materialCostPerUnitUSD = usedMassKg * Math.max(15, mat.stockCostPerKgUSD * cfg.matMult);

  const layers = Math.max(1, Math.ceil(sz / layerH));
  // Batch nesting shares Z-recoat time across parts on the build plate (up to 8 per plate)
  const partsPerBuild = Math.min(qty, amProcess === 'additive-sls' ? SLS_BUILD_CAPACITY : AM_BUILD_CAPACITY);
  const recoatMinPerUnit = ((layers * cfg.recoatSec) / 60) / partsPerBuild;
  const scanMinPerUnit = (totalVolCm3 / cfg.depCm3Hr) * 60;
  const cycleTimeMinPerUnit = scanMinPerUnit + recoatMinPerUnit;

  const postLaborPerUnitUSD = (cfg.postMin / 60) * 45;
  const machineCostPerUnitUSD = (cycleTimeMinPerUnit / 60) * cfg.rateHr + postLaborPerUnitUSD;
  const setupCostPerUnitUSD = (amProcess === 'additive-dmls' ? 120 : 25) / qty;

  const drivers: DfmCostDriverItem[] = [];
  if (supportVolMM3 > input.partVolumeMM3 * 0.25) {
    const supCost = partMassKg(supportVolMM3, mat) * Math.max(15, mat.stockCostPerKgUSD * cfg.matMult);
    drivers.push({
      code: 'HIGH_SUPPORT_VOLUME',
      label: `High support volume (${((supportVolMM3 / Math.max(1, input.partVolumeMM3)) * 100).toFixed(0)}% of part)`,
      impactPerUnitUSD: supCost,
      impactTotalUSD: supCost * qty,
      severity: 'warning',
      suggestion: 'Reorient part to minimize overhangs > 45° or add self-supporting chamfers.',
    });
  }

  const unitCostUSD = materialCostPerUnitUSD + machineCostPerUnitUSD + setupCostPerUnitUSD;
  return {
    process: amProcess,
    materialId: mat.id,
    quantity: qty,
    partMassKg: massKg,
    materialCostPerUnitUSD,
    machiningOrCycleCostPerUnitUSD: machineCostPerUnitUSD,
    setupCostPerUnitUSD,
    toolingCostTotalUSD: 0,
    amortizedToolingPerUnitUSD: 0,
    unitCostUSD,
    totalCostUSD: unitCostUSD * qty,
    cycleTimeMinPerUnit,
    estimatedLeadTimeDays: Math.ceil((amProcess === 'additive-dmls' ? 5 : 2) + (cycleTimeMinPerUnit * qty) / (60 * 16)),
    drivers,
  };
}

/**
 * Evaluates and compares multiple manufacturing processes for a part at `input.quantity`,
 * ranking them by unit cost and computing exact batch-quantity breakeven crossover points.
 */
export function compareManufacturingProcesses(
  input: DfmPartCostInput,
  processes?: readonly ManufacturingProcessKind[],
): ProcessComparisonResult {
  const mat = resolveMaterial(input.material);
  const list: readonly ManufacturingProcessKind[] = processes ?? (
    mat.isMetal
      ? (input.sheetMetal
          ? ['cnc-milling', 'sheet-metal', 'additive-dmls']
          : ['cnc-milling', 'additive-dmls'])
      : ['cnc-milling', 'injection-molding', 'additive-sls', 'additive-fdm']
  );

  const evalOne = (proc: ManufacturingProcessKind, qty: number): ManufacturingCostEstimate => {
    const qInput: DfmPartCostInput = { ...input, quantity: qty };
    switch (proc) {
      case 'cnc-milling': return estimateCncCost(qInput);
      case 'sheet-metal': return estimateSheetMetalCost(qInput);
      case 'injection-molding': return estimateInjectionMoldingCost(qInput);
      default: return estimateAdditiveCost(qInput, proc);
    }
  };

  const estimates = list.map(p => evalOne(p, input.quantity)).sort((a, b) => a.unitCostUSD - b.unitCostUSD);

  // Every unit-cost formula is A + B/q between these model breakpoints.
  // Search inside each monotone segment and compare across each model jump.
  // Binary searching across a jump can miss an earlier switch and reversal.
  const starts = [
    1, AM_BUILD_CAPACITY, SLS_BUILD_CAPACITY, IM_P20_START, IM_TWO_CAVITY_START,
    IM_FOUR_CAVITY_START, IM_H13_START, CROSSOVER_MAX_QUANTITY + 1,
  ];
  const crossovers: ProcessCrossoverPoint[] = [];
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const pA = list[i], pB = list[j];
      const winnerAt = (qty: number): ManufacturingProcessKind | undefined => {
        const diff = evalOne(pA, qty).unitCostUSD - evalOne(pB, qty).unitCostUSD;
        // Avoid treating floating-point noise or a tie as a change of winner.
        return diff < -1e-9 ? pA : diff > 1e-9 ? pB : undefined;
      };
      let previous: ManufacturingProcessKind | undefined;
      const record = (winner: ManufacturingProcessKind | undefined, qty: number) => {
        if (winner === undefined) return;
        if (previous !== undefined && previous !== winner) {
          crossovers.push({ lowVolumeProcess: previous, highVolumeProcess: winner, breakevenQuantity: qty });
        }
        previous = winner;
      };
      for (let k = 0; k + 1 < starts.length; k++) {
        const start = starts[k], end = starts[k + 1] - 1;
        const first = winnerAt(start);
        record(first, start);
        const last = winnerAt(end);
        if (last === undefined || last === first) continue;
        let lo = start, hi = end;
        while (hi - lo > 1) {
          const mid = Math.floor((lo + hi) / 2);
          if (winnerAt(mid) === last) hi = mid;
          else lo = mid;
        }
        record(last, hi);
      }
    }
  }

  return {
    quantity: Math.max(1, Math.floor(input.quantity)),
    recommendedProcess: estimates[0].process,
    estimates,
    crossovers,
  };
}
