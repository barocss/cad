// Wave 18 Item 3 (#2362): Composite Sandwich Panel (Honeycomb / Structural Foam Core)
// Flexural + Core-Shear Deflection, Face-Sheet Wrinkling, Intracellular Dimpling & Crimping Analyzer.
//
// Benchmarks CATIA / ANSYS / MIL-HDBK-23 / HexWeb Honeycomb Sandwich Design Technology / Zenkert.

import { assertAllFiniteFields, assertOwnKey } from '../internal/validation.js';

export type SandwichCoreMaterialId =
  | 'nomex-honeycomb-48'
  | 'al5052-honeycomb-72'
  | 'rohacell-pmi-75'
  | 'divinycell-pvc-h80'
  | 'balsa-endgrain-150';

export interface SandwichCoreMaterial {
  readonly id: SandwichCoreMaterialId;
  readonly name: string;
  readonly densityKgPerM3: number;
  /** Out-of-plane core compressive modulus Ec in MPa. */
  readonly coreCompressiveModulusMPa: number;
  /** Out-of-plane core shear modulus Gc in MPa. */
  readonly coreShearModulusMPa: number;
  /** Core transverse shear strength tau_cu in MPa. */
  readonly coreShearStrengthMPa: number;
  /** Core flatwise compressive crush strength in MPa. */
  readonly coreCompressiveStrengthMPa: number;
  /** Optional honeycomb cell diameter s in mm (undefined for closed-cell foam/balsa). */
  readonly honeycombCellSizeMM?: number;
}

export const SANDWICH_CORE_MATERIALS: Readonly<Record<SandwichCoreMaterialId, SandwichCoreMaterial>> = {
  'nomex-honeycomb-48': {
    id: 'nomex-honeycomb-48',
    name: 'Nomex Aramid Honeycomb (48 kg/m^3, 3.2 mm cell)',
    densityKgPerM3: 48,
    coreCompressiveModulusMPa: 138,
    coreShearModulusMPa: 45,
    coreShearStrengthMPa: 1.25,
    coreCompressiveStrengthMPa: 2.2,
    honeycombCellSizeMM: 3.2,
  },
  'al5052-honeycomb-72': {
    id: 'al5052-honeycomb-72',
    name: 'Aluminum 5052 Honeycomb (72 kg/m^3, 4.8 mm cell)',
    densityKgPerM3: 72,
    coreCompressiveModulusMPa: 1030,
    coreShearModulusMPa: 310,
    coreShearStrengthMPa: 2.35,
    coreCompressiveStrengthMPa: 4.3,
    honeycombCellSizeMM: 4.8,
  },
  'rohacell-pmi-75': {
    id: 'rohacell-pmi-75',
    name: 'Rohacell 71 IG-F PMI Structural Foam (75 kg/m^3)',
    densityKgPerM3: 75,
    coreCompressiveModulusMPa: 105,
    coreShearModulusMPa: 42,
    coreShearStrengthMPa: 1.3,
    coreCompressiveStrengthMPa: 1.7,
  },
  'divinycell-pvc-h80': {
    id: 'divinycell-pvc-h80',
    name: 'Divinycell H80 Cross-Linked PVC Foam (80 kg/m^3)',
    densityKgPerM3: 80,
    coreCompressiveModulusMPa: 90,
    coreShearModulusMPa: 31,
    coreShearStrengthMPa: 1.15,
    coreCompressiveStrengthMPa: 1.4,
  },
  'balsa-endgrain-150': {
    id: 'balsa-endgrain-150',
    name: 'End-Grain Structural Balsa Core (150 kg/m^3)',
    densityKgPerM3: 150,
    coreCompressiveModulusMPa: 2800,
    coreShearModulusMPa: 160,
    coreShearStrengthMPa: 2.6,
    coreCompressiveStrengthMPa: 12.0,
  },
};

export type SandwichLoadingKind = '3-point' | '4-point-quarter' | 'uniform' | 'cantilever-tip';

