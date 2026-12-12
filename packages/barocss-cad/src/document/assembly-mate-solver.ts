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

interface MateResidualItem {
  readonly mateId: string;
  readonly component: string;
  readonly value: number;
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
    if (d < -0.999) {
      // Near 180-degree inversion: add non-zero kick along u so LM escapes antipodal saddle.
      out.push({ mateId, component: `${prefix}_u`, value: 2.0 });
      out.push({ mateId, component: `${prefix}_v`, value: 0.0 });
    } else {
      out.push({ mateId, component: `${prefix}_u`, value: dot3(targetB, u) });
      out.push({ mateId, component: `${prefix}_v`, value: dot3(targetB, v) });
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
 * with respect to se(3) perturbations of `freeBodyIds`.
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

  const epsT = 1e-6;
  const epsR = 1e-6;
  const work = new Map(poses);

  for (let bi = 0; bi < freeBodyIds.length; bi++) {
    const bid = freeBodyIds[bi];
    const orig = poses.get(bid)!;
    for (let dof = 0; dof < 6; dof++) {
      const eps = dof < 3 ? epsT : epsR;
      const d = [0, 0, 0, 0, 0, 0];
      d[dof] = eps;
      work.set(bid, applyPoseDelta(orig, d[0], d[1], d[2], d[3], d[4], d[5]));
      const plus = evalMates(mates, work);
      d[dof] = -eps;
      work.set(bid, applyPoseDelta(orig, d[0], d[1], d[2], d[3], d[4], d[5]));
      const minus = evalMates(mates, work);
      work.set(bid, orig);
      const col = bi * 6 + dof;
      const inv2Eps = 1 / (2 * eps);
      for (let ri = 0; ri < m; ri++) {
        J[ri][col] = (plus[ri].value - minus[ri].value) * inv2Eps;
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

  const poses = new Map<string, RigidPose3D>();
  for (const b of system.bodies) {
    poses.set(b.id, { position: [b.position[0], b.position[1], b.position[2]], rotation: normalizeQuat(b.rotation) });
  }
  const dragMap = new Map<string, AssemblyDragTarget3D>();
  for (const d of options.drag ?? []) dragMap.set(d.bodyId, d);

  const { componentCount, components } = decomposeAssemblyComponents(system);
  let totalIterations = 0;

  for (const comp of components) {
    const bodyIds = comp.freeBodyIds;
    const k = bodyIds.length * 6;
    if (k === 0) continue;

    const compDrags: { readonly bi: number; readonly targetPos?: Point; readonly targetRot?: Quat4; readonly w: number }[] = [];
    for (let bi = 0; bi < bodyIds.length; bi++) {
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

    const evalObj = (pMap: ReadonlyMap<string, RigidPose3D>, useDrag: boolean) => {
      const res = evalMates(comp.mates, pMap);
      let hardObj = 0, maxR = 0;
      for (let i = 0; i < res.length; i++) {
        const v = res[i].value;
        hardObj += v * v;
        if (Math.abs(v) > maxR) maxR = Math.abs(v);
      }
      let softObj = 0;
      if (useDrag) {
        for (const d of compDrags) {
          const p = pMap.get(bodyIds[d.bi])!;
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
      return { res, hardObj, softObj, totalObj: hardObj + softObj, maxR };
    };

    const runLmLoop = (useDrag: boolean, limitIter: number, initLambda: number) => {
      let cur = evalObj(poses, useDrag);
      let lambda = initLambda;
      for (let it = 0; it < limitIter; it++) {
        if (cur.maxR <= tol && (!useDrag || compDrags.length === 0)) break;
        totalIterations++;
        const { residuals, J } = computeTangentJacobian(comp.mates, bodyIds, poses);
        const H: Float64Array[] = Array.from({ length: k }, () => new Float64Array(k));
        const g = new Float64Array(k);

        for (let ri = 0; ri < residuals.length; ri++) {
          const row = J[ri], r = residuals[ri].value;
          for (let a = 0; a < k; a++) {
            const va = row[a];
            if (va === 0) continue;
            g[a] -= va * r;
            for (let b = 0; b < k; b++) {
              const vb = row[b];
              if (vb !== 0) H[a][b] += va * vb;
            }
          }
        }

        if (useDrag) {
          for (const d of compDrags) {
            const w2 = d.w * d.w;
            const p = poses.get(bodyIds[d.bi])!;
            const base = d.bi * 6;
            if (d.targetPos) {
              H[base][base] += w2; g[base] -= w2 * (p.position[0] - d.targetPos[0]);
              H[base + 1][base + 1] += w2; g[base + 1] -= w2 * (p.position[1] - d.targetPos[1]);
              H[base + 2][base + 2] += w2; g[base + 2] -= w2 * (p.position[2] - d.targetPos[2]);
            }
            if (d.targetRot) {
              const er = logQuat(mulQuat(p.rotation, conjQuat(d.targetRot)));
              H[base + 3][base + 3] += w2; g[base + 3] -= w2 * er[0];
              H[base + 4][base + 4] += w2; g[base + 4] -= w2 * er[1];
              H[base + 5][base + 5] += w2; g[base + 5] -= w2 * er[2];
            }
          }
        }

        let accepted = false;
        let stepNorm = 0;
        for (let tries = 0; tries < 10; tries++) {
          const Hd = H.map((row, idx) => { const c = row.slice(); c[idx] += lambda * Math.max(1, c[idx]); return c; });
          const step = solveDense(Hd, g, k);
          if (!step) { lambda = Math.min(1e10, lambda * 10); continue; }
          const cand = new Map(poses);
          stepNorm = 0;
          for (let bi = 0; bi < bodyIds.length; bi++) {
            const bid = bodyIds[bi];
            const b0 = bi * 6;
            // Clamp rotational step per iteration to <= 0.5 rad for smooth SO(3) convergence.
            const rotLen = Math.hypot(step[b0 + 3], step[b0 + 4], step[b0 + 5]);
            const rScale = rotLen > 0.5 ? 0.5 / rotLen : 1;
            const dx = step[b0], dy = step[b0 + 1], dz = step[b0 + 2];
            const wx = step[b0 + 3] * rScale, wy = step[b0 + 4] * rScale, wz = step[b0 + 5] * rScale;
            stepNorm = Math.max(stepNorm, Math.abs(dx), Math.abs(dy), Math.abs(dz), Math.abs(wx), Math.abs(wy), Math.abs(wz));
            cand.set(bid, applyPoseDelta(poses.get(bid)!, dx, dy, dz, wx, wy, wz));
          }
          const next = evalObj(cand, useDrag);
          if (next.totalObj < cur.totalObj - 1e-16 || (!useDrag && next.hardObj < cur.hardObj)) {
            for (const bid of bodyIds) poses.set(bid, cand.get(bid)!);
            cur = next;
            lambda = Math.max(1e-10, lambda * 0.3);
            accepted = true;
            break;
          }
          lambda = Math.min(1e10, lambda * 10);
        }
        if (!accepted || (cur.maxR <= tol && stepNorm <= tol * 0.1)) break;
      }
      return cur;
    };

    const afterA = runLmLoop(compDrags.length > 0, maxIter, 1e-3);
    // Phase B: Hard projection polish back onto exact mates after soft drag.
    if (compDrags.length > 0 && comp.mates.length > 0 && afterA.maxR > tol) {
      runLmLoop(false, 25, 1e-6);
    }
  }

  // Final evaluation & block-diagonal per-component Householder QR mobility / redundancy diagnostics.
  // Because connected components share no bodies or mates, the global Jacobian is block-diagonal:
  // rank(J) = sum_c rank(J_c), avoiding O(N^3) blowup on large multi-subassembly graphs.
  const freeBodyIds = system.bodies.filter(b => !b.fixed).map(b => b.id);
  const unknownCount = freeBodyIds.length * 6;
  const finalRes = evalMates(system.mates, poses);

  let maxResidual = 0;
  const conflictingSet = new Set<string>();
  for (const r of finalRes) {
    if (Math.abs(r.value) > maxResidual) maxResidual = Math.abs(r.value);
    if (Math.abs(r.value) > tol) conflictingSet.add(r.mateId);
  }
  const converged = maxResidual <= tol;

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
      const compRes = evalMates(comp.mates, poses);
      const compRank = Math.min(compUnknowns, compRes.length);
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
    redundantMateIds: [...redundantSet],
    conflictingMateIds: [...conflictingSet],
    underConstrainedBodyIds,
  };
}
