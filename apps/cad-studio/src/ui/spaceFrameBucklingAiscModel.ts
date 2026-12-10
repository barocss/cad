import {
  analyzeColumnBasePlateAisc,
  analyzeEccentricColumnSecant,
  type AiscColumnBasePlateResult,
  type EccentricColumnSecantResult,
} from '@barocss/cad-cae/structural';

export interface SelectOption<T extends string> {
  readonly value: T;
  readonly label: string;
}

export interface ColumnBucklingPreset {
  readonly id: string;
  readonly label: string;
  readonly boxOuterMM: number;
  readonly boxWallMM: number;
  readonly lengthMM: number;
  readonly endConditionK: number;
  readonly eccentricityMM: number;
  readonly axialLoadKn: number;
  readonly elasticModulusMPa: number;
  readonly yieldStrengthMPa: number;
}

export interface BasePlatePreset {
  readonly id: string;
  readonly label: string;
  readonly factoredAxialLoadKn: number;
  readonly plateLengthNMm: number;
  readonly plateWidthBMm: number;
  readonly providedPlateThicknessMm: number;
  readonly columnDepthMm: number;
  readonly columnFlangeWidthMm: number;
  readonly plateFyMpa: number;
  readonly concreteFcMpa: number;
  readonly pedestalAreaFactor: number;
}

export const END_CONDITION_K_OPTIONS: readonly SelectOption<string>[] = [
  { value: '1.0', label: 'Pinned–Pinned (K = 1.0)' },
  { value: '0.7', label: 'Fixed–Pinned (K = 0.7)' },
  { value: '0.5', label: 'Fixed–Fixed (K = 0.5)' },
  { value: '2.0', label: 'Fixed–Free Cantilever (K = 2.0)' },
];

export const COLUMN_BUCKLING_PRESETS: readonly ColumnBucklingPreset[] = [
  {
    id: 'hss-100x6-3m',
    label: 'HSS 100×100×6 Steel Column (3.0 m · e=15 mm)',
    boxOuterMM: 100,
    boxWallMM: 6,
    lengthMM: 3000,
    endConditionK: 1.0,
    eccentricityMM: 15,
    axialLoadKn: 180,
    elasticModulusMPa: 200000,
    yieldStrengthMPa: 345,
  },
  {
    id: 'al-gantry-post',
    label: 'Al 6061-T6 Gantry Post 80×80×5 (2.2 m)',
    boxOuterMM: 80,
    boxWallMM: 5,
    lengthMM: 2200,
    endConditionK: 0.7,
    eccentricityMM: 12,
    axialLoadKn: 95,
    elasticModulusMPa: 68900,
    yieldStrengthMPa: 276,
  },
  {
    id: 'cantilever-mast',
    label: 'Cantilever Mast HSS 120×8 (3.5 m · K=2.0)',
    boxOuterMM: 120,
    boxWallMM: 8,
    lengthMM: 3500,
    endConditionK: 2.0,
    eccentricityMM: 20,
    axialLoadKn: 140,
    elasticModulusMPa: 200000,
    yieldStrengthMPa: 345,
  },
];

export const BASE_PLATE_PRESETS: readonly BasePlatePreset[] = [
  {
    id: 'w250-pedestal',
    label: 'W250×73 Column · 400×400×32 mm Plate (A36 / 28 MPa)',
    factoredAxialLoadKn: 1400,
    plateLengthNMm: 400,
    plateWidthBMm: 400,
    providedPlateThicknessMm: 32,
    columnDepthMm: 253,
    columnFlangeWidthMm: 254,
    plateFyMpa: 250,
    concreteFcMpa: 28,
    pedestalAreaFactor: 2.0,
  },
  {
    id: 'w310-heavy',
    label: 'W310×118 Column · 500×460×42 mm Plate (A572 / 35 MPa)',
    factoredAxialLoadKn: 2600,
    plateLengthNMm: 500,
    plateWidthBMm: 460,
    providedPlateThicknessMm: 42,
    columnDepthMm: 314,
    columnFlangeWidthMm: 307,
    plateFyMpa: 345,
    concreteFcMpa: 35,
    pedestalAreaFactor: 2.25,
  },
  {
    id: 'light-mezzanine',
    label: 'W150×37 Mezzanine · 260×260×20 mm Plate',
    factoredAxialLoadKn: 480,
    plateLengthNMm: 260,
    plateWidthBMm: 260,
    providedPlateThicknessMm: 20,
    columnDepthMm: 162,
    columnFlangeWidthMm: 154,
    plateFyMpa: 250,
    concreteFcMpa: 25,
    pedestalAreaFactor: 1.5,
  },
];

export function runEccentricColumnSecantCalc(input: {
  readonly boxOuterMM: number;
  readonly boxWallMM: number;
  readonly lengthMM: number;
  readonly endConditionK: number;
  readonly eccentricityMM: number;
  readonly axialLoadKn: number;
  readonly elasticModulusMPa: number;
  readonly yieldStrengthMPa: number;
}): EccentricColumnSecantResult {
  const b = Math.max(20, input.boxOuterMM);
  const t = Math.min(b * 0.4, Math.max(1.5, input.boxWallMM));
  const bi = b - 2 * t;
  const areaMM2 = b * b - bi * bi;
  const inertiaMM4 = (Math.pow(b, 4) - Math.pow(bi, 4)) / 12;

  return analyzeEccentricColumnSecant({
    areaMM2,
    inertiaMM4,
    extremeFiberDistanceMM: b / 2,
    lengthMM: Math.max(200, input.lengthMM),
    endConditionK: Math.max(0.5, input.endConditionK),
    eccentricityMM: Math.max(0, input.eccentricityMM),
    axialLoadN: Math.max(100, input.axialLoadKn * 1000),
    elasticModulusMPa: Math.max(10000, input.elasticModulusMPa),
    yieldStrengthMPa: Math.max(50, input.yieldStrengthMPa),
  });
}

export function runAiscBasePlateCalc(input: {
  readonly factoredAxialLoadKn: number;
  readonly plateLengthNMm: number;
  readonly plateWidthBMm: number;
  readonly providedPlateThicknessMm: number;
  readonly columnDepthMm: number;
  readonly columnFlangeWidthMm: number;
  readonly plateFyMpa: number;
  readonly concreteFcMpa: number;
  readonly pedestalAreaFactor: number;
}): AiscColumnBasePlateResult {
  const nMm = Math.max(100, input.plateLengthNMm);
  const bMm = Math.max(100, input.plateWidthBMm);
  const a1 = nMm * bMm;
  return analyzeColumnBasePlateAisc({
    factoredAxialLoadKn: Math.max(10, input.factoredAxialLoadKn),
    plateLengthNMm: nMm,
    plateWidthBMm: bMm,
    providedPlateThicknessMm: Math.max(4, input.providedPlateThicknessMm),
    columnDepthMm: Math.max(50, input.columnDepthMm),
    columnFlangeWidthMm: Math.max(50, input.columnFlangeWidthMm),
    plateFyMpa: Math.max(150, input.plateFyMpa),
    concreteFcMpa: Math.max(15, input.concreteFcMpa),
    concreteSupportAreaMm2: a1 * Math.max(1, input.pedestalAreaFactor),
  });
}
