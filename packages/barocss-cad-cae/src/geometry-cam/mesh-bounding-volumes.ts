// #2405 Wave 25 Item 1: 3D PCA Oriented Bounding Box (OBB), Minimum Bounding Sphere & Capsule Proxy

export type BoundingPoint3 = readonly [number, number, number];

export interface OrientedBoundingBox3D {
  readonly center: readonly [number, number, number];
  /** Orthonormal right-handed principal axes [e0, e1, e2] sorted by decreasing variance. */
  readonly axes: readonly [
    readonly [number, number, number],
    readonly [number, number, number],
    readonly [number, number, number],
  ];
  /** Half-extents along each principal axis. */
  readonly halfExtents: readonly [number, number, number];
  /** Full side lengths along each principal axis. */
  readonly dimensions: readonly [number, number, number];
  readonly corners: readonly (readonly [number, number, number])[];
  readonly obbVolume: number;
  readonly aabbVolume: number;
  /** Fractional volume reduction vs axis-aligned bounding box: 1 - obbVolume / aabbVolume. */
  readonly volumeSavingsRatio: number;
}

export interface BoundingSphere3D {
  readonly center: readonly [number, number, number];
  readonly radius: number;
  readonly diameter: number;
  readonly volume: number;
  readonly supportPoints: readonly BoundingPoint3[];
}

export interface BoundingCapsule3D {
  readonly segmentStart: readonly [number, number, number];
  readonly segmentEnd: readonly [number, number, number];
  readonly axis: readonly [number, number, number];
  readonly radius: number;
  readonly cylinderLength: number;
  readonly totalLength: number;
  readonly volume: number;
}

