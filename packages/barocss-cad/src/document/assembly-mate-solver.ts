// 3D Assembly Mate & Kinematic Constraint Solver (SE(3) Lie-Algebra Levenberg-Marquardt).
//
// Solves rigid-body 3D assembly mates and kinematic joints (coincident-point, coincident-plane,
// concentric, distance, parallel, perpendicular, angle, revolute, prismatic, fixed-transform)
// on the 6-DOF tangent space se(3) per free body (zero gimbal lock), with connected-component
// decomposition, interactive soft-drag + hard-projection polish, and Householder QR DOF diagnostics.
import type { Point } from '../types.js';
import { norm3, dot3, cross3, sub3 } from '../core/vec3.js';

export type Quat4 = readonly [number, number, number, number]; // [qx, qy, qz, qw]

export interface RigidPose3D {
  readonly position: Point;
  readonly rotation: Quat4;
}

export interface AssemblyBody3D {
  readonly id: string;
  readonly position: Point;
  readonly rotation?: Quat4;
  readonly fixed?: boolean;
}

export type MateOrientation3D = 'aligned' | 'anti-aligned' | 'any';

export type AssemblyMate3D =
  | {
      readonly id: string;
      readonly kind: 'coincident-point';
      readonly bodyA: string;
      readonly pointA: Point;
      readonly bodyB: string;
      readonly pointB: Point;
    }
  | {
      readonly id: string;
      readonly kind: 'coincident-plane';
      readonly bodyA: string;
      readonly pointA: Point;
      readonly normalA: Point;
      readonly bodyB: string;
      readonly pointB: Point;
      readonly normalB: Point;
      readonly orientation?: 'aligned' | 'anti-aligned';
      readonly offset?: number;
    }
  | {
      readonly id: string;
      readonly kind: 'point-on-plane';
      readonly bodyA: string;
      readonly pointA: Point;
      readonly normalA: Point;
      readonly bodyB: string;
      readonly pointB: Point;
      readonly offset?: number;
    }
  | {
      readonly id: string;
      readonly kind: 'line-distance';
      readonly bodyA: string;
      readonly originA: Point;
      readonly axisA: Point;
      readonly bodyB: string;
      readonly pointB: Point;
      readonly value: number;
    }
  | {
      readonly id: string;
      readonly kind: 'concentric';
      readonly bodyA: string;
      readonly originA: Point;
      readonly axisA: Point;
      readonly bodyB: string;
      readonly originB: Point;
      readonly axisB: Point;
      readonly orientation?: MateOrientation3D;
    }
  | {
      readonly id: string;
      readonly kind: 'distance';
      readonly bodyA: string;
      readonly pointA: Point;
      readonly bodyB: string;
      readonly pointB: Point;
      readonly value: number;
    }
  | {
      readonly id: string;
      readonly kind: 'parallel';
      readonly bodyA: string;
      readonly axisA: Point;
      readonly bodyB: string;
      readonly axisB: Point;
      readonly orientation?: MateOrientation3D;
    }
  | {
      readonly id: string;
      readonly kind: 'perpendicular';
      readonly bodyA: string;
      readonly axisA: Point;
      readonly bodyB: string;
      readonly axisB: Point;
    }
  | {
      readonly id: string;
      readonly kind: 'angle';
      readonly bodyA: string;
      readonly axisA: Point;
      readonly bodyB: string;
      readonly axisB: Point;
      readonly value: number; // radians in [0, pi]
    }
  | {
      readonly id: string;
      readonly kind: 'revolute';
      readonly bodyA: string;
      readonly originA: Point;
      readonly axisA: Point;
      readonly bodyB: string;
      readonly originB: Point;
      readonly axisB: Point;
      readonly orientation?: 'aligned' | 'anti-aligned';
    }
  | {
      readonly id: string;
      readonly kind: 'prismatic';
      readonly bodyA: string;
      readonly originA: Point;
      readonly axisA: Point;
      readonly refA: Point;
      readonly bodyB: string;
      readonly originB: Point;
      readonly axisB: Point;
      readonly refB: Point;
      readonly orientation?: 'aligned' | 'anti-aligned';
    }
  | {
      readonly id: string;
      readonly kind: 'fixed-transform';
      readonly bodyA: string;
      readonly bodyB: string;
      readonly relativePosition: Point;
      readonly relativeRotation?: Quat4;
    };

export interface AssemblyDragTarget3D {
  readonly bodyId: string;
  readonly position?: Point;
  readonly rotation?: Quat4;
  readonly weight?: number;
}

export interface AssemblySystem3D {
  readonly bodies: readonly AssemblyBody3D[];
  readonly mates: readonly AssemblyMate3D[];
}

export interface AssemblySolveOptions3D {
  readonly tolerance?: number;
  readonly maxIterations?: number;
  readonly drag?: readonly AssemblyDragTarget3D[];
}

export type AssemblySolveStatus3D =
  | 'fully-constrained'
  | 'under-constrained'
  | 'over-constrained'
  | 'conflicting';

export interface AssemblyResidual3D {
  readonly mateId: string;
  readonly component: string;
  readonly value: number;
}

export interface SolvedAssemblyBody3D {
  readonly id: string;
  readonly position: Point;
  readonly rotation: Quat4;
  readonly fixed: boolean;
}

export interface AssemblyConflictSubset {
  readonly code: 'ASM_OVERCONSTRAINED_REDUNDANT' | 'ASM_CONFLICTING_SUBSET';
  readonly kind: 'redundant' | 'contradictory';
  readonly mateIds: readonly string[];
  readonly maxResidual: number;
}

export interface AssemblySuggestedFix {
  readonly mateId: string;
  readonly action: 'suppress' | 'relax' | 'adjust-dimension' | 'verify-reference';
  readonly reason: string;
}

export interface AssemblySolveResult3D {
  readonly converged: boolean;
  readonly status: AssemblySolveStatus3D;
  readonly bodies: readonly SolvedAssemblyBody3D[];
  readonly dof: number;
  readonly rank: number;
  readonly unknownCount: number;
  readonly componentCount: number;
  readonly iterations: number;
  readonly maxResidual: number;
  readonly residuals: readonly AssemblyResidual3D[];
  readonly redundantMateIds: readonly string[];
  readonly conflictingMateIds: readonly string[];
  readonly conflictingSubsets?: readonly AssemblyConflictSubset[];
  readonly suggestedFixes?: readonly AssemblySuggestedFix[];
  readonly underConstrainedBodyIds: readonly string[];
}

const IDENTITY_QUAT: Quat4 = [0, 0, 0, 1];

