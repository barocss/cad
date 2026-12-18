export type MoldSurfaceFinish =
  | 'polished'
  | 'semi-gloss'
  | 'light-texture'
  | 'heavy-texture';

export interface DraftCheckResult {
  /** True when `actualDraftDeg >= minimumDraftDeg`. */
  ok: boolean;
  actualDraftDeg: number;
  minimumDraftDeg: number;
  /** Signed difference `actualDraftDeg - minimumDraftDeg`. */
  marginDeg: number;
}

/**
 * Representative minimum injection-molding draft angles (degrees) by surface finish.
 */
export const RECOMMENDED_MIN_DRAFT_DEG: Readonly<Record<MoldSurfaceFinish, number>> =
  Object.freeze({
    polished: 0.5,
    'semi-gloss': 1.0,
    'light-texture': 1.5,
    'heavy-texture': 3.0,
  });

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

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
 * Computes lateral draft run (mm) for a vertical wall height (mm) and draft angle (degrees):
 *   run = height * tan(angle)
 */
export function computeDraftRunMm(wallHeightMm: number, draftAngleDeg: number): number {
  assertFinitePositive('wallHeightMm', wallHeightMm);
  if (!Number.isFinite(draftAngleDeg) || draftAngleDeg < 0 || draftAngleDeg >= 85) {
    throw new RangeError(
      `draftAngleDeg must be a finite number in [0, 85), received ${draftAngleDeg}`,
    );
  }
  return wallHeightMm * Math.tan(draftAngleDeg * DEG_TO_RAD);
}

/**
 * Computes draft angle (degrees) required to produce `draftRunMm` over `wallHeightMm`.
 */
export function computeDraftAngleDeg(wallHeightMm: number, draftRunMm: number): number {
  assertFinitePositive('wallHeightMm', wallHeightMm);
  assertFiniteNonNegative('draftRunMm', draftRunMm);
  return Math.atan2(draftRunMm, wallHeightMm) * RAD_TO_DEG;
}

/**
 * Computes remaining wall tip thickness (mm) after applying one- or two-sided draft taper.
 * Throws `RangeError` if the tip collapses to zero or negative thickness.
 */
export function computeTaperedWallTipThicknessMm(
  baseThicknessMm: number,
  wallHeightMm: number,
  draftAngleDeg: number,
  twoSided: boolean = true,
): number {
  assertFinitePositive('baseThicknessMm', baseThicknessMm);
  const run = computeDraftRunMm(wallHeightMm, draftAngleDeg);
  const tip = baseThicknessMm - (twoSided ? 2 * run : run);
  if (tip <= 0) {
    throw new RangeError(
      `Draft taper leaves non-positive tip thickness (${tip.toFixed(4)} mm) for baseThicknessMm=${baseThicknessMm}`,
    );
  }
  return tip;
}

/**
 * Checks whether an actual draft angle meets the minimum guideline for a mold surface finish.
 */
export function checkMinimumDraftAngle(
  actualDraftDeg: number,
  surfaceFinish: MoldSurfaceFinish = 'semi-gloss',
): DraftCheckResult {
  assertFiniteNonNegative('actualDraftDeg', actualDraftDeg);
  if (!Object.prototype.hasOwnProperty.call(RECOMMENDED_MIN_DRAFT_DEG, surfaceFinish)) {
    throw new RangeError(`Unsupported mold surfaceFinish: ${String(surfaceFinish)}`);
  }
  const minimumDraftDeg = RECOMMENDED_MIN_DRAFT_DEG[surfaceFinish];
  const marginDeg = actualDraftDeg - minimumDraftDeg;
  return {
    ok: marginDeg >= 0,
    actualDraftDeg,
    minimumDraftDeg,
    marginDeg,
  };
}
