export type LatticeTopology =
  | 'gyroid'
  | 'schwarz-p'
  | 'diamond'
  | 'bcc-strut'
  | 'octet-truss';

export interface GibsonAshbyCoefficients {
  readonly cModulus: number;
  readonly nModulus: number;
  readonly cStrength: number;
  readonly nStrength: number;
}

/**
 * Representative Gibson-Ashby power-law scaling coefficients for cellular lattice topologies.
 */
export const GIBSON_ASHBY_MODELS: Readonly<Record<LatticeTopology, GibsonAshbyCoefficients>> =
  Object.freeze({
    gyroid: Object.freeze({ cModulus: 0.72, nModulus: 1.5, cStrength: 0.56, nStrength: 1.35 }),
    'schwarz-p': Object.freeze({ cModulus: 0.68, nModulus: 1.6, cStrength: 0.52, nStrength: 1.4 }),
    diamond: Object.freeze({ cModulus: 0.78, nModulus: 1.45, cStrength: 0.6, nStrength: 1.3 }),
    'bcc-strut': Object.freeze({ cModulus: 0.45, nModulus: 2.0, cStrength: 0.3, nStrength: 1.5 }),
    'octet-truss': Object.freeze({ cModulus: 0.65, nModulus: 1.0, cStrength: 0.45, nStrength: 1.0 }),
  });

const MM3_TO_M3 = 1e-9;

function assertFinitePositive(name: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a finite number > 0, received ${value}`);
  }
}

function assertRelativeDensity(relativeDensity: number): void {
  if (!Number.isFinite(relativeDensity) || relativeDensity <= 0 || relativeDensity > 1) {
    throw new RangeError(
      `relativeDensity must be a finite number in (0, 1], received ${relativeDensity}`,
    );
  }
}

function getModel(topology: LatticeTopology): GibsonAshbyCoefficients {
  if (!Object.prototype.hasOwnProperty.call(GIBSON_ASHBY_MODELS, topology)) {
    throw new RangeError(`Unsupported lattice topology: ${String(topology)}`);
  }
  return GIBSON_ASHBY_MODELS[topology];
}

/**
 * Computes lattice relative density (volume fraction) solidVolumeMm3 / envelopeVolumeMm3.
 */
export function computeRelativeDensity(
  solidVolumeMm3: number,
  envelopeVolumeMm3: number,
): number {
  if (!Number.isFinite(solidVolumeMm3) || solidVolumeMm3 < 0) {
    throw new RangeError(`solidVolumeMm3 must be a finite number >= 0, received ${solidVolumeMm3}`);
  }
  assertFinitePositive('envelopeVolumeMm3', envelopeVolumeMm3);
  if (solidVolumeMm3 > envelopeVolumeMm3) {
    throw new RangeError(
      `solidVolumeMm3 (${solidVolumeMm3}) cannot exceed envelopeVolumeMm3 (${envelopeVolumeMm3})`,
    );
  }
  return solidVolumeMm3 / envelopeVolumeMm3;
}

/**
 * Estimates effective Young's modulus (MPa) via Gibson-Ashby scaling: E* = Es * C * rho_rel^n.
 */
export function estimateEffectiveModulusMPa(
  baseModulusMPa: number,
  relativeDensity: number,
  topology: LatticeTopology,
): number {
  assertFinitePositive('baseModulusMPa', baseModulusMPa);
  assertRelativeDensity(relativeDensity);
  const { cModulus, nModulus } = getModel(topology);
  return baseModulusMPa * cModulus * relativeDensity ** nModulus;
}

/**
 * Estimates effective yield strength (MPa) via Gibson-Ashby scaling: sigma* = sigma_s * C * rho_rel^n.
 */
export function estimateEffectiveYieldStrengthMPa(
  baseYieldStrengthMPa: number,
  relativeDensity: number,
  topology: LatticeTopology,
): number {
  assertFinitePositive('baseYieldStrengthMPa', baseYieldStrengthMPa);
  assertRelativeDensity(relativeDensity);
  const { cStrength, nStrength } = getModel(topology);
  return baseYieldStrengthMPa * cStrength * relativeDensity ** nStrength;
}

/**
 * Computes effective lattice part mass (kg) from envelope volume (mm^3), solid density (kg/m^3),
 * and relative density fraction.
 */
export function computeEffectiveMassKg(
  envelopeVolumeMm3: number,
  baseDensityKgPerM3: number,
  relativeDensity: number,
): number {
  assertFinitePositive('envelopeVolumeMm3', envelopeVolumeMm3);
  assertFinitePositive('baseDensityKgPerM3', baseDensityKgPerM3);
  assertRelativeDensity(relativeDensity);
  return envelopeVolumeMm3 * MM3_TO_M3 * baseDensityKgPerM3 * relativeDensity;
}
