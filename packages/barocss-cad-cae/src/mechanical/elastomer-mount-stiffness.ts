// #2394 Wave 23 Item 4: Bonded Elastomer Vibration Mount & Rubber Bushing Stiffness (Gent-Lindley)

import { assertAllFiniteFields, assertFinite, assertPositive } from '../internal/validation.js';

export interface ElastomerModuliResult {
  readonly shoreA: number;
  readonly youngsModulusMpa: number;
  readonly shearModulusMpa: number;
  readonly bulkModulusMpa: number;
  readonly lindleyFactorK: number;
}

export type ElastomerPadGeometry =
  | { readonly shape: 'circular'; readonly diameterMm: number }
  | { readonly shape: 'rectangular'; readonly lengthMm: number; readonly widthMm: number }
  | { readonly shape: 'annular'; readonly outerDiameterMm: number; readonly innerDiameterMm: number };

export interface BondedElastomerPadInput {
  readonly geometry: ElastomerPadGeometry;
  /** Thickness of a single rubber layer between bonded metal plates in mm. */
  readonly layerThicknessMm: number;
  /** Number of identical rubber layers interleaved with rigid metal shims (default 1). */
  readonly layerCount?: number;
  /** Shore A durometer hardness (30..85; used if shearModulusMpa not explicitly overridden). */
  readonly shoreA?: number;
  /** Optional explicit shear modulus G in MPa. */
  readonly shearModulusMpa?: number;
  /** Bulk modulus K in MPa (default 2000 MPa for natural/nitrile rubber). */
  readonly bulkModulusMpa?: number;
  /** Optional static compressive axial load in N for deflection, strain, and natural frequency. */
  readonly staticAxialLoadN?: number;
  /** Optional static shear load in N. */
  readonly staticShearLoadN?: number;
}

export interface BondedElastomerPadResult {
  readonly loadedAreaMm2: number;
  readonly shapeFactorS: number;
  readonly youngsModulusMpa: number;
  readonly shearModulusMpa: number;
  readonly apparentCompressionModulusMpa: number;
  readonly compressionStiffnessNPerMm: number;
  readonly shearStiffnessNPerMm: number;
  readonly compressionToShearRatio: number;
  readonly axialDeflectionMm: number | null;
  readonly axialStrainPercent: number | null;
  readonly axialNaturalFreqHz: number | null;
  readonly shearDeflectionMm: number | null;
  readonly shearStrainPercent: number | null;
  readonly staticStrainSafe: boolean;
}

export interface RubberBushingInput {
  /** Inner bonded steel sleeve outer radius r_i in mm. */
  readonly innerRadiusMm: number;
  /** Outer bonded steel housing inner radius r_o in mm (> innerRadiusMm). */
  readonly outerRadiusMm: number;
  /** Axial bonded elastomer length L in mm. */
  readonly lengthMm: number;
  /** Shore A durometer hardness (default 60). */
  readonly shoreA?: number;
  /** Optional explicit shear modulus G in MPa. */
  readonly shearModulusMpa?: number;
}

export interface RubberBushingResult {
  readonly radiusRatio: number;
  readonly shearModulusMpa: number;
  readonly torsionalStiffnessNmPerRad: number;
  readonly torsionalStiffnessNmPerDeg: number;
  readonly axialStiffnessNPerMm: number;
  readonly radialStiffnessNPerMm: number;
  readonly radialToAxialRatio: number;
}

/**
 * Converts Shore A durometer hardness (30..85) to Young's modulus E0, shear modulus G,
 * bulk modulus K, and Lindley empirical compression factor k per Gent (1958) & Lindley.
 */
