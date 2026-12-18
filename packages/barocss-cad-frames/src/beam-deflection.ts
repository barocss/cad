export type BeamSupportCase =
  | 'cantilever-end-load'
  | 'simply-supported-center-load'
  | 'simply-supported-uniform'
  | 'fixed-fixed-uniform';

export interface BeamDeflectionInput {
  /** Structural support and loading boundary condition. */
  supportCase: BeamSupportCase;
  /** Beam span length L in millimetres (must be > 0). */
  lengthMm: number;
  /** Young's modulus E in MPa (N/mm^2, must be > 0). */
  youngsModulusMPa: number;
  /** Second moment of area I in mm^4 (must be > 0). */
  momentOfInertiaMm4: number;
  /** Applied point load P or total uniform load W = w * L in Newtons (must be > 0). */
  loadN: number;
  /** Optional elastic section modulus S in mm^3 to compute peak bending stress. */
  sectionModulusMm3?: number;
}

export interface BeamDeflectionResult {
  /** Maximum elastic transverse deflection in millimetres. */
  maxDeflectionMm: number;
  /** Peak bending moment magnitude in N·mm. */
  maxBendingMomentNmm: number;
  /** Peak bending stress M_max / S in MPa, or null if sectionModulusMm3 was omitted. */
  maxBendingStressMPa: number | null;
  /** Maximum end or tip elastic rotation magnitude in radians. */
  maxSlopeRad: number;
}

const SUPPORT_CASES = new Set<BeamSupportCase>([
  'cantilever-end-load',
  'simply-supported-center-load',
  'simply-supported-uniform',
  'fixed-fixed-uniform',
]);

function assertFinitePositive(name: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a finite number > 0, received ${value}`);
  }
}

/**
 * Computes closed-form Euler-Bernoulli maximum deflection, peak bending moment,
 * maximum slope, and optional peak bending stress for standard single-span beams.
 */
export function computeBeamDeflection(input: BeamDeflectionInput): BeamDeflectionResult {
  if (!SUPPORT_CASES.has(input.supportCase)) {
    throw new RangeError(`Unsupported beam supportCase: ${String(input.supportCase)}`);
  }
  assertFinitePositive('lengthMm', input.lengthMm);
  assertFinitePositive('youngsModulusMPa', input.youngsModulusMPa);
  assertFinitePositive('momentOfInertiaMm4', input.momentOfInertiaMm4);
  assertFinitePositive('loadN', input.loadN);

  const L = input.lengthMm;
  const W = input.loadN;
  const EI = input.youngsModulusMPa * input.momentOfInertiaMm4;

  let maxDeflectionMm: number;
  let maxBendingMomentNmm: number;
  let maxSlopeRad: number;

  switch (input.supportCase) {
    case 'cantilever-end-load':
      maxDeflectionMm = (W * L ** 3) / (3 * EI);
      maxBendingMomentNmm = W * L;
      maxSlopeRad = (W * L ** 2) / (2 * EI);
      break;
    case 'simply-supported-center-load':
      maxDeflectionMm = (W * L ** 3) / (48 * EI);
      maxBendingMomentNmm = (W * L) / 4;
      maxSlopeRad = (W * L ** 2) / (16 * EI);
      break;
    case 'simply-supported-uniform':
      maxDeflectionMm = (5 * W * L ** 3) / (384 * EI);
      maxBendingMomentNmm = (W * L) / 8;
      maxSlopeRad = (W * L ** 2) / (24 * EI);
      break;
    case 'fixed-fixed-uniform':
      maxDeflectionMm = (W * L ** 3) / (384 * EI);
      maxBendingMomentNmm = (W * L) / 12;
      maxSlopeRad = 0;
      break;
  }

  let maxBendingStressMPa: number | null = null;
  if (input.sectionModulusMm3 !== undefined) {
    assertFinitePositive('sectionModulusMm3', input.sectionModulusMm3);
    maxBendingStressMPa = maxBendingMomentNmm / input.sectionModulusMm3;
  }

  return {
    maxDeflectionMm,
    maxBendingMomentNmm,
    maxBendingStressMPa,
    maxSlopeRad,
  };
}