function dot3(a: BoundingPoint3, b: BoundingPoint3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(a: BoundingPoint3, b: BoundingPoint3): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function dist3(a: BoundingPoint3, b: BoundingPoint3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/**
 * Exact 3x3 real symmetric Jacobi eigensolver returning eigenvalues and right-handed
 * orthonormal eigenvectors sorted descending by eigenvalue.
 */
function symmetricEigen3x3(mat: number[][]): {
  values: [number, number, number];
  vectors: [[number, number, number], [number, number, number], [number, number, number]];
} {
  const a = mat.map((r) => r.slice());
  const v: number[][] = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];

  for (let sweep = 0; sweep < 40; sweep++) {
    let maxOff = 0;
    let p = 0;
    let q = 1;
    for (let i = 0; i < 3; i++) {
      for (let j = i + 1; j < 3; j++) {
        const val = Math.abs(a[i][j]);
        if (val > maxOff) {
          maxOff = val;
          p = i;
          q = j;
        }
      }
    }
    if (maxOff < 1e-15) break;

    const app = a[p][p];
    const aqq = a[q][q];
    const apq = a[p][q];
    const tau = (aqq - app) / (2 * apq);
    const t = tau >= 0 ? 1 / (tau + Math.hypot(1, tau)) : -1 / (-tau + Math.hypot(1, tau));
    const c = 1 / Math.hypot(1, t);
    const s = t * c;

    a[p][p] = app - t * apq;
    a[q][q] = aqq + t * apq;
    a[p][q] = 0;
    a[q][p] = 0;

    for (let k = 0; k < 3; k++) {
      if (k !== p && k !== q) {
        const akp = a[k][p];
        const akq = a[k][q];
        a[k][p] = c * akp - s * akq;
        a[p][k] = a[k][p];
        a[k][q] = s * akp + c * akq;
        a[q][k] = a[k][q];
      }
      const vkp = v[k][p];
      const vkq = v[k][q];
      v[k][p] = c * vkp - s * vkq;
      v[k][q] = s * vkp + c * vkq;
    }
  }

  const order = [0, 1, 2].sort((i, j) => a[j][j] - a[i][i]);
  const cols: [number, number, number][] = order.map((idx) => {
    const x = v[0][idx], y = v[1][idx], z = v[2][idx];
    const n = Math.hypot(x, y, z) || 1;
    return [x / n, y / n, z / n];
  });

  // Enforce right-handed basis det([e0, e1, e2]) = +1
  const cr = cross3(cols[0], cols[1]);
  if (dot3(cr, cols[2]) < 0) {
    cols[2] = [-cols[2][0], -cols[2][1], -cols[2][2]];
  }

  return {
    values: [a[order[0]][order[0]], a[order[1]][order[1]], a[order[2]][order[2]]],
    vectors: [cols[0], cols[1], cols[2]],
  };
}

/**
 * Computes a tight 3D PCA Oriented Bounding Box (OBB) from a point cloud or mesh vertices
 * via exact 3x3 symmetric covariance eigendecomposition, comparing volume against its AABB.
 */
export function computeMeshOrientedBoundingBox3D(
  points: readonly BoundingPoint3[],
): OrientedBoundingBox3D {
  const n = points.length;
  if (n === 0) throw new Error('points must be non-empty.');

  let mx = 0, my = 0, mz = 0;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const p of points) {
    mx += p[0]; my += p[1]; mz += p[2];
    if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
    if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1];
    if (p[2] < minZ) minZ = p[2]; if (p[2] > maxZ) maxZ = p[2];
  }
  mx /= n; my /= n; mz /= n;
  const aabbVolume = (maxX - minX) * (maxY - minY) * (maxZ - minZ);

  let cxx = 0, cxy = 0, cxz = 0, cyy = 0, cyz = 0, czz = 0;
  for (const p of points) {
    const dx = p[0] - mx;
    const dy = p[1] - my;
    const dz = p[2] - mz;
    cxx += dx * dx; cxy += dx * dy; cxz += dx * dz;
    cyy += dy * dy; cyz += dy * dz; czz += dz * dz;
  }
  const invN = 1 / n;
  const { vectors: axes } = symmetricEigen3x3([
    [cxx * invN, cxy * invN, cxz * invN],
    [cxy * invN, cyy * invN, cyz * invN],
    [cxz * invN, cyz * invN, czz * invN],
  ]);

  const minP = [Infinity, Infinity, Infinity];
  const maxP = [-Infinity, -Infinity, -Infinity];
  for (const p of points) {
    for (let k = 0; k < 3; k++) {
      const proj = dot3(p, axes[k]);
      if (proj < minP[k]) minP[k] = proj;
      if (proj > maxP[k]) maxP[k] = proj;
    }
  }

  const mid = [0.5 * (minP[0] + maxP[0]), 0.5 * (minP[1] + maxP[1]), 0.5 * (minP[2] + maxP[2])];
  const halfExtents: [number, number, number] = [
    0.5 * (maxP[0] - minP[0]),
    0.5 * (maxP[1] - minP[1]),
    0.5 * (maxP[2] - minP[2]),
  ];
  const dimensions: [number, number, number] = [
    halfExtents[0] * 2,
    halfExtents[1] * 2,
    halfExtents[2] * 2,
  ];
  const center: [number, number, number] = [
    mid[0] * axes[0][0] + mid[1] * axes[1][0] + mid[2] * axes[2][0],
    mid[0] * axes[0][1] + mid[1] * axes[1][1] + mid[2] * axes[2][1],
    mid[0] * axes[0][2] + mid[1] * axes[1][2] + mid[2] * axes[2][2],
  ];

  const corners: [number, number, number][] = [];
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      for (const sz of [-1, 1]) {
        corners.push([
          center[0] + sx * halfExtents[0] * axes[0][0] + sy * halfExtents[1] * axes[1][0] + sz * halfExtents[2] * axes[2][0],
          center[1] + sx * halfExtents[0] * axes[0][1] + sy * halfExtents[1] * axes[1][1] + sz * halfExtents[2] * axes[2][1],
          center[2] + sx * halfExtents[0] * axes[0][2] + sy * halfExtents[1] * axes[1][2] + sz * halfExtents[2] * axes[2][2],
        ]);
      }
    }
  }

  const obbVolume = dimensions[0] * dimensions[1] * dimensions[2];
  const volumeSavingsRatio = aabbVolume > 1e-18 ? 1 - obbVolume / aabbVolume : 0;

  return {
    center,
    axes,
    halfExtents,
    dimensions,
    corners,
    obbVolume,
    aabbVolume,
    volumeSavingsRatio,
  };
}