export function shoreAToElastomerModuli(
  shoreA: number,
  bulkModulusMpa = 2000,
): ElastomerModuliResult {
  assertFinite(shoreA, 'shoreA');
  assertPositive(bulkModulusMpa, 'bulkModulusMpa');
  if (shoreA < 20 || shoreA > 90) {
    throw new Error('shoreA must be within [20, 90].');
  }
  // Gent (1958) empirical relation: E0 [MPa] = 0.0981 * (56 + 7.62336 * S) / (0.137505 * (254 - 2.54 * S))
  const e0 = (0.0981 * (56 + 7.62336 * shoreA)) / (0.137505 * (254 - 2.54 * shoreA));
  const g = e0 / 3;
  // Lindley empirical hardness factor k (0.85 @ 40A -> 0.55 @ 75A, clamped [0.5, 0.9])
  const k = Math.max(0.5, Math.min(0.9, 0.85 - ((shoreA - 40) / 35) * 0.3));
  return {
    shoreA,
    youngsModulusMpa: e0,
    shearModulusMpa: g,
    bulkModulusMpa,
    lindleyFactorK: k,
  };
}

/**
 * Analyzes a bonded elastomer vibration-isolation pad (single or shim-laminated layers)
 * using the Gent-Lindley shape factor S with bulk compressibility correction.
 */
export function analyzeBondedElastomerPad(
  input: BondedElastomerPadInput,
): BondedElastomerPadResult {
  assertAllFiniteFields(input, 'analyzeBondedElastomerPad');
  if (input.layerThicknessMm <= 0) {
    throw new Error('layerThicknessMm must be positive.');
  }
  const nLayers = Math.max(1, Math.round(input.layerCount ?? 1));
  const t = input.layerThicknessMm;

  let loadedAreaMm2: number;
  let bulgeAreaMm2: number;
  if (input.geometry.shape === 'circular') {
    const d = input.geometry.diameterMm;
    if (d <= 0) throw new Error('diameterMm must be positive.');
    loadedAreaMm2 = (Math.PI * d * d) / 4;
    bulgeAreaMm2 = Math.PI * d * t;
  } else if (input.geometry.shape === 'rectangular') {
    const { lengthMm: l, widthMm: w } = input.geometry;
    if (l <= 0 || w <= 0) throw new Error('lengthMm and widthMm must be positive.');
    loadedAreaMm2 = l * w;
    bulgeAreaMm2 = 2 * (l + w) * t;
  } else {
    const { outerDiameterMm: dOut, innerDiameterMm: dIn } = input.geometry;
    if (dOut <= dIn || dIn <= 0) {
      throw new Error('Require outerDiameterMm > innerDiameterMm > 0.');
    }
    loadedAreaMm2 = (Math.PI * (dOut * dOut - dIn * dIn)) / 4;
    bulgeAreaMm2 = Math.PI * (dOut + dIn) * t;
  }

  const shapeFactorS = loadedAreaMm2 / bulgeAreaMm2;
  const bulkK = input.bulkModulusMpa ?? 2000;
  const shoreA = input.shoreA ?? 55;
  const baseMod = shoreAToElastomerModuli(shoreA, bulkK);
  const shearModulusMpa = input.shearModulusMpa ?? baseMod.shearModulusMpa;
  const youngsModulusMpa = shearModulusMpa * 3;
  const kLindley = baseMod.lindleyFactorK;

  // Gent-Lindley apparent compression modulus with bulk compressibility
  const ecIncompressible = youngsModulusMpa * (1 + 2 * kLindley * shapeFactorS * shapeFactorS);
  const apparentCompressionModulusMpa = 1 / (1 / ecIncompressible + 1 / bulkK);

  const totalRubberThicknessMm = nLayers * t;
  // MPa * mm^2 / mm = N/mm
  const compressionStiffnessNPerMm =
    (apparentCompressionModulusMpa * loadedAreaMm2) / totalRubberThicknessMm;
  const shearStiffnessNPerMm = (shearModulusMpa * loadedAreaMm2) / totalRubberThicknessMm;

  let axialDeflectionMm: number | null = null;
  let axialStrainPercent: number | null = null;
  let axialNaturalFreqHz: number | null = null;
  if (input.staticAxialLoadN !== undefined && input.staticAxialLoadN > 0) {
    axialDeflectionMm = input.staticAxialLoadN / compressionStiffnessNPerMm;
    axialStrainPercent = (axialDeflectionMm / totalRubberThicknessMm) * 100;
    // f_n = (1/(2*pi)) * sqrt(g / delta_static_m)
    axialNaturalFreqHz = (1 / (2 * Math.PI)) * Math.sqrt(9.80665 / (axialDeflectionMm * 1e-3));
  }

  let shearDeflectionMm: number | null = null;
  let shearStrainPercent: number | null = null;
  if (input.staticShearLoadN !== undefined && input.staticShearLoadN > 0) {
    shearDeflectionMm = input.staticShearLoadN / shearStiffnessNPerMm;
    shearStrainPercent = (shearDeflectionMm / totalRubberThicknessMm) * 100;
  }

  const staticStrainSafe =
    (axialStrainPercent === null || axialStrainPercent <= 15) &&
    (shearStrainPercent === null || shearStrainPercent <= 50);

  return {
    loadedAreaMm2,
    shapeFactorS,
    youngsModulusMpa,
    shearModulusMpa,
    apparentCompressionModulusMpa,
    compressionStiffnessNPerMm,
    shearStiffnessNPerMm,
    compressionToShearRatio: compressionStiffnessNPerMm / shearStiffnessNPerMm,
    axialDeflectionMm,
    axialStrainPercent,
    axialNaturalFreqHz,
    shearDeflectionMm,
    shearStrainPercent,
    staticStrainSafe,
  };
}