export interface SandwichPanelBendingSpec {
  /** Supported beam/panel span L in mm. */
  readonly spanMM: number;
  /** Panel width b in mm. */
  readonly widthMM: number;
  /** Single face-sheet thickness t_f in mm (symmetric top & bottom skins). */
  readonly faceThicknessMM: number;
  /** Core thickness c in mm. */
  readonly coreThicknessMM: number;
  /** Face-sheet in-plane elastic modulus Ef in MPa (e.g. 70000 Al or 65000 quasi-iso CFRP). */
  readonly faceElasticModulusMPa: number;
  /** Face-sheet yield or compressive/tensile ultimate strength Sf in MPa. */
  readonly faceStrengthMPa: number;
  /** Face-sheet Poisson's ratio (default: 0.30). */
  readonly facePoissonsRatio?: number;
  /** Optional face-sheet density in kg/m^3 for areal weight calculation (default: 1550 CFRP). */
  readonly faceDensityKgPerM3?: number;
  readonly core: SandwichCoreMaterialId | SandwichCoreMaterial;
  readonly loading: SandwichLoadingKind;
  /** Total applied transverse load P in Newtons. */
  readonly totalLoadN: number;
}

export interface SandwichPanelBendingResult {
  readonly coreName: string;
  /** Total panel thickness h = c + 2*t_f in mm. */
  readonly totalThicknessMM: number;
  /** Panel areal mass density in kg/m^2. */
  readonly arealWeightKgPerM2: number;
  /** Flexural rigidity D (N*mm^2) and core transverse shear stiffness U (N). */
  readonly flexuralRigidityDNmm2: number;
  readonly coreShearStiffnessUN: number;
  /** Flexural stiffness gain over a monolithic solid sheet of identical face thickness 2*t_f. */
  readonly stiffnessGainVsMonolithicFaces: number;
  /** Peak bending moment M_max (N*mm) and peak transverse shear force V_max (N). */
  readonly maxBendingMomentNmm: number;
  readonly maxShearForceN: number;
  /** Bending deflection, core shear deflection, total deflection (mm), and shear deflection share (%). */
  readonly bendingDeflectionMM: number;
  readonly shearDeflectionMM: number;
  readonly totalDeflectionMM: number;
  readonly shearDeflectionPercent: number;
  /** Peak face-sheet membrane stress (MPa) and core transverse shear stress (MPa). */
  readonly faceSheetStressMPa: number;
  readonly coreShearStressMPa: number;
  /** Local instability critical face stresses (MPa): Hoff wrinkling, dimpling, and core crimping. */
  readonly faceWrinklingCriticalStressMPa: number;
  readonly intracellularDimplingCriticalStressMPa: number;
  readonly shearCrimpingCriticalStressMPa: number;
  /** Safety factors for all failure modes + governing mode. */
  readonly faceStrengthSafetyFactor: number;
  readonly coreShearSafetyFactor: number;
  readonly faceWrinklingSafetyFactor: number;
  readonly dimplingSafetyFactor: number;
  readonly shearCrimpingSafetyFactor: number;
  readonly governingSafetyFactor: number;
  readonly governingFailureMode:
    | 'face-strength'
    | 'core-shear'
    | 'face-wrinkling'
    | 'intracellular-dimpling'
    | 'shear-crimping';
}

/**
 * Evaluates a symmetric composite sandwich panel under bending and transverse shear per
 * Allen / Zenkert / MIL-HDBK-23 / HexWeb, checking all 5 failure modes.
 */