function normalizeQuat(q?: Quat4): Quat4 {
  if (!q) return IDENTITY_QUAT;
  const l = Math.hypot(q[0], q[1], q[2], q[3]);
  if (!(l > 1e-12)) return IDENTITY_QUAT;
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

function mulQuat(a: Quat4, b: Quat4): Quat4 {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return normalizeQuat([
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ]);
}

function conjQuat(q: Quat4): Quat4 {
  return [-q[0], -q[1], -q[2], q[3]];
}

/** Exponential map so(3) -> SO(3) unit quaternion. */
function expQuat(wx: number, wy: number, wz: number): Quat4 {
  const theta = Math.hypot(wx, wy, wz);
  if (theta < 1e-8) {
    return normalizeQuat([0.5 * wx, 0.5 * wy, 0.5 * wz, 1]);
  }
  const half = 0.5 * theta;
  const s = Math.sin(half) / theta;
  return [wx * s, wy * s, wz * s, Math.cos(half)];
}

/** Logarithm map SO(3) -> so(3) rotation vector in radians. */
function logQuat(q: Quat4): [number, number, number] {
  let [x, y, z, w] = normalizeQuat(q);
  if (w < 0) { x = -x; y = -y; z = -z; w = -w; }
  const sinHalf = Math.hypot(x, y, z);
  if (sinHalf < 1e-8) return [2 * x, 2 * y, 2 * z];
  const theta = 2 * Math.atan2(sinHalf, w);
  const f = theta / sinHalf;
  return [x * f, y * f, z * f];
}

/** Rotates a 3D vector by a unit quaternion. */
export function rotateVecByQuat(q: Quat4, v: Point): [number, number, number] {
  const [qx, qy, qz, qw] = q;
  const tx = 2 * (qy * v[2] - qz * v[1]);
  const ty = 2 * (qz * v[0] - qx * v[2]);
  const tz = 2 * (qx * v[1] - qy * v[0]);
  return [
    v[0] + qw * tx + (qy * tz - qz * ty),
    v[1] + qw * ty + (qz * tx - qx * tz),
    v[2] + qw * tz + (qx * ty - qy * tx),
  ];
}

/** Transforms a local-space point into world space using `pose`. */
export function transformPointByPose(pose: RigidPose3D, localPt: Point): [number, number, number] {
  const r = rotateVecByQuat(pose.rotation, localPt);
  return [pose.position[0] + r[0], pose.position[1] + r[1], pose.position[2] + r[2]];
}

/** Transforms a local-space direction vector into world space using `pose`. */
export function transformDirByPose(pose: RigidPose3D, localDir: Point): [number, number, number] {
  return rotateVecByQuat(pose.rotation, norm3(localDir));
}

/** Builds a row-major 4x4 homogeneous transform matrix for `pose`. */
export function poseToMatrix4(pose: RigidPose3D): readonly number[] {
  const [x, y, z, w] = normalizeQuat(pose.rotation);
  const xx = x * x, yy = y * y, zz = z * z;
  const xy = x * y, xz = x * z, yz = y * z;
  const wx = w * x, wy = w * y, wz = w * z;
  return [
    1 - 2 * (yy + zz), 2 * (xy - wz), 2 * (xz + wy), pose.position[0],
    2 * (xy + wz), 1 - 2 * (xx + zz), 2 * (yz - wx), pose.position[1],
    2 * (xz - wy), 2 * (yz + wx), 1 - 2 * (xx + yy), pose.position[2],
    0, 0, 0, 1,
  ];
}

/** Builds an orthonormal tangent basis (u, v) perpendicular to unit vector `n`. */
function tangentBasis(n: Point): { readonly u: [number, number, number]; readonly v: [number, number, number] } {
  const ref: Point = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u = norm3(cross3(ref, n));
  const v = cross3(n, u);
  return { u, v };
}

/** Column-pivoted Householder QR returning numerical rank and pivot order. */
function qrRank(rows: readonly (readonly number[])[], cols: number, relTol = 1e-8): { rank: number; order: number[] } {
  const m = rows.length;
  const order = Array.from({ length: cols }, (_, i) => i);
  if (m === 0 || cols === 0) return { rank: 0, order };
  const a = rows.map(r => r.slice());
  const diags: number[] = [];
  const lim = Math.min(m, cols);
  for (let k = 0; k < lim; k++) {
    let piv = k, best = -1;
    for (let j = k; j < cols; j++) {
      let s = 0;
      for (let i = k; i < m; i++) s += a[i][j] * a[i][j];
      if (s > best) { best = s; piv = j; }
    }
    if (piv !== k) {
      for (let i = 0; i < m; i++) { const t = a[i][k]; a[i][k] = a[i][piv]; a[i][piv] = t; }
      const to = order[k]; order[k] = order[piv]; order[piv] = to;
    }
    let norm2 = 0;
    for (let i = k; i < m; i++) norm2 += a[i][k] * a[i][k];
    const norm = Math.sqrt(norm2);
    if (norm === 0) { diags.push(0); continue; }
    const alpha = a[k][k] >= 0 ? -norm : norm;
    const v = new Float64Array(m - k);
    for (let i = k; i < m; i++) v[i - k] = a[i][k];
    v[0] -= alpha;
    let v2 = 0;
    for (let i = 0; i < v.length; i++) v2 += v[i] * v[i];
    const invV2 = v2 > 0 ? 2 / v2 : 0;
    for (let j = k; j < cols; j++) {
      let d = 0;
      for (let i = 0; i < v.length; i++) d += v[i] * a[k + i][j];
      const f = d * invV2;
      for (let i = 0; i < v.length; i++) a[k + i][j] -= f * v[i];
    }
    a[k][k] = alpha;
    for (let i = k + 1; i < m; i++) a[i][k] = 0;
    diags.push(Math.abs(alpha));
  }
  let maxD = 1;
  for (let i = 0; i < diags.length; i++) if (diags[i] > maxD) maxD = diags[i];
  const thresh = maxD * relTol;
  let rank = 0;
  for (let i = 0; i < diags.length; i++) if (diags[i] > thresh) rank++;
  return { rank, order };
}

function solveDense(A: Float64Array[], b: Float64Array, n: number): Float64Array | null {
  const M = A.map(row => row.slice());
  const rhs = b.slice();
  for (let c = 0; c < n; c++) {
    let piv = c, best = Math.abs(M[c][c]);
    for (let r = c + 1; r < n; r++) {
      const v = Math.abs(M[r][c]);
      if (v > best) { best = v; piv = r; }
    }
    if (!(best > 1e-30)) return null;
    if (piv !== c) {
      const tmp = M[c]; M[c] = M[piv]; M[piv] = tmp;
      const tb = rhs[c]; rhs[c] = rhs[piv]; rhs[piv] = tb;
    }
    const mc = M[c], diag = mc[c], rc = rhs[c];
    for (let r = c + 1; r < n; r++) {
      const mr = M[r], f = mr[c] / diag;
      if (f === 0) continue;
      for (let k = c + 1; k < n; k++) mr[k] -= f * mc[k];
      rhs[r] -= f * rc;
    }
  }
  const x = new Float64Array(n);
  for (let r = n - 1; r >= 0; r--) {
    const mr = M[r];
    let s = rhs[r];
    for (let k = r + 1; k < n; k++) s -= mr[k] * x[k];
    x[r] = s / mr[r];
    if (!Number.isFinite(x[r])) return null;
  }
  return x;
}

function solveCholeskyFlat(
  H: Float64Array,
  g: Float64Array,
  L: Float64Array,
  x: Float64Array,
  firstNz: Int32Array,
  n: number,
  lambda: number,
): boolean {
  for (let i = 0; i < n; i++) {
    const iRow = i * n;
    // Find first non-zero column in row i of H (skyline/profile start).
    let fi = i;
    for (let j = 0; j < i; j++) {
      if (H[iRow + j] !== 0) { fi = j; break; }
    }
    firstNz[i] = fi;
    for (let j = 0; j < fi; j++) L[iRow + j] = 0;
    for (let j = fi; j < i; j++) {
      const jRow = j * n;
      let sum = H[iRow + j];
      const fj = firstNz[j];
      const pStart = fi > fj ? fi : fj;
      for (let p = pStart; p < j; p++) {
        sum -= L[iRow + p] * L[jRow + p];
      }
      L[iRow + j] = sum / L[jRow + j];
    }
    const hDiag = H[iRow + i];
    let diag = hDiag + lambda * (hDiag > 1 ? hDiag : 1);
    for (let p = fi; p < i; p++) {
      const v = L[iRow + p];
      diag -= v * v;
    }
    if (!(diag > 1e-30)) return false;
    L[iRow + i] = Math.sqrt(diag);
  }
  // Forward substitution: L * y = g
  for (let i = 0; i < n; i++) {
    const iRow = i * n;
    let sum = g[i];
    for (let j = firstNz[i]; j < i; j++) {
      sum -= L[iRow + j] * x[j];
    }
    x[i] = sum / L[iRow + i];
  }
  // Backward substitution: L^T * x = y
  for (let i = n - 1; i >= 0; i--) {
    let sum = x[i];
    for (let j = i + 1; j < n; j++) {
      if (firstNz[j] <= i) sum -= L[j * n + i] * x[j];
    }
    const xi = sum / L[i * n + i];
    if (!Number.isFinite(xi)) return false;
    x[i] = xi;
  }
  return true;
}

function solveDenseFlat(
  H: Float64Array,
  g: Float64Array,
  n: number,
  lambda: number,
): Float64Array | null {
  const A: Float64Array[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const row = H.slice(i * n, (i + 1) * n);
    row[i] += lambda * Math.max(1, row[i]);
    A[i] = row;
  }
  return solveDense(A, g, n);
}

interface MateResidualItem {
  readonly mateId: string;
  readonly component: string;
  readonly value: number;
}

function mateResidualCount(m: AssemblyMate3D): number {
  switch (m.kind) {
    case 'coincident-point': return 3;
    case 'coincident-plane': return 3;
    case 'point-on-plane': return 1;
    case 'line-distance': return 1;
    case 'concentric': return 4;
    case 'distance': return 1;
    case 'parallel': return 2;
    case 'perpendicular': return 1;
    case 'angle': return 1;
    case 'revolute': return 5;
    case 'prismatic': return 5;
    case 'fixed-transform': return 6;
  }
}

/** Zero-allocation scalar residual evaluation for a single mate, writing into `out[offset..]`. */
function evalSingleMateValues(
  m: AssemblyMate3D,
  pA: RigidPose3D,
  pB: RigidPose3D,
  out: Float64Array,
  offset: number,
): number {
  const writeAxisAlign = (
    idx: number,
    aW: [number, number, number],
    bW: [number, number, number],
    orientation: MateOrientation3D,
  ): void => {
    const sgn = orientation === 'anti-aligned'
      ? -1
      : orientation === 'aligned'
        ? 1
        : (dot3(aW, bW) >= 0 ? 1 : -1);
    const { u, v } = tangentBasis(aW);
    const tb0 = sgn * bW[0], tb1 = sgn * bW[1], tb2 = sgn * bW[2];
    const d = aW[0] * tb0 + aW[1] * tb1 + aW[2] * tb2;
    // Half-angle residual: |(r_u, r_v)| = 2*sin(theta/2) = sqrt(2*(1 - cos(theta))), strictly monotonic
    // across [0, 180 deg] so obtuse angles (90..180 deg) never descend toward 180 deg (#4327).
    if (d < -0.999999) {
      out[idx] = 2.0;
      out[idx + 1] = 0.0;
    } else {
      const kScale = Math.sqrt(2 / (1 + d));
      out[idx] = (tb0 * u[0] + tb1 * u[1] + tb2 * u[2]) * kScale;
      out[idx + 1] = (tb0 * v[0] + tb1 * v[1] + tb2 * v[2]) * kScale;
    }
  };

  switch (m.kind) {
    case 'coincident-point': {
      const a = transformPointByPose(pA, m.pointA);
      const b = transformPointByPose(pB, m.pointB);
      out[offset] = b[0] - a[0];
      out[offset + 1] = b[1] - a[1];
      out[offset + 2] = b[2] - a[2];
      return 3;
    }
    case 'coincident-plane': {
      const a = transformPointByPose(pA, m.pointA);
      const b = transformPointByPose(pB, m.pointB);
      const nA = transformDirByPose(pA, m.normalA);
      const nB = transformDirByPose(pB, m.normalB);
      const offsetVal = m.offset ?? 0;
      out[offset] = (b[0] - a[0]) * nA[0] + (b[1] - a[1]) * nA[1] + (b[2] - a[2]) * nA[2] - offsetVal;
      writeAxisAlign(offset + 1, nA, nB, m.orientation ?? 'anti-aligned');
      return 3;
    }
    case 'point-on-plane': {
      const a = transformPointByPose(pA, m.pointA);
      const b = transformPointByPose(pB, m.pointB);
      const nA = transformDirByPose(pA, m.normalA);
      const offsetVal = m.offset ?? 0;
      out[offset] = (b[0] - a[0]) * nA[0] + (b[1] - a[1]) * nA[1] + (b[2] - a[2]) * nA[2] - offsetVal;
      return 1;
    }
    case 'line-distance': {
      const oA = transformPointByPose(pA, m.originA);
      const aA = transformDirByPose(pA, m.axisA);
      const b = transformPointByPose(pB, m.pointB);
      const dx = b[0] - oA[0], dy = b[1] - oA[1], dz = b[2] - oA[2];
      const along = dx * aA[0] + dy * aA[1] + dz * aA[2];
      const rx = dx - along * aA[0], ry = dy - along * aA[1], rz = dz - along * aA[2];
      out[offset] = Math.hypot(rx, ry, rz) - m.value;
      return 1;
    }
    case 'concentric': {
      const oA = transformPointByPose(pA, m.originA);
      const oB = transformPointByPose(pB, m.originB);
      const aA = transformDirByPose(pA, m.axisA);
      const aB = transformDirByPose(pB, m.axisB);
      const { u, v } = tangentBasis(aA);
      const dx = oB[0] - oA[0], dy = oB[1] - oA[1], dz = oB[2] - oA[2];
      out[offset] = dx * u[0] + dy * u[1] + dz * u[2];
      out[offset + 1] = dx * v[0] + dy * v[1] + dz * v[2];
      writeAxisAlign(offset + 2, aA, aB, m.orientation ?? 'any');
      return 4;
    }
    case 'distance': {
      const a = transformPointByPose(pA, m.pointA);
      const b = transformPointByPose(pB, m.pointB);
      out[offset] = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) - m.value;
      return 1;
    }
    case 'parallel': {
      const aA = transformDirByPose(pA, m.axisA);
      const aB = transformDirByPose(pB, m.axisB);
      writeAxisAlign(offset, aA, aB, m.orientation ?? 'any');
      return 2;
    }
    case 'perpendicular': {
      const aA = transformDirByPose(pA, m.axisA);
      const aB = transformDirByPose(pB, m.axisB);
      out[offset] = dot3(aA, aB);
      return 1;
    }
    case 'angle': {
      const aA = transformDirByPose(pA, m.axisA);
      const aB = transformDirByPose(pB, m.axisB);
      const cosVal = Math.max(-1, Math.min(1, dot3(aA, aB)));
      out[offset] = cosVal - Math.cos(m.value);
      return 1;
    }
    case 'revolute': {
      const oA = transformPointByPose(pA, m.originA);
      const oB = transformPointByPose(pB, m.originB);
      const aA = transformDirByPose(pA, m.axisA);
      const aB = transformDirByPose(pB, m.axisB);
      out[offset] = oB[0] - oA[0];
      out[offset + 1] = oB[1] - oA[1];
      out[offset + 2] = oB[2] - oA[2];
      writeAxisAlign(offset + 3, aA, aB, m.orientation ?? 'aligned');
      return 5;
    }
    case 'prismatic': {
      const oA = transformPointByPose(pA, m.originA);
      const oB = transformPointByPose(pB, m.originB);
      const aA = transformDirByPose(pA, m.axisA);
      const aB = transformDirByPose(pB, m.axisB);
      const rA = transformDirByPose(pA, m.refA);
      const rB = transformDirByPose(pB, m.refB);
      const { u, v } = tangentBasis(aA);
      const dx = oB[0] - oA[0], dy = oB[1] - oA[1], dz = oB[2] - oA[2];
      out[offset] = dx * u[0] + dy * u[1] + dz * u[2];
      out[offset + 1] = dx * v[0] + dy * v[1] + dz * v[2];
      writeAxisAlign(offset + 2, aA, aB, m.orientation ?? 'aligned');
      const twistAxis = norm3(cross3(aA, rA));
      out[offset + 4] = dot3(rB, twistAxis);
      return 5;
    }
    case 'fixed-transform': {
      const targetPos = transformPointByPose(pA, m.relativePosition);
      const targetRot = mulQuat(pA.rotation, normalizeQuat(m.relativeRotation));
      out[offset] = pB.position[0] - targetPos[0];
      out[offset + 1] = pB.position[1] - targetPos[1];
      out[offset + 2] = pB.position[2] - targetPos[2];
      const errRot = logQuat(mulQuat(pB.rotation, conjQuat(targetRot)));
      out[offset + 3] = errRot[0];
      out[offset + 4] = errRot[1];
      out[offset + 5] = errRot[2];
      return 6;
    }
  }
}

