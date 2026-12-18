export type ColumnEndCondition =
  | 'pinned-pinned'
  | 'fixed-free'
  | 'fixed-pinned'
  | 'fixed-fixed';

export interface EulerBucklingInput {
  /** Young's modulus E in MPa (N/mm^2, must be > 0). */
  youngsModulusMPa: number;
  /** Minimum second moment of area I_min in mm^4 (must be > 0). */
  momentOfInertiaMm4: number;
  /** Unsupported column length L in millimetres (must be > 0). */
  lengthMm: number;
  /** End-restraint boundary condition (default `'pinned-pinned'`). */
  endCondition?: ColumnEndCondition;
  /** Optional cross-sectional area A in mm^2 to compute critical stress and slenderness. */
  areaMm2?: number;
}

export interface EulerBucklingResult {
  /** Theoretical effective length factor K. */
  effectiveLengthFactor: number;
  /** Effective buckling length K * L in millimetres. */
  effectiveLengthMm: number;
  /** Euler critical buckling load P_cr in Newtons. */
  criticalLoadN: number;
  /** Critical buckling stress P_cr / A in MPa, or null if areaMm2 was omitted. */
  criticalStressMPa: number | null;
  /** Slenderness ratio (K * L) / r, or null if areaMm2 was omitted. */
  slendernessRatio: number | null;
}

/**
 * Standard theoretical Euler effective length factors (K).
 */
export const EFFECTIVE_LENGTH_FACTORS: Readonly<Record<ColumnEndCondition, number>> =
  Object.freeze({
    'pinned-pinned': 1.0,
    'fixed-free': 2.0,
    'fixed-pinned': 0.7,
    'fixed-fixed': 0.5,
  });

function assertFinitePositive(name: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a finite number > 0, received ${value}`);
  }
}

/**
 * Computes the column slenderness ratio lambda = effectiveLengthMm / radiusOfGyrationMm.
 */
export function computeSlendernessRatio(
  effectiveLengthMm: number,
  radiusOfGyrationMm: number,
): number {
  assertFinitePositive('effectiveLengthMm', effectiveLengthMm);
  assertFinitePositive('radiusOfGyrationMm', radiusOfGyrationMm);
  return effectiveLengthMm / radiusOfGyrationMm;
}

/**
 * Computes Euler elastic critical buckling load and optional critical stress / slenderness ratio:
 *   P_cr = (pi^2 * E * I) / (K * L)^2
 */
export function computeEulerBuckling(input: EulerBucklingInput): EulerBucklingResult {
  assertFinitePositive('youngsModulusMPa', input.youngsModulusMPa);
  assertFinitePositive('momentOfInertiaMm4', input.momentOfInertiaMm4);
  assertFinitePositive('lengthMm', input.lengthMm);

  const condition = input.endCondition ?? 'pinned-pinned';
  if (!Object.prototype.hasOwnProperty.call(EFFECTIVE_LENGTH_FACTORS, condition)) {
    throw new RangeError(`Unsupported column endCondition: ${String(condition)}`);
  }
  const k = EFFECTIVE_LENGTH_FACTORS[condition];
  const effectiveLengthMm = k * input.lengthMm;
  const criticalLoadN =
    (Math.PI ** 2 * input.youngsModulusMPa * input.momentOfInertiaMm4) /
    effectiveLengthMm ** 2;

  if (input.areaMm2 === undefined) {
    return {
      effectiveLengthFactor: k,
      effectiveLengthMm,
      criticalLoadN,
      criticalStressMPa: null,
      slendernessRatio: null,
    };
  }

  assertFinitePositive('areaMm2', input.areaMm2);
  const radiusOfGyrationMm = Math.sqrt(input.momentOfInertiaMm4 / input.areaMm2);
  return {
    effectiveLengthFactor: k,
    effectiveLengthMm,
    criticalLoadN,
    criticalStressMPa: criticalLoadN / input.areaMm2,
    slendernessRatio: computeSlendernessRatio(effectiveLengthMm, radiusOfGyrationMm),
  };
}