/**
 * Computes torsional, axial-shear, and radial stiffness of a bonded cylindrical rubber sleeve bushing
 * using exact Lindley / Adkins-Gent elasticity equations.
 */
export function analyzeRubberBushingStiffness(
  input: RubberBushingInput,
): RubberBushingResult {
  assertAllFiniteFields(input, 'analyzeRubberBushingStiffness');
  const ri = input.innerRadiusMm;
  const ro = input.outerRadiusMm;
  const L = input.lengthMm;
  if (ro <= ri || ri <= 0 || L <= 0) {
    throw new Error('Require outerRadiusMm > innerRadiusMm > 0 and lengthMm > 0.');
  }
  const g =
    input.shearModulusMpa ?? shoreAToElastomerModuli(input.shoreA ?? 60).shearModulusMpa;
  const lambda = ro / ri;
  const lnLambda = Math.log(lambda);

  // Torsional stiffness: K_theta = 4*pi*G*L / (1/ri^2 - 1/ro^2) [N*mm/rad -> /1000 for N*m/rad]
  const torsionalStiffnessNmmPerRad =
    (4 * Math.PI * g * L) / (1 / (ri * ri) - 1 / (ro * ro));
  const torsionalStiffnessNmPerRad = torsionalStiffnessNmmPerRad / 1000;
  const torsionalStiffnessNmPerDeg = (torsionalStiffnessNmPerRad * Math.PI) / 180;

  // Axial shear stiffness: K_a = 2*pi*G*L / ln(ro/ri) [N/mm]
  const axialStiffnessNPerMm = (2 * Math.PI * g * L) / lnLambda;

  // Adkins-Gent (1954) radial stiffness with finite-length axial-bulge correction
  const denomInf = lnLambda - (lambda * lambda - 1) / (lambda * lambda + 1);
  const kRadialInf = (4 * Math.PI * g * L) / Math.max(1e-9, denomInf);
  const radialWall = ro - ri;
  const endEffectFactor = 1 / (1 + 2.5 * Math.pow(radialWall / L, 2));
  const radialStiffnessNPerMm = kRadialInf * endEffectFactor;

  return {
    radiusRatio: lambda,
    shearModulusMpa: g,
    torsionalStiffnessNmPerRad,
    torsionalStiffnessNmPerDeg,
    axialStiffnessNPerMm,
    radialStiffnessNPerMm,
    radialToAxialRatio: radialStiffnessNPerMm / axialStiffnessNPerMm,
  };
}