/** Evaluates scalar residuals for a list of mates given current body poses. */
function evalMates(
  mates: readonly AssemblyMate3D[],
  poses: ReadonlyMap<string, RigidPose3D>,
): MateResidualItem[] {
  const out: MateResidualItem[] = [];
  const getPose = (id: string): RigidPose3D => {
    const p = poses.get(id);
    if (!p) throw new Error(`AssemblyMate3D: unknown body '${id}'`);
    return p;
  };
  const pushAxisAlign = (
    mateId: string,
    prefix: string,
    aW: [number, number, number],
    bW: [number, number, number],
    orientation: MateOrientation3D,
  ) => {
    // Target sign: +1 aligned, -1 anti-aligned, or closest hemisphere for 'any'.
    const sgn = orientation === 'anti-aligned'
      ? -1
      : orientation === 'aligned'
        ? 1
        : (dot3(aW, bW) >= 0 ? 1 : -1);
    const { u, v } = tangentBasis(aW);
    const targetB: [number, number, number] = [sgn * bW[0], sgn * bW[1], sgn * bW[2]];
    // Project (targetB - aW) onto tangent plane of aW (exact 2 independent residuals; also handles 180° flip cleanly)
    const d = dot3(aW, targetB);
    if (d < -0.999999) {
      // Near 180-degree inversion: add non-zero kick along u so LM escapes antipodal saddle.
      out.push({ mateId, component: `${prefix}_u`, value: 2.0 });
      out.push({ mateId, component: `${prefix}_v`, value: 0.0 });
    } else {
      const kScale = Math.sqrt(2 / (1 + d));
      out.push({ mateId, component: `${prefix}_u`, value: dot3(targetB, u) * kScale });
      out.push({ mateId, component: `${prefix}_v`, value: dot3(targetB, v) * kScale });
    }
  };

  for (const m of mates) {
    const pA = getPose(m.bodyA);
    const pB = getPose(m.bodyB);
    switch (m.kind) {
      case 'coincident-point': {
        const a = transformPointByPose(pA, m.pointA);
        const b = transformPointByPose(pB, m.pointB);
        out.push({ mateId: m.id, component: 'dx', value: b[0] - a[0] });
        out.push({ mateId: m.id, component: 'dy', value: b[1] - a[1] });
        out.push({ mateId: m.id, component: 'dz', value: b[2] - a[2] });
        break;
      }
      case 'coincident-plane': {
        const a = transformPointByPose(pA, m.pointA);
        const b = transformPointByPose(pB, m.pointB);
        const nA = transformDirByPose(pA, m.normalA);
        const nB = transformDirByPose(pB, m.normalB);
        const offset = m.offset ?? 0;
        const dist = dot3(sub3(b, a), nA) - offset;
        out.push({ mateId: m.id, component: 'plane_dist', value: dist });
        pushAxisAlign(m.id, 'normal', nA, nB, m.orientation ?? 'anti-aligned');
        break;
      }
      case 'point-on-plane': {
        const a = transformPointByPose(pA, m.pointA);
        const b = transformPointByPose(pB, m.pointB);
        const nA = transformDirByPose(pA, m.normalA);
        const offset = m.offset ?? 0;
        out.push({ mateId: m.id, component: 'plane_dist', value: dot3(sub3(b, a), nA) - offset });
        break;
      }
      case 'line-distance': {
        const oA = transformPointByPose(pA, m.originA);
        const aA = transformDirByPose(pA, m.axisA);
        const b = transformPointByPose(pB, m.pointB);
        const diff = sub3(b, oA);
        const along = dot3(diff, aA);
        const radial = Math.hypot(diff[0] - along * aA[0], diff[1] - along * aA[1], diff[2] - along * aA[2]);
        out.push({ mateId: m.id, component: 'line_dist', value: radial - m.value });
        break;
      }
      case 'concentric': {
        const oA = transformPointByPose(pA, m.originA);
        const oB = transformPointByPose(pB, m.originB);
        const aA = transformDirByPose(pA, m.axisA);
        const aB = transformDirByPose(pB, m.axisB);
        const { u, v } = tangentBasis(aA);
        const diff = sub3(oB, oA);
        out.push({ mateId: m.id, component: 'axis_u', value: dot3(diff, u) });
        out.push({ mateId: m.id, component: 'axis_v', value: dot3(diff, v) });
        pushAxisAlign(m.id, 'axis_dir', aA, aB, m.orientation ?? 'any');
        break;
      }
      case 'distance': {
        const a = transformPointByPose(pA, m.pointA);
        const b = transformPointByPose(pB, m.pointB);
        const d = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
        out.push({ mateId: m.id, component: 'distance', value: d - m.value });
        break;
      }
      case 'parallel': {
        const aA = transformDirByPose(pA, m.axisA);
        const aB = transformDirByPose(pB, m.axisB);
        pushAxisAlign(m.id, 'parallel', aA, aB, m.orientation ?? 'any');
        break;
      }
      case 'perpendicular': {
        const aA = transformDirByPose(pA, m.axisA);
        const aB = transformDirByPose(pB, m.axisB);
        out.push({ mateId: m.id, component: 'perp', value: dot3(aA, aB) });
        break;
      }
      case 'angle': {
        const aA = transformDirByPose(pA, m.axisA);
        const aB = transformDirByPose(pB, m.axisB);
        const cosVal = Math.max(-1, Math.min(1, dot3(aA, aB)));
        out.push({ mateId: m.id, component: 'angle', value: cosVal - Math.cos(m.value) });
        break;
      }
      case 'revolute': {
        const oA = transformPointByPose(pA, m.originA);
        const oB = transformPointByPose(pB, m.originB);
        const aA = transformDirByPose(pA, m.axisA);
        const aB = transformDirByPose(pB, m.axisB);
        out.push({ mateId: m.id, component: 'dx', value: oB[0] - oA[0] });
        out.push({ mateId: m.id, component: 'dy', value: oB[1] - oA[1] });
        out.push({ mateId: m.id, component: 'dz', value: oB[2] - oA[2] });
        pushAxisAlign(m.id, 'axis', aA, aB, m.orientation ?? 'aligned');
        break;
      }
      case 'prismatic': {
        const oA = transformPointByPose(pA, m.originA);
        const oB = transformPointByPose(pB, m.originB);
        const aA = transformDirByPose(pA, m.axisA);
        const aB = transformDirByPose(pB, m.axisB);
        const rA = transformDirByPose(pA, m.refA);
        const rB = transformDirByPose(pB, m.refB);
        const { u, v } = tangentBasis(aA);
        const diff = sub3(oB, oA);
        out.push({ mateId: m.id, component: 'slide_u', value: dot3(diff, u) });
        out.push({ mateId: m.id, component: 'slide_v', value: dot3(diff, v) });
        pushAxisAlign(m.id, 'slide_axis', aA, aB, m.orientation ?? 'aligned');
        // Lock twist around sliding axis: rB perpendicular to (aA x rA)
        const twistAxis = norm3(cross3(aA, rA));
        out.push({ mateId: m.id, component: 'twist', value: dot3(rB, twistAxis) });
        break;
      }
      case 'fixed-transform': {
        const targetPos = transformPointByPose(pA, m.relativePosition);
        const targetRot = mulQuat(pA.rotation, normalizeQuat(m.relativeRotation));
        out.push({ mateId: m.id, component: 'dx', value: pB.position[0] - targetPos[0] });
        out.push({ mateId: m.id, component: 'dy', value: pB.position[1] - targetPos[1] });
        out.push({ mateId: m.id, component: 'dz', value: pB.position[2] - targetPos[2] });
        const errRot = logQuat(mulQuat(pB.rotation, conjQuat(targetRot)));
        out.push({ mateId: m.id, component: 'rx', value: errRot[0] });
        out.push({ mateId: m.id, component: 'ry', value: errRot[1] });
        out.push({ mateId: m.id, component: 'rz', value: errRot[2] });
        break;
      }
    }
  }
  return out;
}

