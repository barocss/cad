export interface SpringbackInput {
  /** Target inner bend radius R_i under load in millimetres (must be > 0). */
  innerRadiusMm: number;
  /** Sheet material thickness t in millimetres (must be > 0). */
  thicknessMm: number;
  /** Material yield strength in MPa (N/mm^2, must be > 0). */
  yieldStrengthMPa: number;
  /** Material Young's modulus E in MPa (N/mm^2, must be > 0). */
  youngsModulusMPa: number;
  /** Desired finished bend angle in degrees (must be in (0, 180]). */
  targetBendAngleDeg: number;
}

export interface SpringbackResult {
  /** Dimensionless Gardiner springback factor K_s = R_i / R_f = theta_f / theta_i in (0, 1]. */
  springbackRatio: number;
  /** Expected angular springback recovery (overbend needed) in degrees. */
  springbackAngleDeg: number;
  /** Required bend angle under load to reach targetBendAngleDeg after unloading. */
  compensatedBendAngleDeg: number;
  /** Expected unloaded inner bend radius R_f in millimetres. */
  expectedFinalRadiusMm: number;
}

function assertFinitePositive(name: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a finite number greater than 0, received ${value}`);
  }
}

/**
 * Computes the Gardiner elastic-perfectly-plastic springback ratio:
 *   K_s = 4 * x^3 - 3 * x + 1, where x = (R_i * yieldStrength) / (E * t)
 *
 * Returns a dimensionless ratio clamped to [0, 1].
 */
export function computeSpringbackRatio(
  innerRadiusMm: number,
  thicknessMm: number,
  yieldStrengthMPa: number,
  youngsModulusMPa: number,
): number {
  assertFinitePositive('innerRadiusMm', innerRadiusMm);
  assertFinitePositive('thicknessMm', thicknessMm);
  assertFinitePositive('yieldStrengthMPa', yieldStrengthMPa);
  assertFinitePositive('youngsModulusMPa', youngsModulusMPa);

  const x = (innerRadiusMm * yieldStrengthMPa) / (youngsModulusMPa * thicknessMm);
  // Gardiner's elastic-perfectly-plastic cubic K_s = 4x^3 - 3x + 1 is valid only in the
  // plastic yielding domain x in (0, 0.5). For x >= 0.5, outer-fiber bending stress does
  // not exceed yield (sigma_max <= sigma_y), so the sheet springs back completely flat (K_s = 0).
  if (x >= 0.5) {
    return 0;
  }
  const raw = 4 * x ** 3 - 3 * x + 1;
  return Math.max(0, Math.min(1, raw));
}

/**
 * Estimates sheet-metal bend springback angle, overbend compensation angle,
 * and expected unloaded inner radius using the Gardiner springback factor.
 */
export function computeBendSpringback(input: SpringbackInput): SpringbackResult {
  if (
    !Number.isFinite(input.targetBendAngleDeg) ||
    input.targetBendAngleDeg <= 0 ||
    input.targetBendAngleDeg > 180
  ) {
    throw new RangeError(
      `targetBendAngleDeg must be a finite number in (0, 180], received ${input.targetBendAngleDeg}`,
    );
  }

  const springbackRatio = computeSpringbackRatio(
    input.innerRadiusMm,
    input.thicknessMm,
    input.yieldStrengthMPa,
    input.youngsModulusMPa,
  );

  if (springbackRatio <= 0) {
    throw new RangeError(
      'Springback ratio evaluated to 0 (purely elastic regime, x >= 0.5); bend cannot yield permanently',
    );
  }

  const compensatedBendAngleDeg = input.targetBendAngleDeg / springbackRatio;
  if (compensatedBendAngleDeg > 180) {
    throw new RangeError(
      `Required compensated bend angle (${compensatedBendAngleDeg.toFixed(2)} deg) exceeds the 180 deg physical sheet self-contact limit`,
    );
  }
  const springbackAngleDeg = compensatedBendAngleDeg - input.targetBendAngleDeg;
  const expectedFinalRadiusMm = input.innerRadiusMm / springbackRatio;

  return {
    springbackRatio,
    springbackAngleDeg,
    compensatedBendAngleDeg,
    expectedFinalRadiusMm,
  };
}
