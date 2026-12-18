export type Vec3 = readonly [number, number, number];

export interface TriangleQualityMetrics {
  /** Triangle surface area (square length units). */
  area: number;
  /** Circumradius-to-2*inradius ratio (1.0 for equilateral, Infinity when degenerate). */
  aspectRatio: number;
  /** Minimum interior angle in degrees (0 when degenerate). */
  minAngleDeg: number;
  /** Maximum interior angle in degrees (0 when degenerate). */
  maxAngleDeg: number;
  /** True when area <= areaEps or any edge length is zero. */
  isDegenerate: boolean;
}

const DEFAULT_AREA_EPS = 1e-12;
const RAD_TO_DEG = 180 / Math.PI;

function assertFiniteVec3(name: string, v: Vec3): void {
  if (
    !Array.isArray(v) ||
    v.length !== 3 ||
    !Number.isFinite(v[0]) ||
    !Number.isFinite(v[1]) ||
    !Number.isFinite(v[2])
  ) {
    throw new RangeError(`${name} must be a 3-element tuple of finite numbers`);
  }
}

function edgeLength(p: Vec3, q: Vec3): number {
  return Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
}

function clampUnit(value: number): number {
  if (value <= -1) return -1;
  if (value >= 1) return 1;
  return value;
}

/**
 * Computes the area of a 3D triangle (a, b, c) via the cross product magnitude.
 */
export function computeTriangleArea(a: Vec3, b: Vec3, c: Vec3): number {
  assertFiniteVec3('a', a);
  assertFiniteVec3('b', b);
  assertFiniteVec3('c', c);
  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  const abz = b[2] - a[2];
  const acx = c[0] - a[0];
  const acy = c[1] - a[1];
  const acz = c[2] - a[2];
  const cx = aby * acz - abz * acy;
  const cy = abz * acx - abx * acz;
  const cz = abx * acy - aby * acx;
  return 0.5 * Math.hypot(cx, cy, cz);
}

/**
 * Evaluates geometric quality metrics (area, R/(2r) aspect ratio, min/max interior angles)
 * for a 3D triangle.
 */
export function computeTriangleQuality(
  a: Vec3,
  b: Vec3,
  c: Vec3,
  areaEps: number = DEFAULT_AREA_EPS,
): TriangleQualityMetrics {
  if (!Number.isFinite(areaEps) || areaEps < 0) {
    throw new RangeError(`areaEps must be a finite number >= 0, received ${areaEps}`);
  }
  const area = computeTriangleArea(a, b, c);
  const la = edgeLength(b, c);
  const lb = edgeLength(c, a);
  const lc = edgeLength(a, b);

  if (area <= areaEps || la === 0 || lb === 0 || lc === 0) {
    return {
      area,
      aspectRatio: Number.POSITIVE_INFINITY,
      minAngleDeg: 0,
      maxAngleDeg: 0,
      isDegenerate: true,
    };
  }

  const s = 0.5 * (la + lb + lc);
  const denom = 8 * (s - la) * (s - lb) * (s - lc);
  const aspectRatio = denom > 0 ? (la * lb * lc) / denom : Number.POSITIVE_INFINITY;

  const angleA = Math.acos(clampUnit((lb ** 2 + lc ** 2 - la ** 2) / (2 * lb * lc))) * RAD_TO_DEG;
  const angleB = Math.acos(clampUnit((la ** 2 + lc ** 2 - lb ** 2) / (2 * la * lc))) * RAD_TO_DEG;
  const angleC = 180 - angleA - angleB;

  return {
    area,
    aspectRatio,
    minAngleDeg: Math.min(angleA, angleB, angleC),
    maxAngleDeg: Math.max(angleA, angleB, angleC),
    isDegenerate: false,
  };
}
