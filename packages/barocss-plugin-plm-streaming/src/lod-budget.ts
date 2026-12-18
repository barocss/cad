export interface MeshMemoryLayout {
  /** Bytes per vertex position attribute (default 12 = 3 x float32). */
  positionBytes?: number;
  /** Bytes per vertex normal attribute (default 12 = 3 x float32). */
  normalBytes?: number;
  /** Bytes per triangle index (default 4 = uint32). */
  indexBytes?: number;
}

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
 * Estimates the fraction of vertical viewport height covered by a bounding sphere
 * of radius `boundingRadius` at `distance` for a perspective camera with `verticalFovRad`.
 */
export function computeScreenCoverageRatio(
  boundingRadius: number,
  distance: number,
  verticalFovRad: number,
): number {
  assertFiniteNonNegative('boundingRadius', boundingRadius);
  assertFinitePositive('distance', distance);
  if (!Number.isFinite(verticalFovRad) || verticalFovRad <= 0 || verticalFovRad >= Math.PI) {
    throw new RangeError(
      `verticalFovRad must be a finite number in (0, pi), received ${verticalFovRad}`,
    );
  }
  const halfHeightAtDistance = distance * Math.tan(verticalFovRad / 2);
  return boundingRadius / halfHeightAtDistance;
}

/**
 * Selects a LOD index (`0` = highest detail, `thresholds.length` = coarsest)
 * given strictly descending positive screen-coverage thresholds.
 */
export function selectLodLevel(screenCoverage: number, thresholds: readonly number[]): number {
  assertFiniteNonNegative('screenCoverage', screenCoverage);
  let prev = Number.POSITIVE_INFINITY;
  for (let i = 0; i < thresholds.length; i += 1) {
    const t = thresholds[i];
    if (!Number.isFinite(t) || t <= 0 || t >= prev) {
      throw new RangeError(
        `thresholds must be strictly descending positive finite numbers (invalid value ${t} at index ${i})`,
      );
    }
    prev = t;
  }
  for (let i = 0; i < thresholds.length; i += 1) {
    if (screenCoverage >= thresholds[i]) {
      return i;
    }
  }
  return thresholds.length;
}

/**
 * Estimates raw GPU buffer footprint (bytes) for an indexed triangle mesh.
 */
export function estimateMeshMemoryBytes(
  triangleCount: number,
  vertexCount: number,
  layout: MeshMemoryLayout = {},
): number {
  if (!Number.isInteger(triangleCount) || triangleCount < 0) {
    throw new RangeError(`triangleCount must be a non-negative integer, received ${triangleCount}`);
  }
  if (!Number.isInteger(vertexCount) || vertexCount < 0) {
    throw new RangeError(`vertexCount must be a non-negative integer, received ${vertexCount}`);
  }
  const positionBytes = layout.positionBytes ?? 12;
  const normalBytes = layout.normalBytes ?? 12;
  const indexBytes = layout.indexBytes ?? 4;
  assertFiniteNonNegative('layout.positionBytes', positionBytes);
  assertFiniteNonNegative('layout.normalBytes', normalBytes);
  assertFiniteNonNegative('layout.indexBytes', indexBytes);
  return vertexCount * (positionBytes + normalBytes) + triangleCount * 3 * indexBytes;
}

/**
 * Counts how many leading items (assumed priority-sorted) fit within `budget`.
 */
export function fitBudgetCount(itemCosts: readonly number[], budget: number): number {
  assertFiniteNonNegative('budget', budget);
  let used = 0;
  let count = 0;
  for (let i = 0; i < itemCosts.length; i += 1) {
    const cost = itemCosts[i];
    assertFiniteNonNegative(`itemCosts[${i}]`, cost);
    if (used + cost > budget) {
      break;
    }
    used += cost;
    count += 1;
  }
  return count;
}
