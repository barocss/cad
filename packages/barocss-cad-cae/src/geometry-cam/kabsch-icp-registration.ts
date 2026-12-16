// #2376 Wave 20 Item 4: 3D Kabsch/Horn SO(3) Rigid Alignment & ICP Best-Fit Metrology Registration

export type RegistrationPoint3 = readonly [number, number, number];
export type RegistrationMat3 = readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
];

export interface RigidTransform3D {
  /** Proper 3x3 rotation matrix R in SO(3) (det(R) = +1). */
  readonly rotation: RegistrationMat3;
  /** Unit quaternion [w, x, y, z] corresponding to rotation R. */
  readonly quaternion: readonly [number, number, number, number];
  /** Uniform scale factor s (1.0 when rigid-only). */
  readonly scale: number;
  /** Translation vector t such that target ~= scale * R * source + t. */
  readonly translation: readonly [number, number, number];
}

export interface KabschAlignmentOptions {
  /** Optional per-point positive weights. */
  readonly weights?: readonly number[];
  /** Whether to also estimate optimal uniform scale (Umeyama similarity; default false = pure rigid SO(3)). */
  readonly allowScale?: boolean;
}

export interface KabschAlignmentResult extends RigidTransform3D {
  readonly rmsError: number;
  readonly maxError: number;
  readonly p95Error: number;
  readonly determinant: number;
  readonly alignedPoints: readonly RegistrationPoint3[];
}

export interface IcpRegistrationOptions {
  /** Maximum ICP iterations (default 50). */
  readonly maxIterations?: number;
  /** Convergence threshold on RMS delta between iterations (default 1e-7). */
  readonly tolerance?: number;
  /** Optional maximum correspondence distance; pairs beyond this distance are rejected as outliers. */
  readonly maxCorrespondenceDistance?: number;
  /** Optional trimmed ICP fraction in (0, 1] keeping only the closest fraction of correspondences (default 1.0). */
  readonly trimRatio?: number;
  /** Optional initial transform guess. */
  readonly initialTransform?: RigidTransform3D;
}

export interface IcpRegistrationResult extends RigidTransform3D {
  readonly iterations: number;
  readonly converged: boolean;
  readonly rmsError: number;
  readonly maxError: number;
  readonly p95Error: number;
  readonly inlierRatio: number;
  readonly alignedPoints: readonly RegistrationPoint3[];
}

function mat3MulVec(m: RegistrationMat3, p: RegistrationPoint3): [number, number, number] {
  return [
    m[0][0] * p[0] + m[0][1] * p[1] + m[0][2] * p[2],
    m[1][0] * p[0] + m[1][1] * p[1] + m[1][2] * p[2],
    m[2][0] * p[0] + m[2][1] * p[1] + m[2][2] * p[2],
  ];
}

function mat3MulMat3(a: RegistrationMat3, b: RegistrationMat3): RegistrationMat3 {
  const out: [number, number, number][] = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      out[i][j] = a[i][0] * b[0][j] + a[i][1] * b[1][j] + a[i][2] * b[2][j];
    }
  }
  return [out[0], out[1], out[2]];
}

function mat3Det(m: RegistrationMat3): number {
  return (
    m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) -
    m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
    m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0])
  );
}

function quaternionToMat3(q: readonly [number, number, number, number]): RegistrationMat3 {
  const [w, x, y, z] = q;
  return [
    [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
    [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
    [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)],
  ];
}

function mat3ToQuaternion(m: RegistrationMat3): [number, number, number, number] {
  const trace = m[0][0] + m[1][1] + m[2][2];
  let w: number;
  let x: number;
  let y: number;
  let z: number;
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1.0);
    w = 0.25 / s;
    x = (m[2][1] - m[1][2]) * s;
    y = (m[0][2] - m[2][0]) * s;
    z = (m[1][0] - m[0][1]) * s;
  } else if (m[0][0] > m[1][1] && m[0][0] > m[2][2]) {
    const s = 2.0 * Math.sqrt(1.0 + m[0][0] - m[1][1] - m[2][2]);
    w = (m[2][1] - m[1][2]) / s;
    x = 0.25 * s;
    y = (m[0][1] + m[1][0]) / s;
    z = (m[0][2] + m[2][0]) / s;
  } else if (m[1][1] > m[2][2]) {
    const s = 2.0 * Math.sqrt(1.0 + m[1][1] - m[0][0] - m[2][2]);
    w = (m[0][2] - m[2][0]) / s;
    x = (m[0][1] + m[1][0]) / s;
    y = 0.25 * s;
    z = (m[1][2] + m[2][1]) / s;
  } else {
    const s = 2.0 * Math.sqrt(1.0 + m[2][2] - m[0][0] - m[1][1]);
    w = (m[1][0] - m[0][1]) / s;
    x = (m[0][2] + m[2][0]) / s;
    y = (m[1][2] + m[2][1]) / s;
    z = 0.25 * s;
  }
  const norm = Math.hypot(w, x, y, z) || 1;
  const sign = w < 0 ? -1 : 1;
  return [(sign * w) / norm, (sign * x) / norm, (sign * y) / norm, (sign * z) / norm];
}

