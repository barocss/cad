export interface OverhangAssessment {
  /** Angle between a downward-facing surface and the vertical build axis (degrees, 0 = vertical, 90 = horizontal ceiling). */
  overhangAngleFromVerticalDeg: number;
  /** Angle between a downward-facing surface and the horizontal build plate (degrees, 90 = vertical, 0 = horizontal ceiling). */
  angleFromBuildPlateDeg: number;
  /** True when the facet is downward-facing and exceeds `maxSelfSupportingAngleDeg`. */
  requiresSupport: boolean;
  /** Estimated stairstep cusp height `layerHeightMm * abs(normalZ)` in mm, or null when omitted. */
  stairstepHeightMm: number | null;
}

const DEFAULT_MAX_SELF_SUPPORTING_ANGLE_DEG = 45;
const ANGLE_EPS_DEG = 1e-9;
const RAD_TO_DEG = 180 / Math.PI;

function assertFinitePositive(name: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a finite number > 0, received ${value}`);
  }
}

function assertNormalZ(normalZ: number): void {
  if (!Number.isFinite(normalZ) || normalZ < -1 || normalZ > 1) {
    throw new RangeError(`normalZ must be a finite number in [-1, 1], received ${normalZ}`);
  }
}

/**
 * Computes the number of build layers required to print a part of `partHeightMm`
 * at a constant `layerHeightMm`.
 */
export function estimateLayerCount(partHeightMm: number, layerHeightMm: number): number {
  assertFinitePositive('partHeightMm', partHeightMm);
  assertFinitePositive('layerHeightMm', layerHeightMm);
  return Math.ceil(partHeightMm / layerHeightMm);
}

/**
 * Evaluates additive-manufacturing overhang angle, support requirement, and optional
 * stairstep cusp height for a facet whose unit normal has Z component `normalZ`.
 *
 * Upward-facing (`normalZ >= 0`) facets never require support.
 */
export function assessFacetOverhang(
  normalZ: number,
  maxSelfSupportingAngleDeg: number = DEFAULT_MAX_SELF_SUPPORTING_ANGLE_DEG,
  layerHeightMm?: number,
): OverhangAssessment {
  assertNormalZ(normalZ);
  if (
    !Number.isFinite(maxSelfSupportingAngleDeg) ||
    maxSelfSupportingAngleDeg <= 0 ||
    maxSelfSupportingAngleDeg >= 90
  ) {
    throw new RangeError(
      `maxSelfSupportingAngleDeg must be a finite number in (0, 90), received ${maxSelfSupportingAngleDeg}`,
    );
  }
  if (layerHeightMm !== undefined) {
    assertFinitePositive('layerHeightMm', layerHeightMm);
  }

  const absZ = Math.abs(normalZ);
  const overhangAngleFromVerticalDeg =
    normalZ < 0 ? Math.asin(absZ) * RAD_TO_DEG : 0;
  const angleFromBuildPlateDeg = 90 - Math.asin(absZ) * RAD_TO_DEG;
  const requiresSupport =
    normalZ < 0 && overhangAngleFromVerticalDeg > maxSelfSupportingAngleDeg + ANGLE_EPS_DEG;

  return {
    overhangAngleFromVerticalDeg,
    angleFromBuildPlateDeg,
    requiresSupport,
    stairstepHeightMm: layerHeightMm !== undefined ? layerHeightMm * absZ : null,
  };
}
