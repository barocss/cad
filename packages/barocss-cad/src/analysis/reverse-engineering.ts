// #1568: Reverse Engineering — 3D Scan Point Cloud Primitive Fitting & Signed Deviation Heatmap

export type ScanPoint3 = readonly [number, number, number];

export interface FittedPlanePrimitive {
  readonly kind: 'plane';
  readonly origin: ScanPoint3;
  readonly normal: ScanPoint3;
  readonly rmsErrorMM: number;
  readonly maxErrorMM: number;
}

export interface FittedSpherePrimitive {
  readonly kind: 'sphere';
  readonly center: ScanPoint3;
  readonly radiusMM: number;
  readonly rmsErrorMM: number;
  readonly maxErrorMM: number;
}

export interface ScanDeviationHeatmap {
  readonly sampleCount: number;
  readonly signedDistancesMM: readonly number[];
  readonly minSignedMM: number;
  readonly maxSignedMM: number;
  readonly rmsMM: number;
  readonly maxAbsMM: number;
  readonly inToleranceRatio: number;
  readonly toleranceMM: number;
}

/**
 * Fits a least-squares plane to a 3D scan point cloud via covariance matrix power/Jacobi eigen-decomposition.
 */
export function fitPlaneFromPointCloud(points: readonly ScanPoint3[]): FittedPlanePrimitive {
  if (points.length < 3) throw new Error('Plane fitting requires at least 3 points');
  let cx = 0, cy = 0, cz = 0;
  for (const p of points) { cx += p[0]; cy += p[1]; cz += p[2]; }
  const inv = 1 / points.length;
  cx *= inv; cy *= inv; cz *= inv;

  let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0;
  for (const p of points) {
    const dx = p[0] - cx, dy = p[1] - cy, dz = p[2] - cz;
    xx += dx * dx; xy += dx * dy; xz += dx * dz;
    yy += dy * dy; yz += dy * dz; zz += dz * dz;
  }

  // Symmetric 3x3 Jacobi eigensolver to find smallest-eigenvalue eigenvector (= plane normal)
  const A = [
    [xx, xy, xz],
    [xy, yy, yz],
    [xz, yz, zz],
  ];
  const V = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let iter = 0; iter < 25; iter++) {
    let p = 0, q = 1, maxOff = Math.abs(A[0][1]);
    if (Math.abs(A[0][2]) > maxOff) { p = 0; q = 2; maxOff = Math.abs(A[0][2]); }
    if (Math.abs(A[1][2]) > maxOff) { p = 1; q = 2; maxOff = Math.abs(A[1][2]); }
    if (maxOff < 1e-12) break;
    const phi = 0.5 * Math.atan2(2 * A[p][q], A[q][q] - A[p][p]);
    const c = Math.cos(phi), s = Math.sin(phi);
    const app = c * c * A[p][p] - 2 * s * c * A[p][q] + s * s * A[q][q];
    const aqq = s * s * A[p][p] + 2 * s * c * A[p][q] + c * c * A[q][q];
    A[p][p] = app; A[q][q] = aqq; A[p][q] = 0; A[q][p] = 0;
    const r = 3 - p - q;
    const arp = c * A[r][p] - s * A[r][q];
    const arq = s * A[r][p] + c * A[r][q];
    A[r][p] = arp; A[p][r] = arp; A[r][q] = arq; A[q][r] = arq;
    for (let i = 0; i < 3; i++) {
      const vip = c * V[i][p] - s * V[i][q];
      const viq = s * V[i][p] + c * V[i][q];
      V[i][p] = vip; V[i][q] = viq;
    }
  }
  let minIdx = 0;
  if (A[1][1] < A[minIdx][minIdx]) minIdx = 1;
  if (A[2][2] < A[minIdx][minIdx]) minIdx = 2;
  const nx = V[0][minIdx], ny = V[1][minIdx], nz = V[2][minIdx];
  const nLen = Math.hypot(nx, ny, nz) || 1;
  const normal: ScanPoint3 = [nx / nLen, ny / nLen, nz / nLen];

  let sumSq = 0, maxErr = 0;
  for (const p of points) {
    const d = Math.abs((p[0] - cx) * normal[0] + (p[1] - cy) * normal[1] + (p[2] - cz) * normal[2]);
    sumSq += d * d;
    if (d > maxErr) maxErr = d;
  }
  return {
    kind: 'plane',
    origin: [cx, cy, cz],
    normal,
    rmsErrorMM: Math.sqrt(sumSq * inv),
    maxErrorMM: maxErr,
  };
}

