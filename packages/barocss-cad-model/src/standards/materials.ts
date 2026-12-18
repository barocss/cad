export type EngineeringMaterialId =
  | 'al-6061-t6'
  | 'al-7075-t6'
  | 'steel-1018'
  | 'steel-4140'
  | 'ss-304'
  | 'ss-316l'
  | 'ti-6al-4v'
  | 'brass-c360'
  | 'copper-c110'
  | 'abs'
  | 'nylon-pa6'
  | 'pom-acetal';

export interface EngineeringMaterialSpec {
  readonly id: EngineeringMaterialId;
  readonly name: string;
  readonly densityKgPerM3: number;
  readonly youngsModulusMPa: number;
  readonly yieldStrengthMPa: number;
  readonly poissonRatio: number;
}

const MM3_TO_M3 = 1e-9;

/**
 * Representative room-temperature engineering material constants for mass and quick sizing checks.
 */
export const ENGINEERING_MATERIALS: Readonly<Record<EngineeringMaterialId, EngineeringMaterialSpec>> =
  Object.freeze({
    'al-6061-t6': Object.freeze({
      id: 'al-6061-t6',
      name: 'Aluminum 6061-T6',
      densityKgPerM3: 2700,
      youngsModulusMPa: 68_900,
      yieldStrengthMPa: 276,
      poissonRatio: 0.33,
    }),
    'al-7075-t6': Object.freeze({
      id: 'al-7075-t6',
      name: 'Aluminum 7075-T6',
      densityKgPerM3: 2810,
      youngsModulusMPa: 71_700,
      yieldStrengthMPa: 503,
      poissonRatio: 0.33,
    }),
    'steel-1018': Object.freeze({
      id: 'steel-1018',
      name: 'Carbon Steel AISI 1018',
      densityKgPerM3: 7870,
      youngsModulusMPa: 205_000,
      yieldStrengthMPa: 370,
      poissonRatio: 0.29,
    }),
    'steel-4140': Object.freeze({
      id: 'steel-4140',
      name: 'Alloy Steel AISI 4140',
      densityKgPerM3: 7850,
      youngsModulusMPa: 205_000,
      yieldStrengthMPa: 415,
      poissonRatio: 0.29,
    }),
    'ss-304': Object.freeze({
      id: 'ss-304',
      name: 'Stainless Steel 304',
      densityKgPerM3: 8000,
      youngsModulusMPa: 193_000,
      yieldStrengthMPa: 215,
      poissonRatio: 0.29,
    }),
    'ss-316l': Object.freeze({
      id: 'ss-316l',
      name: 'Stainless Steel 316L',
      densityKgPerM3: 8000,
      youngsModulusMPa: 193_000,
      yieldStrengthMPa: 170,
      poissonRatio: 0.3,
    }),
    'ti-6al-4v': Object.freeze({
      id: 'ti-6al-4v',
      name: 'Titanium Ti-6Al-4V (Grade 5)',
      densityKgPerM3: 4430,
      youngsModulusMPa: 113_800,
      yieldStrengthMPa: 880,
      poissonRatio: 0.342,
    }),
    'brass-c360': Object.freeze({
      id: 'brass-c360',
      name: 'Free-Cutting Brass C36000',
      densityKgPerM3: 8490,
      youngsModulusMPa: 97_000,
      yieldStrengthMPa: 310,
      poissonRatio: 0.31,
    }),
    'copper-c110': Object.freeze({
      id: 'copper-c110',
      name: 'Electrolytic Tough Pitch Copper C11000',
      densityKgPerM3: 8890,
      youngsModulusMPa: 115_000,
      yieldStrengthMPa: 200,
      poissonRatio: 0.33,
    }),
    abs: Object.freeze({
      id: 'abs',
      name: 'ABS Polymer',
      densityKgPerM3: 1050,
      youngsModulusMPa: 2200,
      yieldStrengthMPa: 40,
      poissonRatio: 0.35,
    }),
    'nylon-pa6': Object.freeze({
      id: 'nylon-pa6',
      name: 'Nylon PA6',
      densityKgPerM3: 1140,
      youngsModulusMPa: 2800,
      yieldStrengthMPa: 70,
      poissonRatio: 0.39,
    }),
    'pom-acetal': Object.freeze({
      id: 'pom-acetal',
      name: 'POM Acetal (Copolymer)',
      densityKgPerM3: 1410,
      youngsModulusMPa: 2900,
      yieldStrengthMPa: 65,
      poissonRatio: 0.35,
    }),
  });

/**
 * Retrieves an engineering material specification by identifier.
 */
export function getMaterialSpec(id: EngineeringMaterialId): EngineeringMaterialSpec {
  if (!Object.prototype.hasOwnProperty.call(ENGINEERING_MATERIALS, id)) {
    throw new RangeError(`Unknown engineering material id: ${String(id)}`);
  }
  return ENGINEERING_MATERIALS[id];
}

/**
 * Computes part mass in kilograms from volume in mm^3 and a material ID or custom density (kg/m^3).
 */
export function computeMassFromVolumeMm3(
  volumeMm3: number,
  materialOrDensityKgPerM3: EngineeringMaterialId | number,
): number {
  if (!Number.isFinite(volumeMm3) || volumeMm3 < 0) {
    throw new RangeError(`volumeMm3 must be a finite number >= 0, received ${volumeMm3}`);
  }
  const density =
    typeof materialOrDensityKgPerM3 === 'number'
      ? materialOrDensityKgPerM3
      : getMaterialSpec(materialOrDensityKgPerM3).densityKgPerM3;
  if (!Number.isFinite(density) || density <= 0) {
    throw new RangeError(`densityKgPerM3 must be a finite number > 0, received ${density}`);
  }
  return volumeMm3 * MM3_TO_M3 * density;
}