export function analyzeSandwichPanelBending(
  spec: SandwichPanelBendingSpec,
): SandwichPanelBendingResult {
  assertAllFiniteFields(spec, 'analyzeSandwichPanelBending');
  const core =
    typeof spec.core === 'string'
      ? assertOwnKey(SANDWICH_CORE_MATERIALS, spec.core, 'core')
      : spec.core;
  const L = spec.spanMM;
  const b = spec.widthMM;
  const tf = spec.faceThicknessMM;
  const c = spec.coreThicknessMM;
  const Ef = spec.faceElasticModulusMPa;
  const Sf = spec.faceStrengthMPa;
  const nuF = spec.facePoissonsRatio ?? 0.30;
  const rhoF = spec.faceDensityKgPerM3 ?? 1550;
  const P = Math.abs(spec.totalLoadN);

  if (!(L > 0) || !(b > 0) || !(tf > 0) || !(c > 0) || !(Ef > 0) || !(Sf > 0)) {
    throw new Error('SandwichPanelBendingSpec requires strictly positive span, width, thicknesses, modulus, and strength.');
  }

  const d = c + tf; // distance between face-sheet centroids
  const totalThicknessMM = c + 2 * tf;
  const arealWeightKgPerM2 = (2 * tf * rhoF + c * core.densityKgPerM3) / 1000;

  // Exact Allen flexural rigidity D and core shear stiffness U
  const D =
    (Ef * b * Math.pow(tf, 3)) / 6 +
    (Ef * b * tf * d * d) / 2 +
    (core.coreCompressiveModulusMPa * b * Math.pow(c, 3)) / 12;
  const U = (core.coreShearModulusMPa * b * d * d) / c;

  // Monolithic solid sheet of thickness 2*tf (same face mass, zero core)
  const dMono = (Ef * b * Math.pow(2 * tf, 3)) / 12;
  const stiffnessGainVsMonolithicFaces = D / dMono;

  let mMax: number;
  let vMax: number;
  let wBend: number;
  let wShear: number;

  if (spec.loading === '3-point') {
    mMax = (P * L) / 4;
    vMax = P / 2;
    wBend = (P * Math.pow(L, 3)) / (48 * D);
    wShear = (P * L) / (4 * U);
  } else if (spec.loading === '4-point-quarter') {
    mMax = (P * L) / 8;
    vMax = P / 2;
    wBend = (11 * P * Math.pow(L, 3)) / (768 * D);
    wShear = (P * L) / (8 * U);
  } else if (spec.loading === 'uniform') {
    mMax = (P * L) / 8;
    vMax = P / 2;
    wBend = (5 * P * Math.pow(L, 3)) / (384 * D);
    wShear = (P * L) / (8 * U);
  } else {
    // cantilever-tip
    mMax = P * L;
    vMax = P;
    wBend = (P * Math.pow(L, 3)) / (3 * D);
    wShear = (P * L) / U;
  }

  const totalDeflectionMM = wBend + wShear;
  const shearDeflectionPercent = totalDeflectionMM > 1e-15 ? (wShear / totalDeflectionMM) * 100 : 0;

  const faceStress = mMax / (b * tf * d);
  const coreShear = vMax / (b * d);

  // Local instability critical face stresses (MIL-HDBK-23 / HexWeb)
  const sigmaWrinkle = 0.5 * Math.cbrt(Ef * core.coreCompressiveModulusMPa * core.coreShearModulusMPa);
  const sigmaDimple = core.honeycombCellSizeMM && core.honeycombCellSizeMM > 0
    ? ((2 * Ef) / (1 - nuF * nuF)) * Math.pow(tf / core.honeycombCellSizeMM, 2)
    : Infinity;
  const sigmaCrimp = (c * core.coreShearModulusMPa) / (2 * tf);

  const sfFace = faceStress > 1e-12 ? Sf / faceStress : Infinity;
  const sfCoreShear = coreShear > 1e-12 ? core.coreShearStrengthMPa / coreShear : Infinity;
  const sfWrinkle = faceStress > 1e-12 ? sigmaWrinkle / faceStress : Infinity;
  const sfDimple = faceStress > 1e-12 && Number.isFinite(sigmaDimple) ? sigmaDimple / faceStress : Infinity;
  const sfCrimp = faceStress > 1e-12 ? sigmaCrimp / faceStress : Infinity;

  const modes: ReadonlyArray<readonly [SandwichPanelBendingResult['governingFailureMode'], number]> = [
    ['face-strength', sfFace],
    ['core-shear', sfCoreShear],
    ['face-wrinkling', sfWrinkle],
    ['intracellular-dimpling', sfDimple],
    ['shear-crimping', sfCrimp],
  ];
  let govMode = modes[0][0];
  let govSF = modes[0][1];
  for (let i = 1; i < modes.length; i++) {
    if (modes[i][1] < govSF) {
      govSF = modes[i][1];
      govMode = modes[i][0];
    }
  }

  return {
    coreName: core.name,
    totalThicknessMM,
    arealWeightKgPerM2,
    flexuralRigidityDNmm2: D,
    coreShearStiffnessUN: U,
    stiffnessGainVsMonolithicFaces,
    maxBendingMomentNmm: mMax,
    maxShearForceN: vMax,
    bendingDeflectionMM: wBend,
    shearDeflectionMM: wShear,
    totalDeflectionMM,
    shearDeflectionPercent,
    faceSheetStressMPa: faceStress,
    coreShearStressMPa: coreShear,
    faceWrinklingCriticalStressMPa: sigmaWrinkle,
    intracellularDimplingCriticalStressMPa: sigmaDimple,
    shearCrimpingCriticalStressMPa: sigmaCrimp,
    faceStrengthSafetyFactor: sfFace,
    coreShearSafetyFactor: sfCoreShear,
    faceWrinklingSafetyFactor: sfWrinkle,
    dimplingSafetyFactor: sfDimple,
    shearCrimpingSafetyFactor: sfCrimp,
    governingSafetyFactor: govSF,
    governingFailureMode: govMode,
  };
}