/**
 * Fits a least-squares sphere to a 3D scan point cloud via linear algebraic normal equations (Kasa fit).
 */
export function fitSphereFromPointCloud(points: readonly ScanPoint3[]): FittedSpherePrimitive {
  if (points.length < 4) throw new Error('Sphere fitting requires at least 4 points');
  // Solve M * [2cx, 2cy, 2cz, r^2 - c^2]^T = b via 4x4 Gaussian elimination
  const M = Array.from({ length: 4 }, () => new Float64Array(5));
  for (const [x, y, z] of points) {
    const row = [x, y, z, 1];
    const rhs = x * x + y * y + z * z;
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) M[r][c] += row[r] * row[c];
      M[r][4] += row[r] * rhs;
    }
  }
  for (let i = 0; i < 4; i++) {
    let piv = i;
    for (let r = i + 1; r < 4; r++) if (Math.abs(M[r][i]) > Math.abs(M[piv][i])) piv = r;
    if (piv !== i) { const tmp = M[i]; M[i] = M[piv]; M[piv] = tmp; }
    const diag = M[i][i] || 1e-12;
    for (let c = i; c <= 4; c++) M[i][c] /= diag;
    for (let r = 0; r < 4; r++) {
      if (r === i) continue;
      const f = M[r][i];
      for (let c = i; c <= 4; c++) M[r][c] -= f * M[i][c];
    }
  }
  const cx = M[0][4] * 0.5;
  const cy = M[1][4] * 0.5;
  const cz = M[2][4] * 0.5;
  const radiusMM = Math.sqrt(Math.max(0, M[3][4] + cx * cx + cy * cy + cz * cz));

  let sumSq = 0, maxErr = 0;
  for (const [x, y, z] of points) {
    const err = Math.abs(Math.hypot(x - cx, y - cy, z - cz) - radiusMM);
    sumSq += err * err;
    if (err > maxErr) maxErr = err;
  }
  return {
    kind: 'sphere',
    center: [cx, cy, cz],
    radiusMM,
    rmsErrorMM: Math.sqrt(sumSq / points.length),
    maxErrorMM: maxErr,
  };
}

/**
 * Computes signed point-to-primitive deviation heatmap statistics for reverse-engineering QA.
 */
export function computeScanDeviationHeatmap(
  points: readonly ScanPoint3[],
  primitive: FittedPlanePrimitive | FittedSpherePrimitive,
  toleranceMM = 0.05,
): ScanDeviationHeatmap {
  const signed: number[] = [];
  let minS = Infinity, maxS = -Infinity, sumSq = 0, maxAbs = 0, inTol = 0;
  for (const p of points) {
    const d = primitive.kind === 'plane'
      ? (p[0] - primitive.origin[0]) * primitive.normal[0]
        + (p[1] - primitive.origin[1]) * primitive.normal[1]
        + (p[2] - primitive.origin[2]) * primitive.normal[2]
      : Math.hypot(p[0] - primitive.center[0], p[1] - primitive.center[1], p[2] - primitive.center[2]) - primitive.radiusMM;
    signed.push(d);
    if (d < minS) minS = d;
    if (d > maxS) maxS = d;
    const ad = Math.abs(d);
    sumSq += d * d;
    if (ad > maxAbs) maxAbs = ad;
    if (ad <= toleranceMM) inTol++;
  }
  const n = points.length || 1;
  return {
    sampleCount: points.length,
    signedDistancesMM: signed,
    minSignedMM: points.length ? minS : 0,
    maxSignedMM: points.length ? maxS : 0,
    rmsMM: Math.sqrt(sumSq / n),
    maxAbsMM: maxAbs,
    inToleranceRatio: points.length ? inTol / points.length : 1,
    toleranceMM,
  };
}
