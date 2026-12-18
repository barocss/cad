function assertFinitePositive(name: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a finite number > 0, received ${value}`);
  }
}

function assertFiniteNonNegative(name: string, value: number): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a finite number >= 0, received ${value}`);
  }
}

/**
 * Computes the planar cusp (scallop) height (mm) left between adjacent passes
 * of a ball-nose end mill of radius `toolRadiusMm` spaced by `stepoverMm`:
 *   h = R - sqrt(R^2 - (s / 2)^2)
 */
export function computeBallNoseScallopHeightMm(
  toolRadiusMm: number,
  stepoverMm: number,
): number {
  assertFinitePositive('toolRadiusMm', toolRadiusMm);
  assertFiniteNonNegative('stepoverMm', stepoverMm);
  const maxStepover = 2 * toolRadiusMm;
  if (stepoverMm > maxStepover) {
    throw new RangeError(
      `stepoverMm (${stepoverMm}) must be <= tool diameter (${maxStepover})`,
    );
  }
  const halfStep = stepoverMm / 2;
  return toolRadiusMm - Math.sqrt(Math.max(0, toolRadiusMm ** 2 - halfStep ** 2));
}

/**
 * Computes the maximum planar stepover (mm) for a ball-nose end mill of radius
 * `toolRadiusMm` that keeps cusp height at or below `maxScallopHeightMm`:
 *   s = 2 * sqrt(2 * R * h - h^2)
 */
export function computeBallNoseStepoverMm(
  toolRadiusMm: number,
  maxScallopHeightMm: number,
): number {
  assertFinitePositive('toolRadiusMm', toolRadiusMm);
  assertFiniteNonNegative('maxScallopHeightMm', maxScallopHeightMm);
  if (maxScallopHeightMm > toolRadiusMm) {
    throw new RangeError(
      `maxScallopHeightMm (${maxScallopHeightMm}) must be <= toolRadiusMm (${toolRadiusMm})`,
    );
  }
  return 2 * Math.sqrt(Math.max(0, 2 * toolRadiusMm * maxScallopHeightMm - maxScallopHeightMm ** 2));
}

/**
 * Computes the effective cutting radius (mm) of a ball-nose end mill at axial depth `depthOfCutMm`.
 * Equals `toolRadiusMm` once `depthOfCutMm >= toolRadiusMm`.
 */
export function computeBallNoseEffectiveRadiusMm(
  toolRadiusMm: number,
  depthOfCutMm: number,
): number {
  assertFinitePositive('toolRadiusMm', toolRadiusMm);
  assertFiniteNonNegative('depthOfCutMm', depthOfCutMm);
  if (depthOfCutMm >= toolRadiusMm) {
    return toolRadiusMm;
  }
  return Math.sqrt(2 * toolRadiusMm * depthOfCutMm - depthOfCutMm ** 2);
}