function applyPoseDelta(pose: RigidPose3D, dx: number, dy: number, dz: number, wx: number, wy: number, wz: number): RigidPose3D {
  return {
    position: [pose.position[0] + dx, pose.position[1] + dy, pose.position[2] + dz],
    rotation: mulQuat(expQuat(wx, wy, wz), pose.rotation),
  };
}

/** Decomposes free assembly bodies and mates into independent connected components. */
export function decomposeAssemblyComponents(
  system: AssemblySystem3D,
): { readonly componentCount: number; readonly components: readonly { readonly freeBodyIds: readonly string[]; readonly mates: readonly AssemblyMate3D[] }[] } {
  const freeIds = system.bodies.filter(b => !b.fixed).map(b => b.id);
  const idxMap = new Map<string, number>(freeIds.map((id, i) => [id, i]));
  const n = freeIds.length;
  if (n === 0) {
    return {
      componentCount: system.mates.length ? 1 : 0,
      components: system.mates.length ? [{ freeBodyIds: [], mates: system.mates }] : [],
    };
  }
  const parent = Int32Array.from({ length: n }, (_, i) => i);
  const find = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  const union = (a: number, b: number) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[rb] = ra; };

  for (const m of system.mates) {
    const ia = idxMap.get(m.bodyA);
    const ib = idxMap.get(m.bodyB);
    if (ia !== undefined && ib !== undefined) union(ia, ib);
  }

  const compBodies = new Map<number, string[]>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    let list = compBodies.get(r);
    if (!list) { list = []; compBodies.set(r, list); }
    list.push(freeIds[i]);
  }
  const compMates = new Map<number, AssemblyMate3D[]>();
  const fixedOnlyMates: AssemblyMate3D[] = [];
  for (const m of system.mates) {
    const ia = idxMap.get(m.bodyA);
    const ib = idxMap.get(m.bodyB);
    const anchor = ia ?? ib;
    if (anchor === undefined) { fixedOnlyMates.push(m); continue; }
    const r = find(anchor);
    let list = compMates.get(r);
    if (!list) { list = []; compMates.set(r, list); }
    list.push(m);
  }
  const components: { freeBodyIds: string[]; mates: AssemblyMate3D[] }[] = [];
  for (const [r, bodyIds] of compBodies) {
    components.push({ freeBodyIds: bodyIds, mates: compMates.get(r) ?? [] });
  }
  if (fixedOnlyMates.length) {
    if (components.length) components[0].mates.push(...fixedOnlyMates);
    else components.push({ freeBodyIds: [], mates: fixedOnlyMates });
  }
  return { componentCount: components.length, components };
}

