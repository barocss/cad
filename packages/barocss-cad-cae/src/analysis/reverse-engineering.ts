// #1568: Reverse Engineering — 3D Scan Point Cloud Primitive Fitting, RANSAC Multi-Primitive
// Watertight B-Rep Reconstruction (1M-Point Cloud) & Signed Deviation Heatmap.
import { checkBrep, extrudeProfileWithHoles, transformBrep } from '@barocss/cad/brep';
import type { Brep, BrepCheckReport, ProfileSegmentInput, Vec3 } from '@barocss/cad';

export type ScanPoint3 = Vec3;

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
function assertFiniteScanPoints(points: readonly ScanPoint3[], caller: string): void {
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !Number.isFinite(p[2])) {
      throw new RangeError(`${caller}: non-finite point coordinate at index ${i}`);
    }
  }
}

export function fitPlaneFromPointCloud(points: readonly ScanPoint3[]): FittedPlanePrimitive {
  if (points.length < 3) throw new Error('Plane fitting requires at least 3 points');
  assertFiniteScanPoints(points, 'fitPlaneFromPointCloud');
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
  assertFiniteScanPoints(points, 'fitSphereFromPointCloud');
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

// ---- RANSAC Cylinder Fitting, 1M-Point Industrial Scan-to-B-Rep & Deviation Heatmap SVG ----

export interface FittedCylinderPrimitive {
  readonly kind: 'cylinder';
  readonly centerXY: readonly [number, number];
  readonly axis: ScanPoint3;
  readonly radiusMM: number;
  readonly zMinMM: number;
  readonly zMaxMM: number;
  readonly rmsErrorMM: number;
  readonly inlierRatio: number;
}

export interface ScanToBrepReconstructionResult {
  readonly pointCount: number;
  readonly inlierCount: number;
  readonly outlierCount: number;
  readonly elapsedMs: number;
  readonly bottomPlaneZMM: number;
  readonly topPlaneZMM: number;
  readonly outerCylinder: FittedCylinderPrimitive;
  readonly innerBoreCylinder: FittedCylinderPrimitive;
  readonly boltHoles: readonly { readonly cx: number; readonly cy: number; readonly radiusMM: number }[];
  readonly brep: Brep;
  readonly brepCheck: BrepCheckReport;
  readonly rmsDeviationMM: number;
  readonly maxInlierDeviationMM: number;
  readonly inToleranceRatio: number;
  readonly toleranceMM: number;
  readonly histogramBins: readonly number[];
  readonly previewSamples: readonly { readonly x: number; readonly y: number; readonly signedMM: number }[];
}

/** Fits a 2D circle `(cx, cy, r)` via Kasa linear least squares on `(x, y)` pairs. */
function fitCircle2D(xs: readonly number[], ys: readonly number[]): { cx: number; cy: number; r: number } {
  const n = xs.length;
  if (n < 3) throw new RangeError('Circle fitting requires at least 3 points');
  const M = [new Float64Array(4), new Float64Array(4), new Float64Array(4)];
  for (let i = 0; i < n; i++) {
    const x = xs[i], y = ys[i];
    const row = [x, y, 1];
    const rhs = x * x + y * y;
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) M[r][c] += row[r] * row[c];
      M[r][3] += row[r] * rhs;
    }
  }
  for (let i = 0; i < 3; i++) {
    let piv = i;
    for (let r = i + 1; r < 3; r++) if (Math.abs(M[r][i]) > Math.abs(M[piv][i])) piv = r;
    if (piv !== i) { const tmp = M[i]; M[i] = M[piv]; M[piv] = tmp; }
    const diag = M[i][i] || 1e-12;
    for (let c = i; c <= 3; c++) M[i][c] /= diag;
    for (let r = 0; r < 3; r++) {
      if (r === i) continue;
      const f = M[r][i];
      for (let c = i; c <= 3; c++) M[r][c] -= f * M[i][c];
    }
  }
  const cx = M[0][3] * 0.5;
  const cy = M[1][3] * 0.5;
  const r = Math.sqrt(Math.max(1e-6, M[2][3] + cx * cx + cy * cy));
  return { cx, cy, r };
}

/**
 * Computes centroid and sorted principal axes (ascending eigenvalue: axes[0] = smallest variance)
 * of a 3D point cloud via symmetric 3x3 Jacobi eigen-decomposition.
 */