interface InternalSphere {
  readonly c: readonly [number, number, number];
  readonly r: number;
  readonly support: readonly BoundingPoint3[];
}

function inSphere(s: InternalSphere, p: BoundingPoint3): boolean {
  return dist3(s.c, p) <= s.r + 1e-9;
}

function sphereFrom2(a: BoundingPoint3, b: BoundingPoint3): InternalSphere {
  return {
    c: [0.5 * (a[0] + b[0]), 0.5 * (a[1] + b[1]), 0.5 * (a[2] + b[2])],
    r: 0.5 * dist3(a, b),
    support: [a, b],
  };
}

function sphereFrom3(a: BoundingPoint3, b: BoundingPoint3, c: BoundingPoint3): InternalSphere | null {
  const ab: [number, number, number] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const ac: [number, number, number] = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const abXac = cross3(ab, ac);
  const denom = 2 * dot3(abXac, abXac);
  if (denom < 1e-18) return null;
  const ab2 = dot3(ab, ab);
  const ac2 = dot3(ac, ac);
  const term1 = cross3(abXac, ab);
  const term2 = cross3(ac, abXac);
  const ox = (ac2 * term1[0] + ab2 * term2[0]) / denom;
  const oy = (ac2 * term1[1] + ab2 * term2[1]) / denom;
  const oz = (ac2 * term1[2] + ab2 * term2[2]) / denom;
  const center: [number, number, number] = [a[0] + ox, a[1] + oy, a[2] + oz];
  return { c: center, r: Math.hypot(ox, oy, oz), support: [a, b, c] };
}

function solve3x3(A: number[][], b: number[]): [number, number, number] | null {
  const det =
    A[0][0] * (A[1][1] * A[2][2] - A[1][2] * A[2][1]) -
    A[0][1] * (A[1][0] * A[2][2] - A[1][2] * A[2][0]) +
    A[0][2] * (A[1][0] * A[2][1] - A[1][1] * A[2][0]);
  if (Math.abs(det) < 1e-15) return null;
  const detCol = (col: number) => {
    const m = A.map((row, i) => row.map((val, j) => (j === col ? b[i] : val)));
    return (
      m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) -
      m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
      m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0])
    );
  };
  return [detCol(0) / det, detCol(1) / det, detCol(2) / det];
}

function sphereFrom4(
  a: BoundingPoint3,
  b: BoundingPoint3,
  c: BoundingPoint3,
  d: BoundingPoint3,
): InternalSphere | null {
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const ad = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
  const rhs = [
    0.5 * (ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2]),
    0.5 * (ac[0] * ac[0] + ac[1] * ac[1] + ac[2] * ac[2]),
    0.5 * (ad[0] * ad[0] + ad[1] * ad[1] + ad[2] * ad[2]),
  ];
  const sol = solve3x3([ab, ac, ad], rhs);
  if (!sol) return null;
  const center: [number, number, number] = [a[0] + sol[0], a[1] + sol[1], a[2] + sol[2]];
  return { c: center, r: Math.hypot(sol[0], sol[1], sol[2]), support: [a, b, c, d] };
}

function bestMinimalSphere(pts: readonly BoundingPoint3[]): InternalSphere {
  let best: InternalSphere | null = null;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const s = sphereFrom2(pts[i], pts[j]);
      if (pts.every((p) => inSphere(s, p)) && (best === null || s.r < best.r)) {
        best = s;
      }
    }
  }
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      for (let k = j + 1; k < n; k++) {
        const s = sphereFrom3(pts[i], pts[j], pts[k]);
        if (s && pts.every((p) => inSphere(s, p)) && (best === null || s.r < best.r)) {
          best = s;
        }
      }
    }
  }
  if (n === 4) {
    const s = sphereFrom4(pts[0], pts[1], pts[2], pts[3]);
    if (s && (best === null || s.r < best.r)) {
      best = s;
    }
  }
  return best ?? { c: pts[0], r: 0, support: [pts[0]] };
}

/**
 * Computes the exact 3D Minimum Enclosing Sphere (MES) using deterministic shuffled
 * Welzl incremental expansion (exact 2-, 3-, and 4-point support balls).
 */