/**
 * Exact 4x4 real symmetric Jacobi eigensolver returning the unit eigenvector
 * corresponding to the largest algebraic eigenvalue (Horn 1987 Davenport matrix).
 */
function dominantEigenvector4x4(sym: number[][]): [number, number, number, number] {
  const a = sym.map((row) => row.slice());
  const v: number[][] = [
    [1, 0, 0, 0],
    [0, 1, 0, 0],
    [0, 0, 1, 0],
    [0, 0, 0, 1],
  ];

  for (let sweep = 0; sweep < 50; sweep++) {
    let maxOff = 0;
    let p = 0;
    let q = 1;
    for (let i = 0; i < 4; i++) {
      for (let j = i + 1; j < 4; j++) {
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

    for (let k = 0; k < 4; k++) {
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

  let bestIdx = 0;
  let bestVal = a[0][0];
  for (let i = 1; i < 4; i++) {
    if (a[i][i] > bestVal) {
      bestVal = a[i][i];
      bestIdx = i;
    }
  }
  const vec: [number, number, number, number] = [
    v[0][bestIdx],
    v[1][bestIdx],
    v[2][bestIdx],
    v[3][bestIdx],
  ];
  const n = Math.hypot(vec[0], vec[1], vec[2], vec[3]) || 1;
  const sign = vec[0] < 0 ? -1 : 1;
  return [(sign * vec[0]) / n, (sign * vec[1]) / n, (sign * vec[2]) / n, (sign * vec[3]) / n];
}

/**
 * Applies a 3D rigid (or similarity) transform to a point array: p' = scale * R * p + t.
 */
export function applyRigidTransform3D(
  points: readonly RegistrationPoint3[],
  transform: RigidTransform3D,
): RegistrationPoint3[] {
  const { rotation, translation, scale } = transform;
  return points.map((p) => {
    const r = mat3MulVec(rotation, p);
    return [
      scale * r[0] + translation[0],
      scale * r[1] + translation[1],
      scale * r[2] + translation[2],
    ];
  });
}

function summarizeResiduals(errors: readonly number[]): {
  rmsError: number;
  maxError: number;
  p95Error: number;
} {
  if (errors.length === 0) {
    return { rmsError: 0, maxError: 0, p95Error: 0 };
  }
  let sumSq = 0;
  let maxError = 0;
  for (const e of errors) {
    sumSq += e * e;
    if (e > maxError) maxError = e;
  }
  const sorted = errors.slice().sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor(0.95 * (sorted.length - 1)));
  return {
    rmsError: Math.sqrt(sumSq / errors.length),
    maxError,
    p95Error: sorted[idx],
  };
}

/**
 * Computes the globally optimal proper 3D rigid-body (or similarity) alignment mapping
 * paired source points onto target points using Horn's (1987) closed-form unit-quaternion
 * eigensolver (guarantees det(R) = +1 even for coplanar or noisy metrology point sets).
 */
export function solveKabschAlignment(
  source: readonly RegistrationPoint3[],
  target: readonly RegistrationPoint3[],
  options: KabschAlignmentOptions = {},
): KabschAlignmentResult {
  const n = source.length;
  if (n === 0 || n !== target.length) {
    throw new Error('source and target must have the same non-zero length.');
  }
  const weights = options.weights;
  if (weights && weights.length !== n) {
    throw new Error('weights length must match point count.');
  }

  let wSum = 0;
  const pc: [number, number, number] = [0, 0, 0];
  const qc: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const sp = source[i], tp = target[i];
    if (!Number.isFinite(sp[0]) || !Number.isFinite(sp[1]) || !Number.isFinite(sp[2]) || !Number.isFinite(tp[0]) || !Number.isFinite(tp[1]) || !Number.isFinite(tp[2])) {
      throw new RangeError(`solveKabschAlignment: non-finite point coordinate at index ${i}`);
    }
    const w = weights ? weights[i] : 1;
    if (!Number.isFinite(w) || w < 0) throw new Error('Point weights must be finite and non-negative.');
    wSum += w;
    pc[0] += w * sp[0];
    pc[1] += w * sp[1];
    pc[2] += w * sp[2];
    qc[0] += w * tp[0];
    qc[1] += w * tp[1];
    qc[2] += w * tp[2];
  }
  if (wSum <= 0) throw new Error('Sum of weights must be positive.');
  pc[0] /= wSum;
  pc[1] /= wSum;
  pc[2] /= wSum;
  qc[0] /= wSum;
  qc[1] /= wSum;
  qc[2] /= wSum;

  // Cross-covariance S = sum w_i * p'_i * (q'_i)^T
  let sxx = 0, sxy = 0, sxz = 0;
  let syx = 0, syy = 0, syz = 0;
  let szx = 0, szy = 0, szz = 0;
  let srcVar = 0;

  for (let i = 0; i < n; i++) {
    const w = weights ? weights[i] : 1;
    const px = source[i][0] - pc[0];
    const py = source[i][1] - pc[1];
    const pz = source[i][2] - pc[2];
    const qx = target[i][0] - qc[0];
    const qy = target[i][1] - qc[1];
    const qz = target[i][2] - qc[2];

    srcVar += w * (px * px + py * py + pz * pz);
    sxx += w * px * qx;
    sxy += w * px * qy;
    sxz += w * px * qz;
    syx += w * py * qx;
    syy += w * py * qy;
    syz += w * py * qz;
    szx += w * pz * qx;
    szy += w * pz * qy;
    szz += w * pz * qz;
  }

  // Horn (1987) 4x4 symmetric matrix N
  const N = [
    [sxx + syy + szz, syz - szy, szx - sxz, sxy - syx],
    [syz - szy, sxx - syy - szz, sxy + syx, szx + sxz],
    [szx - sxz, sxy + syx, -sxx + syy - szz, syz + szy],
    [sxy - syx, szx + sxz, syz + szy, -sxx - syy + szz],
  ];

  const quaternion = dominantEigenvector4x4(N);
  const rotation = quaternionToMat3(quaternion);

  let scale = 1;
  if (options.allowScale && srcVar > 1e-18) {
    // trace(R * S) = sum w_i * (q'_i)^T R p'_i
    let num = 0;
    for (let i = 0; i < n; i++) {
      const w = weights ? weights[i] : 1;
      const p: RegistrationPoint3 = [
        source[i][0] - pc[0],
        source[i][1] - pc[1],
        source[i][2] - pc[2],
      ];
      const rp = mat3MulVec(rotation, p);
      num +=
        w *
        (rp[0] * (target[i][0] - qc[0]) +
          rp[1] * (target[i][1] - qc[1]) +
          rp[2] * (target[i][2] - qc[2]));
    }
    scale = Math.max(1e-9, num / srcVar);
  }

  const rpc = mat3MulVec(rotation, pc);
  const translation: [number, number, number] = [
    qc[0] - scale * rpc[0],
    qc[1] - scale * rpc[1],
    qc[2] - scale * rpc[2],
  ];

  const transform: RigidTransform3D = { rotation, quaternion, scale, translation };
  const alignedPoints = applyRigidTransform3D(source, transform);
  const errors = alignedPoints.map((a, i) =>
    Math.hypot(a[0] - target[i][0], a[1] - target[i][1], a[2] - target[i][2]),
  );
  const stats = summarizeResiduals(errors);

  return {
    ...transform,
    ...stats,
    determinant: mat3Det(rotation),
    alignedPoints,
  };
}

/**
 * Aligns an unordered 3D source point cloud onto a target point cloud using
 * Iterative Closest Point (ICP) with exact Horn/Kabsch SO(3) updates and
 * optional distance-gated or trimmed outlier rejection.
 */
export function runIcpRegistration(
  source: readonly RegistrationPoint3[],
  target: readonly RegistrationPoint3[],
  options: IcpRegistrationOptions = {},
): IcpRegistrationResult {
  if (source.length === 0 || target.length === 0) {
    throw new Error('source and target point clouds must be non-empty.');
  }
  for (let i = 0; i < source.length; i++) {
    const p = source[i];
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !Number.isFinite(p[2])) {
      throw new RangeError(`runIcpRegistration: non-finite source point at index ${i}`);
    }
  }
  for (let i = 0; i < target.length; i++) {
    const p = target[i];
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !Number.isFinite(p[2])) {
      throw new RangeError(`runIcpRegistration: non-finite target point at index ${i}`);
    }
  }
  const maxIterations = Math.max(1, Math.round(options.maxIterations ?? 50));
  const tolerance = options.tolerance ?? 1e-7;
  if (!Number.isFinite(tolerance) || tolerance < 0) {
    throw new RangeError(`runIcpRegistration: tolerance must be finite and non-negative (got ${String(tolerance)})`);
  }
  if (options.maxCorrespondenceDistance !== undefined && (!Number.isFinite(options.maxCorrespondenceDistance) || options.maxCorrespondenceDistance <= 0)) {
    throw new RangeError(`runIcpRegistration: maxCorrespondenceDistance must be finite and positive (got ${String(options.maxCorrespondenceDistance)})`);
  }
  const maxDistSq =
    options.maxCorrespondenceDistance !== undefined
      ? options.maxCorrespondenceDistance * options.maxCorrespondenceDistance
      : Infinity;
  const trimRatio = options.trimRatio ?? 1.0;
  if (!Number.isFinite(trimRatio) || trimRatio <= 0 || trimRatio > 1) {
    throw new Error('trimRatio must be in (0, 1].');
  }

  let curRot: RegistrationMat3 = options.initialTransform?.rotation ?? [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  let curTrans: [number, number, number] = options.initialTransform
    ? [
        options.initialTransform.translation[0],
        options.initialTransform.translation[1],
        options.initialTransform.translation[2],
      ]
    : [0, 0, 0];

  let prevRms = Infinity;
  let converged = false;
  let iterations = 0;
  let lastErrors: number[] = [];
  let lastInlierCount = 0;

  for (let iter = 1; iter <= maxIterations; iter++) {
    iterations = iter;
    const current = applyRigidTransform3D(source, {
      rotation: curRot,
      quaternion: mat3ToQuaternion(curRot),
      scale: 1,
      translation: curTrans,
    });

    const pairs: { srcIdx: number; tgtIdx: number; distSq: number }[] = [];
    for (let i = 0; i < current.length; i++) {
      const p = current[i];
      let bestIdx = 0;
      let bestDistSq = Infinity;
      for (let j = 0; j < target.length; j++) {
        const dx = p[0] - target[j][0];
        const dy = p[1] - target[j][1];
        const dz = p[2] - target[j][2];
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < bestDistSq) {
          bestDistSq = d2;
          bestIdx = j;
        }
      }
      if (bestDistSq <= maxDistSq) {
        pairs.push({ srcIdx: i, tgtIdx: bestIdx, distSq: bestDistSq });
      }
    }

    if (pairs.length < 3) {
      lastInlierCount = pairs.length;
      lastErrors = pairs.map((pr) => Math.sqrt(pr.distSq));
      break;
    }

    let activePairs = pairs;
    if (trimRatio < 1.0) {
      pairs.sort((a, b) => a.distSq - b.distSq);
      const keepCount = Math.max(3, Math.floor(pairs.length * trimRatio));
      activePairs = pairs.slice(0, keepCount);
    }

    lastInlierCount = activePairs.length;
    const srcSub = activePairs.map((pr) => current[pr.srcIdx]);
    const tgtSub = activePairs.map((pr) => target[pr.tgtIdx]);
    const step = solveKabschAlignment(srcSub, tgtSub);

    // Compose: p_new = step.R * (curRot * p + curTrans) + step.t
    curRot = mat3MulMat3(step.rotation, curRot);
    const rotTrans = mat3MulVec(step.rotation, curTrans);
    curTrans = [
      rotTrans[0] + step.translation[0],
      rotTrans[1] + step.translation[1],
      rotTrans[2] + step.translation[2],
    ];

    lastErrors = activePairs.map((pr, k) => {
      const a = step.alignedPoints[k];
      const b = tgtSub[k];
      return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    });
    const curRms = summarizeResiduals(lastErrors).rmsError;
    if (Math.abs(prevRms - curRms) <= tolerance) {
      converged = true;
      prevRms = curRms;
      break;
    }
    prevRms = curRms;
  }

  const finalTransform: RigidTransform3D = {
    rotation: curRot,
    quaternion: mat3ToQuaternion(curRot),
    scale: 1,
    translation: curTrans,
  };
  const alignedPoints = applyRigidTransform3D(source, finalTransform);
  const stats = summarizeResiduals(lastErrors);

  return {
    ...finalTransform,
    iterations,
    converged,
    ...stats,
    inlierRatio: lastInlierCount / source.length,
    alignedPoints,
  };
}