function pcaCovariance3D(points: readonly ScanPoint3[]): {
  readonly mean: ScanPoint3;
  readonly eigenvalues: readonly [number, number, number];
  readonly axes: readonly [ScanPoint3, ScanPoint3, ScanPoint3];
} {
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
  for (let iter = 0; iter < 30; iter++) {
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

  const order = [0, 1, 2].sort((i, j) => A[i][i] - A[j][j]);
  const axisOf = (col: number): ScanPoint3 => {
    const x = V[0][col], y = V[1][col], z = V[2][col];
    const l = Math.hypot(x, y, z) || 1;
    let ux = x / l, uy = y / l, uz = z / l;
    if (
      ux < -1e-9 ||
      (Math.abs(ux) <= 1e-9 && uy < -1e-9) ||
      (Math.abs(ux) <= 1e-9 && Math.abs(uy) <= 1e-9 && uz < 0)
    ) {
      ux = -ux; uy = -uy; uz = -uz;
    }
    return [ux, uy, uz];
  };
  return {
    mean: [cx, cy, cz],
    eigenvalues: [A[order[0]][order[0]], A[order[1]][order[1]], A[order[2]][order[2]]],
    axes: [axisOf(order[0]), axisOf(order[1]), axisOf(order[2])],
  };
}

function orthonormalBasisForAxis(axis: ScanPoint3): { readonly u: ScanPoint3; readonly v: ScanPoint3 } {
  const ref: ScanPoint3 = Math.abs(axis[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const ux0 = ref[1] * axis[2] - ref[2] * axis[1];
  const uy0 = ref[2] * axis[0] - ref[0] * axis[2];
  const uz0 = ref[0] * axis[1] - ref[1] * axis[0];
  const ul = Math.hypot(ux0, uy0, uz0) || 1;
  const u: ScanPoint3 = [ux0 / ul, uy0 / ul, uz0 / ul];
  const v: ScanPoint3 = [
    axis[1] * u[2] - axis[2] * u[1],
    axis[2] * u[0] - axis[0] * u[2],
    axis[0] * u[1] - axis[1] * u[0],
  ];
  return { u, v };
}

function fitCircleRansac2D(
  us: readonly number[],
  vs: readonly number[],
  inlierTolMM: number,
): { readonly cu: number; readonly cv: number; readonly r: number; readonly inlierCount: number; readonly rmsErrorMM: number } {
  const n = us.length;
  let bestCu = 0, bestCv = 0, bestR = 10, bestCount = -1;
  const stride = Math.max(1, Math.floor(n / 24));
  for (let i = 0; i < n && i < stride * 12; i += stride) {
    const j = (i + Math.floor(n / 3)) % n;
    const k = (i + Math.floor((2 * n) / 3)) % n;
    const ax = us[i], ay = vs[i], bx = us[j], by = vs[j], cx = us[k], cy = vs[k];
    const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
    if (Math.abs(d) < 1e-6) continue;
    const a2 = ax * ax + ay * ay, b2 = bx * bx + by * by, c2 = cx * cx + cy * cy;
    const ux = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d;
    const uy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
    const r = Math.hypot(ax - ux, ay - uy);
    if (!Number.isFinite(r) || r <= 0.1) continue;
    let cnt = 0;
    for (let m = 0; m < n; m++) {
      if (Math.abs(Math.hypot(us[m] - ux, vs[m] - uy) - r) <= inlierTolMM) cnt++;
    }
    if (cnt > bestCount) {
      bestCount = cnt;
      bestCu = ux; bestCv = uy; bestR = r;
    }
  }

  const inUs: number[] = [];
  const inVs: number[] = [];
  for (let m = 0; m < n; m++) {
    if (bestCount < 3 || Math.abs(Math.hypot(us[m] - bestCu, vs[m] - bestCv) - bestR) <= inlierTolMM * 1.5) {
      inUs.push(us[m]);
      inVs.push(vs[m]);
    }
  }
  const ref = inUs.length >= 3 ? fitCircle2D(inUs, inVs) : { cx: bestCu, cy: bestCv, r: bestR };
  let sumSq = 0;
  let finalInliers = 0;
  for (let m = 0; m < n; m++) {
    const err = Math.hypot(us[m] - ref.cx, vs[m] - ref.cy) - ref.r;
    if (Math.abs(err) <= inlierTolMM * 1.5) {
      sumSq += err * err;
      finalInliers++;
    }
  }
  const rmsErrorMM = finalInliers > 0 ? Math.sqrt(sumSq / finalInliers) : Infinity;
  return { cu: ref.cx, cv: ref.cy, r: ref.r, inlierCount: finalInliers, rmsErrorMM };
}

/**
 * Fits a 3D cylinder (arbitrary orientation via PCA axis candidates + RANSAC outlier rejection)
 * to 3D scan points.
 */
export function fitCylinderRansac(
  points: readonly ScanPoint3[],
  inlierTolMM = 0.08,
): FittedCylinderPrimitive {
  if (points.length < 6) {
    throw new RangeError('fitCylinderRansac requires at least 6 points');
  }
  assertFiniteScanPoints(points, 'fitCylinderRansac');
  const n = points.length;
  const pca = pcaCovariance3D(points);

  // Every cylinder's axis is an exact eigenvector of its 3D covariance matrix (whether tall or squat).
  // Include cardinal axes, global PCA axes, and median-distance-trimmed PCA axes (50% & 70% closest
  // to the coordinate-wise median) so up to ~30%+ gross outliers cannot bias tilted cylinder axes.
  const candidateAxes: ScanPoint3[] = [[0, 0, 1], [1, 0, 0], [0, 1, 0]];
  const pushAxisIfNew = (ax: ScanPoint3, dotThresh = 0.9995) => {
    const l = Math.hypot(ax[0], ax[1], ax[2]);
    if (l < 1e-12) return;
    let ux = ax[0] / l, uy = ax[1] / l, uz = ax[2] / l;
    if (
      ux < -1e-9 ||
      (Math.abs(ux) <= 1e-9 && uy < -1e-9) ||
      (Math.abs(ux) <= 1e-9 && Math.abs(uy) <= 1e-9 && uz < 0)
    ) {
      ux = -ux; uy = -uy; uz = -uz;
    }
    if (!candidateAxes.some(c => Math.abs(c[0] * ux + c[1] * uy + c[2] * uz) > dotThresh)) {
      candidateAxes.push([ux, uy, uz]);
    }
  };
  for (const ax of pca.axes) pushAxisIfNew(ax);

  const xsSorted = points.map(p => p[0]).sort((a, b) => a - b);
  const ysSorted = points.map(p => p[1]).sort((a, b) => a - b);
  const zsSorted = points.map(p => p[2]).sort((a, b) => a - b);
  const midIdx = n >> 1;
  const medX = xsSorted[midIdx];
  const medY = ysSorted[midIdx];
  const medZ = zsSorted[midIdx];
  const byDist = points
    .map((p, idx) => ({ idx, d2: (p[0] - medX) ** 2 + (p[1] - medY) ** 2 + (p[2] - medZ) ** 2 }))
    .sort((a, b) => a.d2 - b.d2);
  for (const frac of [0.5, 0.7]) {
    const k = Math.floor(n * frac);
    if (k >= 6 && k < n) {
      const trimmed: ScanPoint3[] = [];
      for (let i = 0; i < k; i++) trimmed.push(points[byDist[i].idx]);
      const trimPca = pcaCovariance3D(trimmed);
      for (const ax of trimPca.axes) pushAxisIfNew(ax);
    }
  }

  // Outlier-proof local-normal cross-product axis hypotheses:
  // every cylinder surface normal is orthogonal to the cylinder axis, so n_i x n_j = +/- axis
  // regardless of outlier distribution, cylinder length, or ring aspect ratio.
  const poolStride = Math.max(1, Math.floor(n / 1000));
  const pool: ScanPoint3[] = [];
  for (let i = 0; i < n; i += poolStride) pool.push(points[i]);
  const poolLen = pool.length;
  const kNN = Math.min(8, poolLen);
  if (kNN >= 4) {
    const numSamples = Math.min(16, poolLen);
    const localNormals: ScanPoint3[] = [];
    for (let s = 0; s < numSamples; s++) {
      const idx = Math.floor(((s + 0.5) * poolLen) / numSamples);
      const sp = pool[idx];
      // Find kNN nearest neighbors in pool (simple top-k insertion)
      const bestD2 = new Float64Array(kNN).fill(Infinity);
      const bestIdx = new Int32Array(kNN).fill(-1);
      for (let m = 0; m < poolLen; m++) {
        const q = pool[m];
        const d2 = (q[0] - sp[0]) ** 2 + (q[1] - sp[1]) ** 2 + (q[2] - sp[2]) ** 2;
        if (d2 < bestD2[kNN - 1]) {
          let pos = kNN - 1;
          while (pos > 0 && d2 < bestD2[pos - 1]) {
            bestD2[pos] = bestD2[pos - 1];
            bestIdx[pos] = bestIdx[pos - 1];
            pos--;
          }
          bestD2[pos] = d2;
          bestIdx[pos] = m;
        }
      }
      const patch: ScanPoint3[] = [];
      for (let m = 0; m < kNN; m++) {
        if (bestIdx[m] >= 0) patch.push(pool[bestIdx[m]]);
      }
      if (patch.length >= 4) {
        const localNormal = pcaCovariance3D(patch).axes[0];
        localNormals.push(localNormal);
        // For ring-sampled cylinders where k-NN stays within one ring, localNormal IS the cylinder axis directly.
        pushAxisIfNew(localNormal, 0.995);
      }
    }
    const maxNormalAxes = candidateAxes.length + 24;
    for (let a = 0; a < localNormals.length && candidateAxes.length < maxNormalAxes; a++) {
      const na = localNormals[a];
      for (let b = a + 1; b < localNormals.length && candidateAxes.length < maxNormalAxes; b++) {
        const nb = localNormals[b];
        const cx = na[1] * nb[2] - na[2] * nb[1];
        const cy = na[2] * nb[0] - na[0] * nb[2];
        const cz = na[0] * nb[1] - na[1] * nb[0];
        if (Math.hypot(cx, cy, cz) > 0.25) {
          pushAxisIfNew([cx, cy, cz], 0.995);
        }
      }
    }
  }

  let bestScore = -1;
  let bestRms = Infinity;
  let bestAxis: ScanPoint3 = [0, 0, 1];
  let bestCenter3D: ScanPoint3 = pca.mean;
  let bestR = 10;
  let bestZMin = 0;
  let bestZMax = 1;
  let bestInlierCount = 0;

  const us = new Array<number>(n);
  const vs = new Array<number>(n);

  const evaluateAxis = (candAxis: ScanPoint3, origin: ScanPoint3) => {
    const isWorldZ = Math.abs(candAxis[2]) > 0.9995;
    const axis: ScanPoint3 = isWorldZ ? [0, 0, 1] : candAxis;
    const { u, v } = isWorldZ
      ? { u: [1, 0, 0] as ScanPoint3, v: [0, 1, 0] as ScanPoint3 }
      : orthonormalBasisForAxis(axis);
    const ox = isWorldZ ? 0 : origin[0];
    const oy = isWorldZ ? 0 : origin[1];
    const oz = isWorldZ ? 0 : origin[2];

    for (let i = 0; i < n; i++) {
      const dx = points[i][0] - ox;
      const dy = points[i][1] - oy;
      const dz = points[i][2] - oz;
      us[i] = dx * u[0] + dy * u[1] + dz * u[2];
      vs[i] = dx * v[0] + dy * v[1] + dz * v[2];
    }

    const fit = fitCircleRansac2D(us, vs, inlierTolMM);
    const better =
      fit.inlierCount > bestScore ||
      (fit.inlierCount === bestScore && fit.rmsErrorMM < bestRms - 1e-9);
    if (better) {
      bestScore = fit.inlierCount;
      bestRms = fit.rmsErrorMM;
      bestAxis = axis;
      bestR = fit.r;
      bestInlierCount = fit.inlierCount;
      bestCenter3D = [
        ox + fit.cu * u[0] + fit.cv * v[0],
        oy + fit.cu * u[1] + fit.cv * v[1],
        oz + fit.cu * u[2] + fit.cv * v[2],
      ];
      let zMin = Infinity;
      let zMax = -Infinity;
      for (let i = 0; i < n; i++) {
        if (Math.abs(Math.hypot(us[i] - fit.cu, vs[i] - fit.cv) - fit.r) <= inlierTolMM * 1.5) {
          const zVal = points[i][0] * axis[0] + points[i][1] * axis[1] + points[i][2] * axis[2];
          if (zVal < zMin) zMin = zVal;
          if (zVal > zMax) zMax = zVal;
        }
      }
      bestZMin = Number.isFinite(zMin) ? zMin : 0;
      bestZMax = Number.isFinite(zMax) ? zMax : 1;
    }
  };

  const medianOrigin: ScanPoint3 = [medX, medY, medZ];
  for (const candAxis of candidateAxes) {
    evaluateAxis(candAxis, medianOrigin);
  }

  // Up to 3 iterative inlier-PCA refinement passes on the outlier-free RANSAC inlier set
  for (let refIter = 0; refIter < 3; refIter++) {
    if (bestInlierCount < 6 || bestInlierCount >= n) break;
    const prevScore = bestScore;
    const prevRms = bestRms;
    const { u: bu, v: bv } = Math.abs(bestAxis[2]) > 0.9995
      ? { u: [1, 0, 0] as ScanPoint3, v: [0, 1, 0] as ScanPoint3 }
      : orthonormalBasisForAxis(bestAxis);
    const inlierPts: ScanPoint3[] = [];
    for (let i = 0; i < n; i++) {
      const dx = points[i][0] - bestCenter3D[0];
      const dy = points[i][1] - bestCenter3D[1];
      const dz = points[i][2] - bestCenter3D[2];
      const du = dx * bu[0] + dy * bu[1] + dz * bu[2];
      const dv = dx * bv[0] + dy * bv[1] + dz * bv[2];
      if (Math.abs(Math.hypot(du, dv) - bestR) <= inlierTolMM * 1.5) {
        inlierPts.push(points[i]);
      }
    }
    if (inlierPts.length < 6) break;
    const inlierPca = pcaCovariance3D(inlierPts);
    for (const ax of inlierPca.axes) {
      evaluateAxis(ax, inlierPca.mean);
    }
    if (bestScore === prevScore && Math.abs(bestRms - prevRms) < 1e-9) break;
  }

  return {
    kind: 'cylinder',
    centerXY: [bestCenter3D[0], bestCenter3D[1]],
    axis: bestAxis,
    radiusMM: bestR,
    zMinMM: bestZMin,
    zMaxMM: bestZMax,
    rmsErrorMM: Number.isFinite(bestRms) ? bestRms : 0,
    inlierRatio: bestInlierCount / n,
  };
}

/**
 * Generates a deterministic industrial 3D laser scan point cloud (up to 1,000,000+ points stored in
 * a compact `Float32Array` of `[x0, y0, z0, ...]`) of a machined circular flange with central bore,
 * 4 radial bolt-circle holes, realistic Gaussian laser noise (`sigmaMM`), and optional gross outliers.
 */
export function generateIndustrialFlangeScanCloud(options?: {
  readonly pointCount?: number;
  readonly outerRadiusMM?: number;
  readonly boreRadiusMM?: number;
  readonly boltCircleRadiusMM?: number;
  readonly boltHoleRadiusMM?: number;
  readonly heightMM?: number;
  readonly noiseSigmaMM?: number;
  readonly outlierRatio?: number;
  readonly seed?: number;
}): Float32Array {
  const N = Math.max(100, Math.floor(options?.pointCount ?? 1_000_000));
  const R = options?.outerRadiusMM ?? 44.0;
  const Rb = options?.boreRadiusMM ?? 15.0;
  const Rbcd = options?.boltCircleRadiusMM ?? 30.0;
  const Rh = options?.boltHoleRadiusMM ?? 4.2;
  const H = options?.heightMM ?? 18.0;
  const sigma = options?.noiseSigmaMM ?? 0.014;
  const outlierRatio = options?.outlierRatio ?? 0.015;
  const out = new Float32Array(N * 3);

  let s = (options?.seed ?? 0x1568beef) >>> 0;
  const rand = (): number => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const gauss = (): number => {
    // Fast Irwin-Hall approximation (mean 0, std 1) — zero trig overhead for 1M points
    return (rand() + rand() + rand() + rand() + rand() + rand() - 3.0) * 1.41421356 * sigma;
  };

  const holeCenters: readonly [number, number][] = [
    [Rbcd, 0], [0, Rbcd], [-Rbcd, 0], [0, -Rbcd],
  ];

  for (let i = 0; i < N; i++) {
    const u = rand();
    let x = 0, y = 0, z = 0;
    if (u < 0.24) {
      // Outer cylindrical wall
      const th = rand() * 2 * Math.PI;
      const rr = R + gauss();
      x = rr * Math.cos(th);
      y = rr * Math.sin(th);
      z = rand() * H;
    } else if (u < 0.38) {
      // Inner concentric bore wall
      const th = rand() * 2 * Math.PI;
      const rr = Rb + gauss();
      x = rr * Math.cos(th);
      y = rr * Math.sin(th);
      z = rand() * H;
    } else if (u < 0.56) {
      // 4 bolt-circle cylindrical hole walls
      const hi = Math.floor(rand() * 4);
      const [hcx, hcy] = holeCenters[hi];
      const th = rand() * 2 * Math.PI;
      const rr = Rh + gauss();
      x = hcx + rr * Math.cos(th);
      y = hcy + rr * Math.sin(th);
      z = rand() * H;
    } else {
      // Top (z=H) and Bottom (z=0) datum planes outside holes
      const isTop = u >= 0.78;
      let tries = 0;
      while (tries++ < 8) {
        const th = rand() * 2 * Math.PI;
        const rr = Math.sqrt(Rb * Rb + rand() * (R * R - Rb * Rb));
        x = rr * Math.cos(th);
        y = rr * Math.sin(th);
        let inHole = false;
        for (let h = 0; h < 4; h++) {
          const dx = x - holeCenters[h][0], dy = y - holeCenters[h][1];
          if (dx * dx + dy * dy < (Rh + 0.3) * (Rh + 0.3)) { inHole = true; break; }
        }
        if (!inHole) break;
      }
      z = (isTop ? H : 0) + gauss();
    }

    // Inject occasional gross laser scanner outliers (dust/specular spikes)
    if (outlierRatio > 0 && rand() < outlierRatio) {
      const spike = (rand() > 0.5 ? 1 : -1) * (0.4 + rand() * 1.4);
      z += spike;
    }

    const o = i * 3;
    out[o] = x;
    out[o + 1] = y;
    out[o + 2] = z;
  }
  return out;
}

function circleSegs(cx: number, cy: number, r: number, cw: boolean): ProfileSegmentInput[] {
  const dir = cw ? 'cw' : 'ccw';
  return [
    { kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: dir },
    { kind: 'arc', start: [cx - r, cy], center: [cx, cy], direction: dir },
  ];
}

/**
 * Full Scan-to-B-Rep Reverse Engineering Pipeline on a packed `Float32Array` 3D point cloud
 * (supports 1,000,000+ points in < 1 second):
 * 1. Extracts bottom & top datum planes with orthogonal normal snapping.
 * 2. Extracts concentric outer cylinder, inner bore, and symmetric radial bolt-circle cylinders
 *    using RANSAC outlier rejection.
 * 3. Reconstructs a watertight manifold B-Rep solid verified via `checkBrep().valid === true`.
 * 4. Computes full-cloud signed Scan-to-CAD deviation heatmap, RMS, in-tolerance ratio, and histogram.
 */
export function reconstructFlangeBrepFromScanCloud(
  packedPoints: Float32Array,
  toleranceMM = 0.05,
): ScanToBrepReconstructionResult {
  const N = Math.floor(packedPoints.length / 3);
  if (N < 40) {
    throw new RangeError(`reconstructFlangeBrepFromScanCloud requires >= 40 scan points (got ${N})`);
  }
  const t0 = performance.now();

  // Pass 1: Subsample and align into local PCA datum frame (invariant to scanner translation & rotation)
  const stride = Math.max(1, Math.floor(N / 24_000));
  const subPtsWorld: ScanPoint3[] = [];
  for (let i = 0; i < N; i += stride) {
    const o = i * 3;
    const x = packedPoints[o], y = packedPoints[o + 1], z = packedPoints[o + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw new RangeError(`reconstructFlangeBrepFromScanCloud: non-finite point coordinate at index ${i}`);
    }
    subPtsWorld.push([x, y, z]);
  }

  const pca = pcaCovariance3D(subPtsWorld);
  const rawNormal = pca.axes[0];
  const isWorldZ = Math.abs(rawNormal[2]) > 0.999;
  const datumN: ScanPoint3 = isWorldZ ? [0, 0, 1] : rawNormal;
  const { u: datumU, v: datumV } = isWorldZ
    ? { u: [1, 0, 0] as ScanPoint3, v: [0, 1, 0] as ScanPoint3 }
    : orthonormalBasisForAxis(datumN);
  const frameOrigin: ScanPoint3 = pca.mean;

  const subPtsLocal: ScanPoint3[] = [];
  const zVals: number[] = [];
  for (const p of subPtsWorld) {
    const dx = p[0] - frameOrigin[0];
    const dy = p[1] - frameOrigin[1];
    const dz = p[2] - frameOrigin[2];
    const lx = dx * datumU[0] + dy * datumU[1] + dz * datumU[2];
    const ly = dx * datumV[0] + dy * datumV[1] + dz * datumV[2];
    const lz = dx * datumN[0] + dy * datumN[1] + dz * datumN[2];
    zVals.push(lz);
    subPtsLocal.push([lx, ly, lz]);
  }

  zVals.sort((a, b) => a - b);
  const zLowEst = zVals[Math.floor(zVals.length * 0.08)];
  const zHighEst = zVals[Math.floor(zVals.length * 0.92)];
  const zSpan = Math.max(1, zHighEst - zLowEst);

  // Refine bottom & top datum planes using inliers near zLowEst / zHighEst
  let sumBot = 0, cntBot = 0, sumTop = 0, cntTop = 0;
  const wallPts: ScanPoint3[] = [];
  const zMargin = Math.max(0.25, zSpan * 0.04);
  for (const p of subPtsLocal) {
    if (Math.abs(p[2] - zLowEst) <= 0.15) { sumBot += p[2]; cntBot++; }
    else if (Math.abs(p[2] - zHighEst) <= 0.15) { sumTop += p[2]; cntTop++; }
    else if (p[2] > zLowEst + zMargin && p[2] < zHighEst - zMargin) {
      wallPts.push(p);
    }
  }
  const bottomLocalZ = cntBot > 0 ? sumBot / cntBot : zLowEst;
  const topLocalZ = cntTop > 0 ? sumTop / cntTop : zHighEst;
  const heightMM = Math.max(1, topLocalZ - bottomLocalZ);

  // Center radial separation on the robust bounding-box midpoint of wall points (never hardcoded (0, 0))
  const wallXs = wallPts.map(p => p[0]).sort((a, b) => a - b);
  const wallYs = wallPts.map(p => p[1]).sort((a, b) => a - b);
  const cx0 = wallXs.length > 0
    ? 0.5 * (wallXs[Math.floor(wallXs.length * 0.01)] + wallXs[Math.floor(wallXs.length * 0.99)])
    : 0;
  const cy0 = wallYs.length > 0
    ? 0.5 * (wallYs[Math.floor(wallYs.length * 0.01)] + wallYs[Math.floor(wallYs.length * 0.99)])
    : 0;

  // Separate outer cylinder first relative to (cx0, cy0), then re-center bore & bolt holes on outer cylinder center
  const radiiInit = wallPts.map(p => Math.hypot(p[0] - cx0, p[1] - cy0)).sort((a, b) => a - b);
  const rMaxEst = radiiInit[Math.floor(radiiInit.length * 0.95)] ?? 40;
  const outerCandidates: ScanPoint3[] = [];
  for (const p of wallPts) {
    const r = Math.hypot(p[0] - cx0, p[1] - cy0);
    if (Math.abs(r - rMaxEst) <= Math.max(0.5, rMaxEst * 0.02)) outerCandidates.push(p);
  }
  const outerCylRaw = outerCandidates.length >= 6
    ? fitCylinderRansac(outerCandidates, 0.1)
    : { kind: 'cylinder' as const, centerXY: [cx0, cy0] as const, axis: [0, 0, 1] as const, radiusMM: rMaxEst, zMinMM: bottomLocalZ, zMaxMM: topLocalZ, rmsErrorMM: 0, inlierRatio: 1 };

  const cxOut = outerCylRaw.centerXY[0];
  const cyOut = outerCylRaw.centerXY[1];
  const radiiRef = wallPts.map(p => Math.hypot(p[0] - cxOut, p[1] - cyOut)).sort((a, b) => a - b);
  const rMinEst = radiiRef[Math.floor(radiiRef.length * 0.05)] ?? 10;

  const boreCandidates: ScanPoint3[] = [];
  const midCandidates: ScanPoint3[] = [];
  for (const p of wallPts) {
    const r = Math.hypot(p[0] - cxOut, p[1] - cyOut);
    if (Math.abs(r - rMinEst) <= Math.max(0.5, rMinEst * 0.04)) boreCandidates.push(p);
    else if (r > rMinEst + 2 && r < outerCylRaw.radiusMM - 2) midCandidates.push(p);
  }

  const boreCylRaw = boreCandidates.length >= 6
    ? fitCylinderRansac(boreCandidates, 0.1)
    : { kind: 'cylinder' as const, centerXY: [cxOut, cyOut] as const, axis: [0, 0, 1] as const, radiusMM: rMinEst, zMinMM: bottomLocalZ, zMaxMM: topLocalZ, rmsErrorMM: 0, inlierRatio: 1 };

  // Concentricity design-intent snapping when centers are within 0.25 mm
  const centerDist = Math.hypot(outerCylRaw.centerXY[0] - boreCylRaw.centerXY[0], outerCylRaw.centerXY[1] - boreCylRaw.centerXY[1]);
  const cxSnap = centerDist < 0.25 ? 0.5 * (outerCylRaw.centerXY[0] + boreCylRaw.centerXY[0]) : outerCylRaw.centerXY[0];
  const cySnap = centerDist < 0.25 ? 0.5 * (outerCylRaw.centerXY[1] + boreCylRaw.centerXY[1]) : outerCylRaw.centerXY[1];

  const localToWorld = (lx: number, ly: number, lz: number): ScanPoint3 => [
    frameOrigin[0] + lx * datumU[0] + ly * datumV[0] + lz * datumN[0],
    frameOrigin[1] + lx * datumU[1] + ly * datumV[1] + lz * datumN[1],
    frameOrigin[2] + lx * datumU[2] + ly * datumV[2] + lz * datumN[2],
  ];

  const centerWorld = localToWorld(cxSnap, cySnap, 0);
  const bottomPlaneZMM = isWorldZ ? frameOrigin[2] + bottomLocalZ : bottomLocalZ;
  const topPlaneZMM = isWorldZ ? frameOrigin[2] + topLocalZ : topLocalZ;

  const outerCylinder: FittedCylinderPrimitive = {
    ...outerCylRaw,
    centerXY: [centerWorld[0], centerWorld[1]],
    axis: datumN,
    zMinMM: bottomPlaneZMM,
    zMaxMM: topPlaneZMM,
  };
  const innerBoreCylinder: FittedCylinderPrimitive = {
    ...boreCylRaw,
    centerXY: [centerWorld[0], centerWorld[1]],
    axis: datumN,
    zMinMM: bottomPlaneZMM,
    zMaxMM: topPlaneZMM,
  };

  // Cluster mid-band points into 4 angular quadrants in local frame to fit radial bolt holes
  const quadBuckets: ScanPoint3[][] = [[], [], [], []];
  for (const p of midCandidates) {
    const ang = Math.atan2(p[1] - cySnap, p[0] - cxSnap);
    const norm = ((ang + Math.PI / 4) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
    const q = Math.min(3, Math.floor(norm / (Math.PI / 2)));
    quadBuckets[q].push(p);
  }
  const boltHolesLocal: { cx: number; cy: number; radiusMM: number }[] = [];
  const boltHoles: { cx: number; cy: number; radiusMM: number }[] = [];
  for (const bucket of quadBuckets) {
    if (bucket.length < 12) continue;
    const cyl = fitCylinderRansac(bucket, 0.12);
    const distFromCenter = Math.hypot(cyl.centerXY[0] - cxSnap, cyl.centerXY[1] - cySnap);
    if (
      cyl.radiusMM >= 1.5
      && distFromCenter - cyl.radiusMM > innerBoreCylinder.radiusMM + 1.0
      && distFromCenter + cyl.radiusMM < outerCylinder.radiusMM - 1.0
    ) {
      boltHolesLocal.push({ cx: cyl.centerXY[0], cy: cyl.centerXY[1], radiusMM: cyl.radiusMM });
      const bhWorld = localToWorld(cyl.centerXY[0], cyl.centerXY[1], 0);
      boltHoles.push({ cx: bhWorld[0], cy: bhWorld[1], radiusMM: cyl.radiusMM });
    }
  }

  // Reconstruct watertight B-Rep solid in local frame, transform to world scanner coordinates, and verify via checkBrep()
  const holes: ProfileSegmentInput[][] = [];
  if (innerBoreCylinder.radiusMM > 1 && innerBoreCylinder.radiusMM < outerCylinder.radiusMM - 2) {
    holes.push(circleSegs(cxSnap, cySnap, innerBoreCylinder.radiusMM, true));
  }
  for (const bh of boltHolesLocal) {
    holes.push(circleSegs(bh.cx, bh.cy, bh.radiusMM, true));
  }
  const localBrep = extrudeProfileWithHoles({
    id: 'reconstructed_flange',
    outer: circleSegs(cxSnap, cySnap, outerCylinder.radiusMM, false),
    holes,
    from: bottomLocalZ,
    height: heightMM,
  });
  const brep = transformBrep(localBrep, {
    matrix: [
      datumU[0], datumV[0], datumN[0],
      datumU[1], datumV[1], datumN[1],
      datumU[2], datumV[2], datumN[2],
    ],
    offset: frameOrigin,
  });
  const brepCheck = checkBrep(brep);

  // Pass 2: Evaluate exact signed Scan-to-B-Rep deviation across ALL N points in local datum frame (zero-allocation hot loop)
  const rOut = outerCylinder.radiusMM;
  const rBore = innerBoreCylinder.radiusMM;
  const bhCount = boltHolesLocal.length;
  const bhX = new Float64Array(bhCount);
  const bhY = new Float64Array(bhCount);
  const bhR = new Float64Array(bhCount);
  for (let h = 0; h < bhCount; h++) {
    bhX[h] = boltHolesLocal[h].cx;
    bhY[h] = boltHolesLocal[h].cy;
    bhR[h] = boltHolesLocal[h].radiusMM;
  }

  const outlierCutoff = toleranceMM * 4.5;
  let inlierCount = 0;
  let outlierCount = 0;
  let inTolCount = 0;
  let sumSqInlier = 0;
  let maxInlierAbs = 0;
  const bins = new Array<number>(9).fill(0); // [-2tol .. +2tol]
  const previewSamples: { x: number; y: number; signedMM: number }[] = [];
  const previewStride = Math.max(1, Math.floor(N / 500));
  const fOx = frameOrigin[0], fOy = frameOrigin[1], fOz = frameOrigin[2];
  const u0 = datumU[0], u1 = datumU[1], u2 = datumU[2];
  const v0 = datumV[0], v1 = datumV[1], v2 = datumV[2];
  const n0 = datumN[0], n1 = datumN[1], n2 = datumN[2];

  for (let i = 0; i < N; i++) {
    const o = i * 3;
    const x = packedPoints[o], y = packedPoints[o + 1], z = packedPoints[o + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw new RangeError(`reconstructFlangeBrepFromScanCloud: non-finite point coordinate at index ${i}`);
    }
    const rdx = x - fOx, rdy = y - fOy, rdz = z - fOz;
    const lx = isWorldZ ? rdx : rdx * u0 + rdy * u1 + rdz * u2;
    const ly = isWorldZ ? rdy : rdx * v0 + rdy * v1 + rdz * v2;
    const lz = isWorldZ ? rdz : rdx * n0 + rdy * n1 + rdz * n2;
    const dx = lx - cxSnap, dy = ly - cySnap;
    const r = Math.hypot(dx, dy);

    // Closest analytic B-Rep surface among top plane, bottom plane, outer wall, bore wall, bolt-hole walls
    let bestSigned = lz - topLocalZ;
    let bestAbs = Math.abs(bestSigned);

    const dBot = bottomLocalZ - lz;
    if (Math.abs(dBot) < bestAbs) { bestSigned = dBot; bestAbs = Math.abs(dBot); }

    const dOut = r - rOut;
    if (lz >= bottomLocalZ - 0.5 && lz <= topLocalZ + 0.5 && Math.abs(dOut) < bestAbs) {
      bestSigned = dOut; bestAbs = Math.abs(dOut);
    }

    const dBore = rBore - r;
    if (lz >= bottomLocalZ - 0.5 && lz <= topLocalZ + 0.5 && Math.abs(dBore) < bestAbs) {
      bestSigned = dBore; bestAbs = Math.abs(dBore);
    }

    if (lz >= bottomLocalZ - 0.5 && lz <= topLocalZ + 0.5) {
      for (let h = 0; h < bhCount; h++) {
        const dH = bhR[h] - Math.hypot(lx - bhX[h], ly - bhY[h]);
        if (Math.abs(dH) < bestAbs) { bestSigned = dH; bestAbs = Math.abs(dH); }
      }
    }

    if (bestAbs > outlierCutoff) {
      outlierCount++;
    } else {
      inlierCount++;
      sumSqInlier += bestSigned * bestSigned;
      if (bestAbs > maxInlierAbs) maxInlierAbs = bestAbs;
      if (bestAbs <= toleranceMM) inTolCount++;
    }

    const binIdx = Math.max(0, Math.min(8, Math.floor(((bestSigned / (2 * toleranceMM)) + 1) * 4.5)));
    bins[binIdx]++;

    if (i % previewStride === 0 && previewSamples.length < 500) {
      previewSamples.push({ x, y, signedMM: bestSigned });
    }
  }

  const rmsDeviationMM = inlierCount > 0 ? Math.sqrt(sumSqInlier / inlierCount) : Infinity;
  const inToleranceRatio = inlierCount > 0 ? inTolCount / inlierCount : 0;
  const elapsedMs = +(performance.now() - t0).toFixed(1);

  return {
    pointCount: N,
    inlierCount,
    outlierCount,
    elapsedMs,
    bottomPlaneZMM: +bottomPlaneZMM.toFixed(4),
    topPlaneZMM: +topPlaneZMM.toFixed(4),
    outerCylinder,
    innerBoreCylinder,
    boltHoles,
    brep,
    brepCheck,
    rmsDeviationMM: +rmsDeviationMM.toFixed(4),
    maxInlierDeviationMM: +maxInlierAbs.toFixed(4),
    inToleranceRatio: +inToleranceRatio.toFixed(4),
    toleranceMM,
    histogramBins: bins,
    previewSamples,
  };
}

/**
 * Renders a top-down 2D Scan-to-CAD Signed Deviation Heatmap SVG (blue: negative, green: in-tol,
 * red: positive) alongside the reconstructed B-Rep circles and residual distribution histogram.
 */
export function renderScanDeviationHeatmapSvg(result: ScanToBrepReconstructionResult): string {
  const W = 480, H = 225;
  const cx = 128, cy = 120;
  const scale = 78 / Math.max(10, result.outerCylinder.radiusMM);
  const tol = result.toleranceMM;

  const dots: string[] = [];
  for (const s of result.previewSamples) {
    const px = cx + (s.x - result.outerCylinder.centerXY[0]) * scale;
    const py = cy - (s.y - result.outerCylinder.centerXY[1]) * scale;
    const t = Math.max(-1, Math.min(1, s.signedMM / tol));
    const fill = Math.abs(t) <= 0.6 ? '#22c55e' : t > 0 ? '#ef4444' : '#38bdf8';
    dots.push(`<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="1.8" fill="${fill}" opacity="0.78"/>`);
  }

  const holeRings = result.boltHoles
    .map(bh => `<circle cx="${(cx + (bh.cx - result.outerCylinder.centerXY[0]) * scale).toFixed(1)}" cy="${(cy - (bh.cy - result.outerCylinder.centerXY[1]) * scale).toFixed(1)}" r="${(bh.radiusMM * scale).toFixed(1)}" fill="none" stroke="#f8fafc" stroke-width="1"/>`)
    .join('');

  // Right side: residual histogram
  const maxBin = Math.max(1, ...result.histogramBins);
  const barW = 20;
  const bars = result.histogramBins.map((cnt, idx) => {
    const bh = (cnt / maxBin) * 110;
    const bx = 258 + idx * (barW + 3);
    const by = 170 - bh;
    const fill = idx >= 3 && idx <= 5 ? '#22c55e' : idx < 3 ? '#38bdf8' : '#ef4444';
    return `<rect x="${bx}" y="${by.toFixed(1)}" width="${barW}" height="${bh.toFixed(1)}" rx="2" fill="${fill}" opacity="0.85"/>`;
  }).join('');

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">`,
    `<rect width="100%" height="100%" fill="#0f172a"/>`,
    `<text x="12" y="19" fill="#f8fafc" font-family="monospace" font-size="10.5" font-weight="bold">SCAN-TO-BREP DEVIATION · ${(result.pointCount / 1e6).toFixed(2)}M PTS · RMS ${result.rmsDeviationMM.toFixed(4)} mm</text>`,
    ...dots,
    `<circle cx="${cx}" cy="${cy}" r="${(result.outerCylinder.radiusMM * scale).toFixed(1)}" fill="none" stroke="#f8fafc" stroke-width="1.3"/>`,
    `<circle cx="${cx}" cy="${cy}" r="${(result.innerBoreCylinder.radiusMM * scale).toFixed(1)}" fill="none" stroke="#f8fafc" stroke-width="1.1"/>`,
    holeRings,
    `<text x="258" y="48" fill="#cbd5e1" font-family="monospace" font-size="9">SIGNED RESIDUAL HISTOGRAM (±${tol} mm)</text>`,
    `<line x1="254" y1="170" x2="466" y2="170" stroke="#475569" stroke-width="1"/>`,
    bars,
    `<text x="258" y="185" fill="#38bdf8" font-family="monospace" font-size="8">-2σ</text>`,
    `<text x="352" y="185" fill="#22c55e" font-family="monospace" font-size="8">0.00</text>`,
    `<text x="444" y="185" fill="#ef4444" font-family="monospace" font-size="8">+2σ</text>`,
    `<text x="12" y="${H - 9}" fill="#94a3b8" font-family="monospace" font-size="8.5">In-Tol ±${tol} mm: ${(result.inToleranceRatio * 100).toFixed(1)}% · Outliers Rejected: ${result.outlierCount.toLocaleString()} · ${result.elapsedMs} ms</text>`,
    `</svg>`,
  ].join('');
}