export function computeMinimumBoundingSphere3D(
  points: readonly BoundingPoint3[],
): BoundingSphere3D {
  if (points.length === 0) throw new Error('points must be non-empty.');
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !Number.isFinite(p[2])) {
      throw new RangeError(`computeMinimumBoundingSphere3D: non-finite point coordinate at index ${i}`);
    }
  }
  if (points.length === 1) {
    return { center: points[0], radius: 0, diameter: 0, volume: 0, supportPoints: [points[0]] };
  }

  const pts = points.slice();
  let seed = 0x2f6e2b1;
  for (let i = pts.length - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const j = seed % (i + 1);
    const tmp = pts[i];
    pts[i] = pts[j];
    pts[j] = tmp;
  }

  let s: InternalSphere = { c: pts[0], r: 0, support: [pts[0]] };
  for (let i = 1; i < pts.length; i++) {
    if (inSphere(s, pts[i])) continue;
    s = { c: pts[i], r: 0, support: [pts[i]] };
    for (let j = 0; j < i; j++) {
      if (inSphere(s, pts[j])) continue;
      s = sphereFrom2(pts[i], pts[j]);
      for (let k = 0; k < j; k++) {
        if (inSphere(s, pts[k])) continue;
        s = bestMinimalSphere([pts[i], pts[j], pts[k]]);
        for (let m = 0; m < k; m++) {
          if (inSphere(s, pts[m])) continue;
          s = bestMinimalSphere([pts[i], pts[j], pts[k], pts[m]]);
        }
      }
    }
  }

  return {
    center: s.c,
    radius: s.r,
    diameter: 2 * s.r,
    volume: (4 / 3) * Math.PI * s.r * s.r * s.r,
    supportPoints: s.support,
  };
}

/**
 * Computes a tight 3D Bounding Capsule collision proxy aligned with the point cloud's
 * PCA major axis, tightening hemispherical endcaps to enclose every point.
 */
export function computeBoundingCapsule3D(
  points: readonly BoundingPoint3[],
): BoundingCapsule3D {
  if (points.length === 0) throw new Error('points must be non-empty.');
  const obb = computeMeshOrientedBoundingBox3D(points);
  const axis = obb.axes[0];
  const center = obb.center;

  // Radial distance from principal line passing through OBB center
  let radius = 0;
  const proj: number[] = [];
  const radSq: number[] = [];
  for (const p of points) {
    const rel: [number, number, number] = [p[0] - center[0], p[1] - center[1], p[2] - center[2]];
    const t = dot3(rel, axis);
    const perpX = rel[0] - t * axis[0];
    const perpY = rel[1] - t * axis[1];
    const perpZ = rel[2] - t * axis[2];
    const r2 = perpX * perpX + perpY * perpY + perpZ * perpZ;
    proj.push(t);
    radSq.push(r2);
    if (r2 > radius * radius) radius = Math.sqrt(r2);
  }

  // Tight hemispherical endcap segment [tMin, tMax] along axis
  let tStart = Infinity;
  let tEnd = -Infinity;
  const r2Max = radius * radius;
  for (let i = 0; i < points.length; i++) {
    const capInset = Math.sqrt(Math.max(0, r2Max - radSq[i]));
    const lo = proj[i] + capInset;
    const hi = proj[i] - capInset;
    if (lo < tStart) tStart = lo;
    if (hi > tEnd) tEnd = hi;
  }
  if (tStart > tEnd) {
    const mid = 0.5 * (tStart + tEnd);
    tStart = mid;
    tEnd = mid;
  }

  const segmentStart: [number, number, number] = [
    center[0] + tStart * axis[0],
    center[1] + tStart * axis[1],
    center[2] + tStart * axis[2],
  ];
  const segmentEnd: [number, number, number] = [
    center[0] + tEnd * axis[0],
    center[1] + tEnd * axis[1],
    center[2] + tEnd * axis[2],
  ];
  const cylinderLength = Math.max(0, tEnd - tStart);
  const totalLength = cylinderLength + 2 * radius;
  const volume = Math.PI * radius * radius * cylinderLength + (4 / 3) * Math.PI * radius * radius * radius;

  return {
    segmentStart,
    segmentEnd,
    axis,
    radius,
    cylinderLength,
    totalLength,
    volume,
  };
}
