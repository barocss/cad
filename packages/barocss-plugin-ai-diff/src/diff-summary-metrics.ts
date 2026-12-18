export type DeltaDirection = 'increase' | 'decrease' | 'unchanged';

export interface NumericMetricDelta {
  readonly before: number;
  readonly after: number;
  readonly delta: number;
  /** Signed relative change `(after - before) / |before|`, or `null` when `before === 0`. */
  readonly relativeDelta: number | null;
  readonly direction: DeltaDirection;
}

const DEFAULT_EPSILON = 1e-12;

function assertFinite(name: string, value: number): void {
  if (!Number.isFinite(value)) {
    throw new RangeError(`${name} must be a finite number, received ${value}`);
  }
}

function assertFiniteNonNegative(name: string, value: number): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a finite number >= 0, received ${value}`);
  }
}

/**
 * Computes signed delta, relative change, and direction between two scalar metrics.
 */
export function computeNumericDelta(
  before: number,
  after: number,
  epsilon: number = DEFAULT_EPSILON,
): NumericMetricDelta {
  assertFinite('before', before);
  assertFinite('after', after);
  assertFiniteNonNegative('epsilon', epsilon);
  const delta = after - before;
  const relativeDelta = before === 0 ? null : delta / Math.abs(before);
  let direction: DeltaDirection = 'unchanged';
  if (Math.abs(delta) > epsilon) {
    direction = delta > 0 ? 'increase' : 'decrease';
  }
  return { before, after, delta, relativeDelta, direction };
}

/**
 * Computes percentage change `((after - before) / |before|) * 100`, or `null` if `before === 0`.
 */
export function computePercentChange(before: number, after: number): number | null {
  const { relativeDelta } = computeNumericDelta(before, after);
  return relativeDelta === null ? null : relativeDelta * 100;
}

/**
 * Computes Intersection-over-Union (Jaccard index) in `[0, 1]` from two measures and their overlap.
 * Returns `1` when both `measureA` and `measureB` are `0`.
 */
export function computeIoU(
  measureA: number,
  measureB: number,
  intersection: number,
): number {
  assertFiniteNonNegative('measureA', measureA);
  assertFiniteNonNegative('measureB', measureB);
  assertFiniteNonNegative('intersection', intersection);
  if (intersection > Math.min(measureA, measureB)) {
    throw new RangeError(
      `intersection (${intersection}) cannot exceed min(measureA, measureB) (${Math.min(measureA, measureB)})`,
    );
  }
  const union = measureA + measureB - intersection;
  return union === 0 ? 1 : intersection / union;
}
