const DEG_TO_RAD = Math.PI / 180;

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

function halfAngleTan(includedAngleDeg: number): number {
  if (!Number.isFinite(includedAngleDeg) || includedAngleDeg <= 0 || includedAngleDeg >= 180) {
    throw new RangeError(
      `includedAngleDeg must be a finite number in (0, 180), received ${includedAngleDeg}`,
    );
  }
  return Math.tan((includedAngleDeg * DEG_TO_RAD) / 2);
}

/**
 * Computes the top kerf width (mm) carved by a V-bit of `includedAngleDeg` at `depthMm`.
 */
export function computeVBitCutWidth(depthMm: number, includedAngleDeg: number): number {
  assertFiniteNonNegative('depthMm', depthMm);
  return 2 * depthMm * halfAngleTan(includedAngleDeg);
}

/**
 * Computes the plunge depth (mm) required for a V-bit of `includedAngleDeg` to carve `widthMm`.
 */
export function computeVBitCutDepth(widthMm: number, includedAngleDeg: number): number {
  assertFiniteNonNegative('widthMm', widthMm);
  return widthMm / (2 * halfAngleTan(includedAngleDeg));
}

/**
 * Computes the triangular cross-sectional area (mm^2) removed by a V-bit at `depthMm`.
 */
export function computeVBitCrossSectionArea(depthMm: number, includedAngleDeg: number): number {
  assertFiniteNonNegative('depthMm', depthMm);
  return depthMm ** 2 * halfAngleTan(includedAngleDeg);
}

/**
 * Splits a target carve depth into equal-depth pass depths (shallowest to `targetDepthMm`).
 */
export function computeVBitStepoverDepths(
  targetDepthMm: number,
  maxPassDepthMm: number,
): number[] {
  assertFinitePositive('targetDepthMm', targetDepthMm);
  assertFinitePositive('maxPassDepthMm', maxPassDepthMm);
  const passes = Math.ceil(targetDepthMm / maxPassDepthMm);
  const step = targetDepthMm / passes;
  const depths: number[] = [];
  for (let i = 1; i <= passes; i += 1) {
    depths.push(i === passes ? targetDepthMm : step * i);
  }
  return depths;
}