/**
 * Computes the central-difference Lie-algebra tangent Jacobian J (m x 6*k) of `mates`
 * with respect to se(3) perturbations of `freeBodyIds`, evaluating only mates incident
 * to each perturbed body (`O(M)` instead of `O(N * M)`).
 */
function computeTangentJacobian(
  mates: readonly AssemblyMate3D[],
  freeBodyIds: readonly string[],
  poses: ReadonlyMap<string, RigidPose3D>,
): { readonly residuals: MateResidualItem[]; readonly J: number[][] } {
  const base = evalMates(mates, poses);
  const m = base.length;
  const cols = freeBodyIds.length * 6;
  const J: number[][] = Array.from({ length: m }, () => new Array<number>(cols).fill(0));
  if (m === 0 || cols === 0) return { residuals: base, J };

  const freeIdx = new Map<string, number>();
  for (let bi = 0; bi < freeBodyIds.length; bi++) freeIdx.set(freeBodyIds[bi], bi);

  const rowOffsets = new Int32Array(mates.length);
  const rowCounts = new Int32Array(mates.length);
  const bodyToMates: number[][] = Array.from({ length: freeBodyIds.length }, () => []);
  let off = 0;
  for (let mi = 0; mi < mates.length; mi++) {
    const mate = mates[mi];
    const cnt = mateResidualCount(mate);
    rowOffsets[mi] = off;
    rowCounts[mi] = cnt;
    off += cnt;
    const biA = freeIdx.get(mate.bodyA);
    if (biA !== undefined) bodyToMates[biA].push(mi);
    const biB = freeIdx.get(mate.bodyB);
    if (biB !== undefined && biB !== biA) bodyToMates[biB].push(mi);
  }

  const eps = 1e-6;
  const inv2Eps = 1 / (2 * eps);
  const plusBuf = new Float64Array(6);
  const minusBuf = new Float64Array(6);

  for (let bi = 0; bi < freeBodyIds.length; bi++) {
    const incident = bodyToMates[bi];
    if (incident.length === 0) continue;
    const bid = freeBodyIds[bi];
    const orig = poses.get(bid)!;
    for (let dof = 0; dof < 6; dof++) {
      const pPlus = applyPoseDelta(
        orig,
        dof === 0 ? eps : 0,
        dof === 1 ? eps : 0,
        dof === 2 ? eps : 0,
        dof === 3 ? eps : 0,
        dof === 4 ? eps : 0,
        dof === 5 ? eps : 0,
      );
      const pMinus = applyPoseDelta(
        orig,
        dof === 0 ? -eps : 0,
        dof === 1 ? -eps : 0,
        dof === 2 ? -eps : 0,
        dof === 3 ? -eps : 0,
        dof === 4 ? -eps : 0,
        dof === 5 ? -eps : 0,
      );
      const col = bi * 6 + dof;
      for (let ii = 0; ii < incident.length; ii++) {
        const mi = incident[ii];
        const mate = mates[mi];
        const isA = mate.bodyA === bid;
        const isB = mate.bodyB === bid;
        const pAPlus = isA ? pPlus : poses.get(mate.bodyA)!;
        const pBPlus = isB ? pPlus : poses.get(mate.bodyB)!;
        const pAMinus = isA ? pMinus : poses.get(mate.bodyA)!;
        const pBMinus = isB ? pMinus : poses.get(mate.bodyB)!;
        evalSingleMateValues(mate, pAPlus, pBPlus, plusBuf, 0);
        evalSingleMateValues(mate, pAMinus, pBMinus, minusBuf, 0);
        const r0 = rowOffsets[mi];
        const cnt = rowCounts[mi];
        for (let r = 0; r < cnt; r++) {
          J[r0 + r][col] = (plusBuf[r] - minusBuf[r]) * inv2Eps;
        }
      }
    }
  }
  return { residuals: base, J };
}

/**
 * Solves a 3D rigid-body assembly mate system using connected-component decomposition and
 * damped SE(3) Lie-algebra Levenberg-Marquardt, returning updated body poses and DOF diagnostics.
 */
export function solveAssemblyMates3D(
  system: AssemblySystem3D,
  options: AssemblySolveOptions3D = {},
): AssemblySolveResult3D {
  const tol = options.tolerance ?? 1e-6;
  const maxIter = options.maxIterations ?? 80;

  const validMateKinds = new Set<string>([
    'coincident-point',
    'coincident-plane',
    'point-on-plane',
    'line-distance',
    'concentric',
    'distance',
    'parallel',
    'perpendicular',
    'angle',
    'revolute',
    'prismatic',
    'fixed-transform',
  ]);
  const finVec = (v: unknown): v is readonly number[] => Array.isArray(v) && v.every(Number.isFinite);
  const bodyIdsSet = new Set<string>();
  const badBodies = new Set<string>();
  for (const b of system.bodies) {
    bodyIdsSet.add(b.id);
    if (!finVec(b.position) || (b.rotation !== undefined && (!finVec(b.rotation) || Math.hypot(...b.rotation) <= 1e-12))) badBodies.add(b.id);
  }
  const invalidMateIds = new Set<string>();
  for (const m of system.mates) {
    const rec = m as Record<string, unknown>;
    let bad = !validMateKinds.has(String(m.kind))
      || !bodyIdsSet.has(m.bodyA)
      || !bodyIdsSet.has(m.bodyB)
      || badBodies.has(m.bodyA)
      || badBodies.has(m.bodyB);
    for (const [k, v] of Object.entries(rec)) {
      if (v === undefined) continue;
      if (typeof v === 'number' && !Number.isFinite(v)) bad = true;
      else if (Array.isArray(v) && (!finVec(v) || (/^(normal|axis|xAxis)/.test(k) && Math.hypot(v[0], v[1], v[2]) <= 1e-12))) bad = true;
    }
    if (bad) invalidMateIds.add(m.id);
  }
  const hasInvalidInput = badBodies.size > 0 || invalidMateIds.size > 0;

  const poses = new Map<string, RigidPose3D>();
  for (const b of system.bodies) {
    poses.set(b.id, { position: [b.position[0], b.position[1], b.position[2]], rotation: normalizeQuat(b.rotation) });
  }
  const dragMap = new Map<string, AssemblyDragTarget3D>();
  for (const d of options.drag ?? []) dragMap.set(d.bodyId, d);

  const { componentCount, components } = decomposeAssemblyComponents(system);
  let totalIterations = 0;

  for (const comp of hasInvalidInput ? [] : components) {
    const bodyIds = comp.freeBodyIds;
    const numFree = bodyIds.length;
    const k = numFree * 6;
    if (k === 0) continue;

    const compDrags: { readonly bi: number; readonly targetPos?: Point; readonly targetRot?: Quat4; readonly w: number }[] = [];
    for (let bi = 0; bi < numFree; bi++) {
      const d = dragMap.get(bodyIds[bi]);
      if (!d) continue;
      compDrags.push({
        bi,
        ...(d.position ? { targetPos: d.position } : {}),
        ...(d.rotation ? { targetRot: normalizeQuat(d.rotation) } : {}),
        w: Math.sqrt(d.weight ?? 1e-3),
      });
    }
    if (comp.mates.length === 0 && compDrags.length === 0) continue;

    // Pre-index component bodies (0..numFree-1 = free, numFree.. = fixed referenced by mates)
    const bodyIdxMap = new Map<string, number>();
    const curPoses: RigidPose3D[] = new Array(numFree);
    for (let bi = 0; bi < numFree; bi++) {
      bodyIdxMap.set(bodyIds[bi], bi);
      curPoses[bi] = poses.get(bodyIds[bi])!;
    }
    const getOrAddBodyIdx = (id: string): number => {
      const existing = bodyIdxMap.get(id);
      if (existing !== undefined) return existing;
      const p = poses.get(id);
      if (!p) throw new Error(`AssemblyMate3D: unknown body '${id}'`);
      const idx = curPoses.length;
      bodyIdxMap.set(id, idx);
      curPoses.push(p);
      return idx;
    };

    const numMates = comp.mates.length;
    const mateAIdx = new Int32Array(numMates);
    const mateBIdx = new Int32Array(numMates);
    const mateRowOffset = new Int32Array(numMates);
    const mateRowCount = new Int32Array(numMates);
    const bodyToMates: number[][] = Array.from({ length: numFree }, () => []);
    let totalRows = 0;
    for (let mi = 0; mi < numMates; mi++) {
      const m = comp.mates[mi];
      const idxA = getOrAddBodyIdx(m.bodyA);
      const idxB = getOrAddBodyIdx(m.bodyB);
      mateAIdx[mi] = idxA;
      mateBIdx[mi] = idxB;
      mateRowOffset[mi] = totalRows;
      const cnt = mateResidualCount(m);
      mateRowCount[mi] = cnt;
      totalRows += cnt;
      if (idxA < numFree) bodyToMates[idxA].push(mi);
      if (idxB < numFree && idxB !== idxA) bodyToMates[idxB].push(mi);
    }

    const candPoses: RigidPose3D[] = curPoses.slice();
    const resBuf = new Float64Array(totalRows);
    const candResBuf = new Float64Array(totalRows);
    const plusBuf = new Float64Array(6);
    const minusBuf = new Float64Array(6);
    // Compact sparse Jacobian blocks: at most 2 free bodies (6 DOFs each) per mate row
    const JA = new Float64Array(totalRows * 6);
    const JB = new Float64Array(totalRows * 6);
    const H = new Float64Array(k * k);
    const L = new Float64Array(k * k);
    const firstNz = new Int32Array(k);
    const g = new Float64Array(k);
    const stepBuf = new Float64Array(k);

    const evalObjFast = (poseArr: readonly RigidPose3D[], outRes: Float64Array, useDrag: boolean) => {
      let hardObj = 0;
      let maxR = 0;
      for (let mi = 0; mi < numMates; mi++) {
        const r0 = mateRowOffset[mi];
        const cnt = evalSingleMateValues(comp.mates[mi], poseArr[mateAIdx[mi]], poseArr[mateBIdx[mi]], outRes, r0);
        for (let r = 0; r < cnt; r++) {
          const v = outRes[r0 + r];
          hardObj += v * v;
          const av = v < 0 ? -v : v;
          if (av > maxR) maxR = av;
        }
      }
      let softObj = 0;
      if (useDrag) {
        for (let di = 0; di < compDrags.length; di++) {
          const d = compDrags[di];
          const p = poseArr[d.bi];
          if (d.targetPos) {
            const dx = d.w * (p.position[0] - d.targetPos[0]);
            const dy = d.w * (p.position[1] - d.targetPos[1]);
            const dz = d.w * (p.position[2] - d.targetPos[2]);
            softObj += dx * dx + dy * dy + dz * dz;
          }
          if (d.targetRot) {
            const er = logQuat(mulQuat(p.rotation, conjQuat(d.targetRot)));
            softObj += d.w * d.w * (er[0] * er[0] + er[1] * er[1] + er[2] * er[2]);
          }
        }
      }
      return { hardObj, softObj, totalObj: hardObj + softObj, maxR };
    };

    const eps = 1e-6;
    const inv2Eps = 1 / (2 * eps);

    const runLmLoop = (useDrag: boolean, limitIter: number, initLambda: number) => {
      let cur = evalObjFast(curPoses, resBuf, useDrag);
      let lambda = initLambda;
      let escapesUsed = 0;
      const maxEscapes = 3;
      const bestPoses = curPoses.slice();
      let bestHardObj = cur.hardObj;
      let bestMaxR = cur.maxR;
      for (let it = 0; it < limitIter; it++) {
        if (cur.maxR <= tol && (!useDrag || compDrags.length === 0)) break;
        totalIterations++;

        // 1. Sparse incident-mate Jacobian computation (O(M))
        for (let bi = 0; bi < numFree; bi++) {
          const incident = bodyToMates[bi];
          if (incident.length === 0) continue;
          const orig = curPoses[bi];
          for (let dof = 0; dof < 6; dof++) {
            const pPlus = applyPoseDelta(
              orig,
              dof === 0 ? eps : 0,
              dof === 1 ? eps : 0,
              dof === 2 ? eps : 0,
              dof === 3 ? eps : 0,
              dof === 4 ? eps : 0,
              dof === 5 ? eps : 0,
            );
            const pMinus = applyPoseDelta(
              orig,
              dof === 0 ? -eps : 0,
              dof === 1 ? -eps : 0,
              dof === 2 ? -eps : 0,
              dof === 3 ? -eps : 0,
              dof === 4 ? -eps : 0,
              dof === 5 ? -eps : 0,
            );
            for (let ii = 0; ii < incident.length; ii++) {
              const mi = incident[ii];
              const m = comp.mates[mi];
              const idxA = mateAIdx[mi];
              const idxB = mateBIdx[mi];
              const isA = idxA === bi;
              const isB = idxB === bi;
              evalSingleMateValues(m, isA ? pPlus : curPoses[idxA], isB ? pPlus : curPoses[idxB], plusBuf, 0);
              evalSingleMateValues(m, isA ? pMinus : curPoses[idxA], isB ? pMinus : curPoses[idxB], minusBuf, 0);
              const r0 = mateRowOffset[mi];
              const cnt = mateRowCount[mi];
              for (let r = 0; r < cnt; r++) {
                const deriv = (plusBuf[r] - minusBuf[r]) * inv2Eps;
                const jOff = (r0 + r) * 6 + dof;
                if (isA) JA[jOff] = deriv;
                if (isB) JB[jOff] = deriv;
              }
            }
          }
        }

        // 2. Sparse O(M) normal-equations assembly: H = J^T J, g = -J^T r
        H.fill(0);
        g.fill(0);
        for (let mi = 0; mi < numMates; mi++) {
          const idxA = mateAIdx[mi];
          const idxB = mateBIdx[mi];
          const hasA = idxA < numFree;
          const hasB = idxB < numFree && idxB !== idxA;
          const r0 = mateRowOffset[mi];
          const cnt = mateRowCount[mi];
          const a0 = idxA * 6;
          const b0 = idxB * 6;

          for (let r = 0; r < cnt; r++) {
            const rv = resBuf[r0 + r];
            const jBase = (r0 + r) * 6;
            if (hasA) {
              for (let c1 = 0; c1 < 6; c1++) {
                const va = JA[jBase + c1];
                if (va === 0) continue;
                g[a0 + c1] -= va * rv;
                const hRow = (a0 + c1) * k + a0;
                for (let c2 = 0; c2 < 6; c2++) {
                  H[hRow + c2] += va * JA[jBase + c2];
                }
              }
            }
            if (hasB) {
              for (let c1 = 0; c1 < 6; c1++) {
                const vb = JB[jBase + c1];
                if (vb === 0) continue;
                g[b0 + c1] -= vb * rv;
                const hRow = (b0 + c1) * k + b0;
                for (let c2 = 0; c2 < 6; c2++) {
                  H[hRow + c2] += vb * JB[jBase + c2];
                }
              }
            }
            if (hasA && hasB) {
              for (let c1 = 0; c1 < 6; c1++) {
                const va = JA[jBase + c1];
                if (va === 0) continue;
                const hRowAB = (a0 + c1) * k + b0;
                for (let c2 = 0; c2 < 6; c2++) {
                  const prod = va * JB[jBase + c2];
                  if (prod !== 0) {
                    H[hRowAB + c2] += prod;
                    H[(b0 + c2) * k + (a0 + c1)] += prod;
                  }
                }
              }
            }
          }
        }

        if (useDrag) {
          for (let di = 0; di < compDrags.length; di++) {
            const d = compDrags[di];
            const w2 = d.w * d.w;
            const p = curPoses[d.bi];
            const base = d.bi * 6;
            if (d.targetPos) {
              H[base * k + base] += w2; g[base] -= w2 * (p.position[0] - d.targetPos[0]);
              H[(base + 1) * k + (base + 1)] += w2; g[base + 1] -= w2 * (p.position[1] - d.targetPos[1]);
              H[(base + 2) * k + (base + 2)] += w2; g[base + 2] -= w2 * (p.position[2] - d.targetPos[2]);
            }
            if (d.targetRot) {
              const er = logQuat(mulQuat(p.rotation, conjQuat(d.targetRot)));
              H[(base + 3) * k + (base + 3)] += w2; g[base + 3] -= w2 * er[0];
              H[(base + 4) * k + (base + 4)] += w2; g[base + 4] -= w2 * er[1];
              H[(base + 5) * k + (base + 5)] += w2; g[base + 5] -= w2 * er[2];
            }
          }
        }

        // 3. Damped LM step via fast SPD Cholesky (with dense LU fallback)
        let accepted = false;
        let stepNorm = 0;
        for (let tries = 0; tries < 10; tries++) {
          let step: Float64Array | null = solveCholeskyFlat(H, g, L, stepBuf, firstNz, k, lambda) ? stepBuf : null;
          if (!step) step = solveDenseFlat(H, g, k, lambda);
          if (!step) { lambda = Math.min(1e10, lambda * 10); continue; }
          stepNorm = 0;
          for (let bi = 0; bi < numFree; bi++) {
            const b0 = bi * 6;
            // Clamp rotational step per iteration to <= 0.5 rad for smooth SO(3) convergence.
            const rotLen = Math.hypot(step[b0 + 3], step[b0 + 4], step[b0 + 5]);
            const rScale = rotLen > 0.5 ? 0.5 / rotLen : 1;
            const dx = step[b0], dy = step[b0 + 1], dz = step[b0 + 2];
            const wx = step[b0 + 3] * rScale, wy = step[b0 + 4] * rScale, wz = step[b0 + 5] * rScale;
            const aDx = dx < 0 ? -dx : dx, aDy = dy < 0 ? -dy : dy, aDz = dz < 0 ? -dz : dz;
            const aWx = wx < 0 ? -wx : wx, aWy = wy < 0 ? -wy : wy, aWz = wz < 0 ? -wz : wz;
            if (aDx > stepNorm) stepNorm = aDx;
            if (aDy > stepNorm) stepNorm = aDy;
            if (aDz > stepNorm) stepNorm = aDz;
            if (aWx > stepNorm) stepNorm = aWx;
            if (aWy > stepNorm) stepNorm = aWy;
            if (aWz > stepNorm) stepNorm = aWz;
            candPoses[bi] = applyPoseDelta(curPoses[bi], dx, dy, dz, wx, wy, wz);
          }
          const next = evalObjFast(candPoses, candResBuf, useDrag);
          if (next.totalObj < cur.totalObj - 1e-16 || (!useDrag && next.hardObj < cur.hardObj)) {
            for (let bi = 0; bi < numFree; bi++) curPoses[bi] = candPoses[bi];
            resBuf.set(candResBuf);
            cur = next;
            if (cur.hardObj < bestHardObj) {
              bestHardObj = cur.hardObj;
              bestMaxR = cur.maxR;
              for (let bi = 0; bi < numFree; bi++) bestPoses[bi] = curPoses[bi];
            }
            lambda = Math.max(1e-10, lambda * 0.3);
            accepted = true;
            break;
          }
          lambda = Math.min(1e10, lambda * 10);
        }
        if (!accepted) {
          // Deterministic stationary-point escape for symmetric initial configurations
          // (0 deg angle/perpendicular, d=0 distance, 180 deg antipodal axis alignment, #4327).
          if (cur.maxR > tol && escapesUsed < maxEscapes) {
            escapesUsed++;
            const ampPos = 0.15 * escapesUsed;
            const ampRot = 0.22 * escapesUsed;
            for (let bi = 0; bi < numFree; bi++) {
              const s = (bi + 1) * 1.61803398875 + escapesUsed * 2.399963229728653;
              const dx = ampPos * Math.cos(s);
              const dy = ampPos * Math.sin(s * 1.37);
              const dz = ampPos * Math.cos(s * 0.73 + 0.5);
              const wx = ampRot * Math.sin(s * 1.13 + 0.2);
              const wy = ampRot * Math.cos(s * 1.71 + 0.4);
              const wz = ampRot * Math.sin(s * 0.89 + 0.8);
              curPoses[bi] = applyPoseDelta(bestPoses[bi], dx, dy, dz, wx, wy, wz);
            }
            cur = evalObjFast(curPoses, resBuf, useDrag);
            lambda = 1e-3;
            continue;
          }
          break;
        }
        if (cur.maxR <= tol && stepNorm <= tol * 0.1) break;
      }
      if (bestMaxR < cur.maxR && cur.maxR > tol) {
        for (let bi = 0; bi < numFree; bi++) curPoses[bi] = bestPoses[bi];
        cur = evalObjFast(curPoses, resBuf, useDrag);
      }
      return cur;
    };

    const afterA = runLmLoop(compDrags.length > 0, maxIter, 1e-3);
    // Phase B: Hard projection polish back onto exact mates after soft drag.
    if (compDrags.length > 0 && comp.mates.length > 0 && afterA.maxR > tol) {
      runLmLoop(false, 25, 1e-6);
    }

    for (let bi = 0; bi < numFree; bi++) {
      poses.set(bodyIds[bi], curPoses[bi]);
    }
  }

  // Final evaluation & block-diagonal per-component Householder QR mobility / redundancy diagnostics.
  // Because connected components share no bodies or mates, the global Jacobian is block-diagonal:
  // rank(J) = sum_c rank(J_c), avoiding O(N^3) blowup on large multi-subassembly graphs.
  const freeBodyIds = system.bodies.filter(b => !b.fixed).map(b => b.id);
  const unknownCount = freeBodyIds.length * 6;
  const finalRes = evalMates(system.mates, poses);

  let maxResidual = hasInvalidInput ? Infinity : 0;
  const conflictingSet = new Set<string>(invalidMateIds);
  for (const r of finalRes) {
    const bad = !Number.isFinite(r.value);
    const absV = bad ? Infinity : Math.abs(r.value);
    if (absV > maxResidual) maxResidual = absV;
    if (bad || absV > tol) conflictingSet.add(r.mateId);
  }
  const converged = !hasInvalidInput && Number.isFinite(maxResidual) && maxResidual <= tol && conflictingSet.size === 0;

  let rank = 0;
  const redundantSet = new Set<string>();
  const underConstrainedSet = new Set<string>();
  const MAX_EXACT_QR_UNKNOWNS = 120;

  for (const comp of components) {
    const compFree = comp.freeBodyIds;
    const compUnknowns = compFree.length * 6;
    if (compUnknowns === 0) continue;
    if (comp.mates.length === 0) {
      for (const id of compFree) underConstrainedSet.add(id);
      continue;
    }
    if (compUnknowns > MAX_EXACT_QR_UNKNOWNS) {
      // Sparse row-basis Gram-Schmidt orthogonalization avoids dense O(N^3) memory/time blowup
      // while accurately detecting linear dependence (rank deficiency & redundant mates) past 120 unknowns (#4410).
      const { residuals: compRes, J: compJ } = computeTangentJacobian(comp.mates, compFree, poses);
      const basis: Map<number, number>[] = [];
      let maxRowNorm = 0;
      const rowNorms = compJ.map(row => {
        let s = 0;
        for (let c = 0; c < row.length; c++) {
          const v = row[c];
          if (v !== 0) s += v * v;
        }
        const n = Math.sqrt(s);
        if (n > maxRowNorm) maxRowNorm = n;
        return n;
      });
      const absTol = Math.max(1e-12, maxRowNorm * 1e-8);
      for (let ri = 0; ri < compJ.length; ri++) {
        if (rowNorms[ri] <= absTol) {
          const mid = compRes[ri].mateId;
          if (!conflictingSet.has(mid)) redundantSet.add(mid);
          continue;
        }
        const vec = new Map<number, number>();
        const row = compJ[ri];
        for (let c = 0; c < row.length; c++) {
          if (Math.abs(row[c]) > 1e-15) vec.set(c, row[c]);
        }
        for (const b of basis) {
          let dp = 0;
          for (const [col, bv] of b) {
            const rv = vec.get(col);
            if (rv !== undefined) dp += rv * bv;
          }
          if (dp === 0) continue;
          for (const [col, bv] of b) {
            const nv = (vec.get(col) ?? 0) - dp * bv;
            if (Math.abs(nv) > 1e-15) vec.set(col, nv);
            else vec.delete(col);
          }
        }
        let n2 = 0;
        for (const v of vec.values()) n2 += v * v;
        const n = Math.sqrt(n2);
        if (n > absTol) {
          const inv = 1 / n;
          for (const [col, v] of vec) vec.set(col, v * inv);
          basis.push(vec);
        } else {
          const mid = compRes[ri].mateId;
          if (!conflictingSet.has(mid)) redundantSet.add(mid);
        }
      }
      const compRank = basis.length;
      rank += compRank;
      if (compUnknowns > compRank) {
        for (const id of compFree) underConstrainedSet.add(id);
      }
      continue;
    }
    const { residuals: compRes, J: compJ } = computeTangentJacobian(comp.mates, compFree, poses);
    const { rank: compRank, order: compOrder } = qrRank(compJ, compUnknowns);
    rank += compRank;

    if (compJ.length > compRank) {
      const compJT: number[][] = Array.from({ length: compUnknowns }, (_, c) => compJ.map(row => row[c]));
      const rowQr = qrRank(compJT, compJ.length);
      for (let i = rowQr.rank; i < compJ.length; i++) {
        const mid = compRes[rowQr.order[i]].mateId;
        if (!conflictingSet.has(mid)) redundantSet.add(mid);
      }
    }

    const freeVarSet = new Set<number>();
    for (let i = compRank; i < compUnknowns; i++) freeVarSet.add(compOrder[i]);
    for (let bi = 0; bi < compFree.length; bi++) {
      const b0 = bi * 6;
      if (
        freeVarSet.has(b0) || freeVarSet.has(b0 + 1) || freeVarSet.has(b0 + 2)
        || freeVarSet.has(b0 + 3) || freeVarSet.has(b0 + 4) || freeVarSet.has(b0 + 5)
      ) {
        underConstrainedSet.add(compFree[bi]);
      }
    }
  }

  const dof = Math.max(0, unknownCount - rank);
  const underConstrainedBodyIds = freeBodyIds.filter(id => underConstrainedSet.has(id));

  let status: AssemblySolveStatus3D;
  if (!converged || conflictingSet.size > 0) status = 'conflicting';
  else if (redundantSet.size > 0) status = 'over-constrained';
  else if (dof === 0) status = 'fully-constrained';
  else status = 'under-constrained';

  const outBodies: SolvedAssemblyBody3D[] = system.bodies.map(b => {
    const p = poses.get(b.id)!;
    return { id: b.id, position: p.position, rotation: p.rotation, fixed: Boolean(b.fixed) };
  });

  const redundantMateIds = [...redundantSet];
  const conflictingMateIds = [...conflictingSet];
  const conflictingSubsets: AssemblyConflictSubset[] = [];
  const suggestedFixes: AssemblySuggestedFix[] = [];

  if (conflictingMateIds.length > 0) {
    conflictingSubsets.push({
      code: 'ASM_CONFLICTING_SUBSET',
      kind: 'contradictory',
      mateIds: conflictingMateIds,
      maxResidual,
    });
    for (const mateId of conflictingMateIds) {
      suggestedFixes.push({
        mateId,
        action: invalidMateIds.has(mateId) ? 'verify-reference' : 'adjust-dimension',
        reason: invalidMateIds.has(mateId)
          ? 'Mate contains non-finite values or a degenerate reference vector.'
          : `Mate residual exceeds tolerance (${tol.toExponential(2)}).`,
      });
    }
  }
  if (redundantMateIds.length > 0) {
    conflictingSubsets.push({
      code: 'ASM_OVERCONSTRAINED_REDUNDANT',
      kind: 'redundant',
      mateIds: redundantMateIds,
      maxResidual,
    });
    for (const mateId of redundantMateIds) {
      suggestedFixes.push({
        mateId,
        action: 'suppress',
        reason: 'Mate is linearly dependent on other active constraints in its component.',
      });
    }
  }

  return {
    converged,
    status,
    bodies: outBodies,
    dof,
    rank,
    unknownCount,
    componentCount,
    iterations: totalIterations,
    maxResidual,
    residuals: finalRes,
    redundantMateIds,
    conflictingMateIds,
    conflictingSubsets,
    suggestedFixes,
    underConstrainedBodyIds,
  };
}
