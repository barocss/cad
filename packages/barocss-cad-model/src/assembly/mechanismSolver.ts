// Simultaneous Closed-Loop SE(3) Mechanism Solver & Mobility/DOF Diagnostics (#2173 Part 8).
// Solves closed kinematic loops (4-bar linkages, crank-sliders, 6-bar mechanisms, spatial RSSR loops)
// using damped Levenberg-Marquardt with exact SO(3) exponential map updates, Householder QR Jacobian
// rank analysis (catching redundant constraints & dead-center singularities), and warm-started motion sweeps.
import { add, cross, dot, len, scale, sub, unit, type Vec3 } from '../engine/vec3';
import { eulerOf, matMul, rotationMatrix, type Mat3 } from '../engine/placement';
import type { ResolvedMateConnector } from './partMateConnectors';

export interface MechanismConnectorFrame {
  readonly origin: Vec3;
  readonly xAxis: Vec3;
  readonly zAxis: Vec3;
}

export interface MechanismBody {
  readonly id: string;
  readonly grounded?: boolean;
  /** Initial world position [x, y, z] in mm. */
  readonly position: Vec3;
  /** Initial world Euler rotation [rx, ry, rz] in degrees (same convention as PartInstance). */
  readonly rotation: Vec3;
}

export type MechanismJointKind =
  | 'fastened'
  | 'revolute'
  | 'slider'
  | 'cylindrical'
  | 'ball'
  | 'planar'
  | 'distance';

export interface MechanismJoint {
  readonly id: string;
  readonly kind: MechanismJointKind;
  readonly bodyA: string;
  readonly bodyB: string;
  /** Local connector frame on bodyA (can be taken directly from ResolvedMateConnector). */
  readonly frameA: MechanismConnectorFrame;
  /** Local connector frame on bodyB. */
  readonly frameB: MechanismConnectorFrame;
  /** Optional driven revolute/cylindrical angle in degrees. */
  readonly angleDeg?: number;
  /** Optional driven slider/cylindrical/planar offset in mm. */
  readonly positionMm?: number;
  /** Required for kind: 'distance' (center-to-center link length in mm). */
  readonly distanceMm?: number;
  /** Optional revolute angle limits [minDeg, maxDeg]. */
  readonly angleLimitsDeg?: readonly [number, number];
  /** Optional slider travel limits [minMm, maxMm]. */
  readonly positionLimitsMm?: readonly [number, number];
}

export interface SolvedBodyPose {
  readonly id: string;
  readonly position: Vec3;
  readonly rotation: Vec3;
  readonly matrix: Mat3;
}

export interface SolvedJointState {
  readonly id: string;
  readonly kind: MechanismJointKind;
  readonly angleDeg?: number;
  readonly positionMm?: number;
  readonly distanceMm?: number;
  readonly maxResidual: number;
  readonly limitViolation?: string;
}

export interface MechanismSolveOptions {
  readonly maxIterations?: number;
  readonly tolerance?: number;
  /** Angular residual scale factor in mm/rad (default 50). */
  readonly angularScaleMm?: number;
  /** Enforce joint angleLimitsDeg and positionLimitsMm via an outer active-set loop (default false). */
  readonly enforceLimits?: boolean;
}

export interface MechanismSolveResult {
  readonly converged: boolean;
  readonly iterations: number;
  readonly maxResidual: number;
  readonly rmsResidual: number;
  readonly poses: readonly SolvedBodyPose[];
  readonly joints: readonly SolvedJointState[];
  readonly limitViolations: readonly string[];
}

export interface MechanismDofDiagnostics {
  readonly bodyCount: number;
  readonly groundedCount: number;
  readonly freeBodyCount: number;
  readonly jointCount: number;
  readonly equationCount: number;
  readonly jacobianRank: number;
  /** Actual instantaneous kinematic mobility: 6 * freeBodies - rank(J). */
  readonly actualDof: number;
  /** Classical spatial Gruebler-Kutzbach mobility: 6 * freeBodies - sum(jointConstraints). */
  readonly spatialGrueblerDof: number;
  /** Classical planar Gruebler-Kutzbach mobility: 3 * freeBodies - sum(planarJointConstraints). */
  readonly planarGrueblerDof: number;
  /** Number of redundant constraint equations: equationCount - rank(J). */
  readonly redundantConstraints: number;
  /** Fundamental kinematic loops (each listed as body IDs forming the cycle). */
  readonly closedLoops: readonly (readonly string[])[];
  /** Condition metric (min/max nonzero QR diagonal ratio); < 1e-3 indicates near-singularity / dead-center. */
  readonly conditioningRatio: number;
  readonly nearSingularity: boolean;
}

export interface MechanismSweepStep {
  readonly stepIndex: number;
  readonly driverValues: Readonly<Record<string, number>>;
  readonly converged: boolean;
  readonly maxResidual: number;
  readonly poses: readonly SolvedBodyPose[];
  readonly joints: readonly SolvedJointState[];
  readonly tracedPoints: Readonly<Record<string, Vec3>>;
  readonly limitViolations: readonly string[];
}

export interface MechanismSweepResult {
  readonly steps: readonly MechanismSweepStep[];
  readonly allConverged: boolean;
  readonly maxResidualAcrossSweep: number;
  readonly anyLimitViolations: boolean;
}

/** Helper to convert a ResolvedMateConnector directly into a MechanismConnectorFrame. */
export function connectorFrameFromResolved(c: ResolvedMateConnector): MechanismConnectorFrame {
  return { origin: c.origin, xAxis: c.xAxis, zAxis: c.zAxis };
}

interface BodyState {
  readonly id: string;
  readonly grounded: boolean;
  p: Vec3;
  R: Mat3;
}

interface OrthonormalFrame {
  readonly o: Vec3;
  readonly x: Vec3;
  readonly y: Vec3;
  readonly z: Vec3;
}

function normalizeFrame(f: MechanismConnectorFrame): OrthonormalFrame {
  const z = unit(f.zAxis);
  const xProj = sub(f.xAxis, scale(z, dot(f.xAxis, z)));
  const x = len(xProj) > 1e-9 ? unit(xProj) : unit(cross(Math.abs(z[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], z));
  const y = unit(cross(z, x));
  return { o: f.origin, x, y, z };
}

function applyMat3(M: Mat3, v: Vec3): Vec3 {
  return [
    M[0] * v[0] + M[1] * v[1] + M[2] * v[2],
    M[3] * v[0] + M[4] * v[1] + M[5] * v[2],
    M[6] * v[0] + M[7] * v[1] + M[8] * v[2],
  ];
}

/** Exact Rodrigues SO(3) exponential map exp([w]_x) for small or finite rotation vector w (radians). */
function expSO3(w: Vec3): Mat3 {
  const th = len(w);
  if (th < 1e-12) {
    return [
      1, -w[2], w[1],
      w[2], 1, -w[0],
      -w[1], w[0], 1,
    ];
  }
  const ux = w[0] / th, uy = w[1] / th, uz = w[2] / th;
  const c = Math.cos(th), s = Math.sin(th), k = 1 - c;
  return [
    c + ux * ux * k, ux * uy * k - uz * s, ux * uz * k + uy * s,
    uy * ux * k + uz * s, c + uy * uy * k, uy * uz * k - ux * s,
    uz * ux * k - uy * s, uz * uy * k + ux * s, c + uz * uz * k,
  ];
}

function worldFrame(b: BodyState, f: OrthonormalFrame): OrthonormalFrame {
  return {
    o: add(b.p, applyMat3(b.R, f.o)),
    x: applyMat3(b.R, f.x),
    y: applyMat3(b.R, f.y),
    z: applyMat3(b.R, f.z),
  };
}

function unwrapAngleDeg(rawDeg: number, refDeg: number): number {
  return rawDeg + 360 * Math.round((refDeg - rawDeg) / 360);
}

interface ActiveJointLimit {
  readonly jointIndex: number;
  readonly kind: 'angle' | 'position';
  readonly side: 'min' | 'max';
  readonly boundValue: number;
}

function evalJointResiduals(
  joint: MechanismJoint,
  bA: BodyState,
  bB: BodyState,
  fA: OrthonormalFrame,
  fB: OrthonormalFrame,
  angScale: number,
  out: number[],
  enforceLimits = false,
): void {
  const wA = worldFrame(bA, fA);
  const wB = worldFrame(bB, fB);
  const dp = sub(wB.o, wA.o);

  const pushZAlign = () => {
    // 2 smooth equations enforcing zB || +zA (smooth C0 transition for c < -0.99 approaching angScale * PI at c = -1)
    const c = dot(wA.z, wB.z);
    const rx = dot(wA.z, wB.x);
    const ry = dot(wA.z, wB.y);
    if (c >= -0.99) {
      out.push(angScale * rx, angScale * ry);
    } else {
      const clampedC = Math.max(-1, Math.min(1, c));
      const theta = Math.acos(clampedC);
      const t = (-0.99 - clampedC) / 0.01;
      const s0 = Math.sqrt(1 - 0.99 * 0.99);
      const mag = s0 + t * (theta - s0);
      const projLen = Math.hypot(rx, ry);
      if (projLen > 1e-12) {
        const k = (angScale * mag) / projLen;
        out.push(rx * k, ry * k);
      } else {
        out.push(angScale * mag, 0);
      }
    }
  };

  const clampAngleTarget = (targetDeg: number): number => {
    if (enforceLimits && joint.angleLimitsDeg && joint.angleLimitsDeg[0] <= joint.angleLimitsDeg[1]) {
      const [lo, hi] = joint.angleLimitsDeg;
      return Math.max(lo, Math.min(hi, unwrapAngleDeg(targetDeg, 0.5 * (lo + hi))));
    }
    return targetDeg;
  };

  const clampPositionTarget = (targetMm: number): number => {
    if (enforceLimits && joint.positionLimitsMm && joint.positionLimitsMm[0] <= joint.positionLimitsMm[1]) {
      const [lo, hi] = joint.positionLimitsMm;
      return Math.max(lo, Math.min(hi, targetMm));
    }
    return targetMm;
  };

  switch (joint.kind) {
    case 'fastened': {
      out.push(dp[0], dp[1], dp[2]);
      pushZAlign();
      const twist = Math.atan2(dot(wA.y, wB.x), dot(wA.x, wB.x));
      out.push(angScale * twist);
      break;
    }
    case 'revolute': {
      out.push(dp[0], dp[1], dp[2]);
      pushZAlign();
      if (joint.angleDeg !== undefined) {
        const rad = (clampAngleTarget(joint.angleDeg) * Math.PI) / 180;
        const c = Math.cos(rad), s = Math.sin(rad);
        const xT = add(scale(wA.x, c), scale(wA.y, s));
        const yT = add(scale(wA.x, -s), scale(wA.y, c));
        const err = Math.atan2(dot(yT, wB.x), dot(xT, wB.x));
        out.push(angScale * err);
      }
      break;
    }
    case 'slider': {
      out.push(dot(dp, wA.x), dot(dp, wA.y));
      pushZAlign();
      const twist = Math.atan2(dot(wA.y, wB.x), dot(wA.x, wB.x));
      out.push(angScale * twist);
      if (joint.positionMm !== undefined) {
        out.push(dot(dp, wA.z) - clampPositionTarget(joint.positionMm));
      }
      break;
    }
    case 'cylindrical': {
      out.push(dot(dp, wA.x), dot(dp, wA.y));
      pushZAlign();
      if (joint.angleDeg !== undefined) {
        const rad = (clampAngleTarget(joint.angleDeg) * Math.PI) / 180;
        const c = Math.cos(rad), s = Math.sin(rad);
        const xT = add(scale(wA.x, c), scale(wA.y, s));
        const yT = add(scale(wA.x, -s), scale(wA.y, c));
        out.push(angScale * Math.atan2(dot(yT, wB.x), dot(xT, wB.x)));
      }
      if (joint.positionMm !== undefined) {
        out.push(dot(dp, wA.z) - clampPositionTarget(joint.positionMm));
      }
      break;
    }
    case 'ball': {
      out.push(dp[0], dp[1], dp[2]);
      break;
    }
    case 'planar': {
      out.push(dot(dp, wA.z) - clampPositionTarget(joint.positionMm ?? 0));
      pushZAlign();
      break;
    }
    case 'distance': {
      const target = joint.distanceMm ?? 0;
      out.push(len(dp) - target);
      break;
    }
  }
}

/** Solve A x = b via Gaussian elimination with partial pivoting (returns null if singular). */
function solveLinear(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    let best = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r][col]);
      if (v > best) { best = v; piv = r; }
    }
    if (!(best > 1e-18)) return null;
    if (piv !== col) { const tmp = M[col]; M[col] = M[piv]; M[piv] = tmp; }
    const diag = M[col][col];
    for (let r = col + 1; r < n; r++) {
      const factor = M[r][col] / diag;
      if (Math.abs(factor) < 1e-24) continue;
      for (let c = col; c <= n; c++) M[r][c] -= factor * M[col][c];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let s = M[i][n];
    for (let j = i + 1; j < n; j++) s -= M[i][j] * x[j];
    x[i] = s / M[i][i];
  }
  return x;
}

/** Compute numerical rank and conditioning ratio of an m x n matrix via column-pivoted Householder QR. */
function qrRankAndConditioning(J: readonly (readonly number[])[], m: number, n: number, tol = 1e-6): {
  readonly rank: number;
  readonly ratio: number;
} {
  if (m === 0 || n === 0) return { rank: 0, ratio: 1 };
  const A = J.map(row => [...row]);
  const colNorm2 = new Array<number>(n).fill(0);
  for (let c = 0; c < n; c++) {
    let s = 0;
    for (let r = 0; r < m; r++) s += A[r][c] * A[r][c];
    colNorm2[c] = s;
  }

  const maxK = Math.min(m, n);
  const diagVals: number[] = [];

  for (let k = 0; k < maxK; k++) {
    // Pivot column with largest remaining norm
    let bestCol = k;
    let bestN2 = colNorm2[k];
    for (let c = k + 1; c < n; c++) {
      if (colNorm2[c] > bestN2) { bestN2 = colNorm2[c]; bestCol = c; }
    }
    if (bestCol !== k) {
      for (let r = 0; r < m; r++) {
        const t = A[r][k]; A[r][k] = A[r][bestCol]; A[r][bestCol] = t;
      }
      const tn = colNorm2[k]; colNorm2[k] = colNorm2[bestCol]; colNorm2[bestCol] = tn;
    }

    let norm2 = 0;
    for (let r = k; r < m; r++) norm2 += A[r][k] * A[r][k];
    const norm = Math.sqrt(norm2);
    diagVals.push(norm);
    if (norm <= 1e-14) break;

    const alpha = A[k][k] >= 0 ? -norm : norm;
    const v = new Array<number>(m - k).fill(0);
    v[0] = A[k][k] - alpha;
    for (let r = k + 1; r < m; r++) v[r - k] = A[r][k];
    let vNorm2 = 0;
    for (let i = 0; i < v.length; i++) vNorm2 += v[i] * v[i];
    if (vNorm2 <= 1e-28) continue;

    for (let c = k; c < n; c++) {
      let dotV = 0;
      for (let r = k; r < m; r++) dotV += v[r - k] * A[r][c];
      const beta = (2 * dotV) / vNorm2;
      for (let r = k; r < m; r++) A[r][c] -= beta * v[r - k];
    }

    // Recompute remaining column norms cleanly
    for (let c = k + 1; c < n; c++) {
      let s = 0;
      for (let r = k + 1; r < m; r++) s += A[r][c] * A[r][c];
      colNorm2[c] = s;
    }
  }

  const maxDiag = diagVals.length > 0 ? diagVals[0] : 0;
  if (!(maxDiag > 1e-12)) return { rank: 0, ratio: 0 };
  const threshold = tol * maxDiag;
  let rank = 0;
  let minNonzero = maxDiag;
  for (const d of diagVals) {
    if (d > threshold) {
      rank++;
      if (d < minNonzero) minNonzero = d;
    }
  }
  return { rank, ratio: minNonzero / maxDiag };
}

function buildSystem(bodies: readonly MechanismBody[], joints: readonly MechanismJoint[]) {
  const states: BodyState[] = bodies.map(b => ({
    id: b.id,
    grounded: b.grounded === true,
    p: [...b.position],
    R: rotationMatrix(b.rotation),
  }));
  const stateById = new Map<string, BodyState>(states.map(s => [s.id, s]));
  const freeIndices: number[] = [];
  states.forEach((s, i) => { if (!s.grounded) freeIndices.push(i); });
  const frames = joints.map(j => ({
    joint: j,
    bA: stateById.get(j.bodyA)!,
    bB: stateById.get(j.bodyB)!,
    fA: normalizeFrame(j.frameA),
    fB: normalizeFrame(j.frameB),
  }));
  return { states, stateById, freeIndices, frames };
}

function evalActiveLimitResidual(
  item: ReturnType<typeof buildSystem>['frames'][number],
  limit: ActiveJointLimit,
  angScale: number,
): number {
  const wA = worldFrame(item.bA, item.fA);
  const wB = worldFrame(item.bB, item.fB);
  if (limit.kind === 'angle') {
    const rawDeg = (Math.atan2(dot(wA.y, wB.x), dot(wA.x, wB.x)) * 180) / Math.PI;
    return angScale * (((unwrapAngleDeg(rawDeg, limit.boundValue) - limit.boundValue) * Math.PI) / 180);
  }
  const dp = sub(wB.o, wA.o);
  return dot(dp, wA.z) - limit.boundValue;
}

function evalAllResiduals(
  frames: ReturnType<typeof buildSystem>['frames'],
  angScale: number,
  activeLimits?: readonly ActiveJointLimit[],
  enforceLimits = false,
): number[] {
  const r: number[] = [];
  for (const item of frames) {
    evalJointResiduals(item.joint, item.bA, item.bB, item.fA, item.fB, angScale, r, enforceLimits);
  }
  if (activeLimits) {
    for (const limit of activeLimits) {
      r.push(evalActiveLimitResidual(frames[limit.jointIndex], limit, angScale));
    }
  }
  return r;
}

function computeJacobian(
  states: BodyState[],
  freeIndices: readonly number[],
  frames: ReturnType<typeof buildSystem>['frames'],
  m: number,
  angScale: number,
  activeLimits?: readonly ActiveJointLimit[],
  enforceLimits = false,
): number[][] {
  const nVars = freeIndices.length * 6;
  const J: number[][] = Array.from({ length: m }, () => new Array<number>(nVars).fill(0));
  const hPos = 1e-6;
  const hRot = 1e-6;

  for (let fi = 0; fi < freeIndices.length; fi++) {
    const b = states[freeIndices[fi]];
    const origP: Vec3 = [...b.p];
    const origR: Mat3 = [...b.R];

    for (let k = 0; k < 6; k++) {
      const col = fi * 6 + k;
      const h = k < 3 ? hPos : hRot;

      // +h perturbation
      if (k < 3) {
        b.p = [origP[0] + (k === 0 ? h : 0), origP[1] + (k === 1 ? h : 0), origP[2] + (k === 2 ? h : 0)];
        b.R = origR;
      } else {
        b.p = origP;
        const w: Vec3 = [k === 3 ? h : 0, k === 4 ? h : 0, k === 5 ? h : 0];
        b.R = matMul(expSO3(w), origR);
      }
      const rPlus = evalAllResiduals(frames, angScale, activeLimits, enforceLimits);

      // -h perturbation
      if (k < 3) {
        b.p = [origP[0] - (k === 0 ? h : 0), origP[1] - (k === 1 ? h : 0), origP[2] - (k === 2 ? h : 0)];
        b.R = origR;
      } else {
        b.p = origP;
        const w: Vec3 = [k === 3 ? -h : 0, k === 4 ? -h : 0, k === 5 ? -h : 0];
        b.R = matMul(expSO3(w), origR);
      }
      const rMinus = evalAllResiduals(frames, angScale, activeLimits, enforceLimits);

      // Restore
      b.p = origP;
      b.R = origR;

      const inv2h = 1 / (2 * h);
      for (let row = 0; row < m; row++) {
        J[row][col] = (rPlus[row] - rMinus[row]) * inv2h;
      }
    }
  }
  return J;
}

function measureJointStates(
  frames: ReturnType<typeof buildSystem>['frames'],
  angScale: number,
  enforceLimits = false,
): { readonly joints: SolvedJointState[]; readonly limitViolations: string[] } {
  const out: SolvedJointState[] = [];
  const violations: string[] = [];

  for (const item of frames) {
    const res: number[] = [];
    evalJointResiduals(item.joint, item.bA, item.bB, item.fA, item.fB, angScale, res, enforceLimits);
    const maxResidual = res.reduce((acc, v) => Math.max(acc, Math.abs(v)), 0);
    const wA = worldFrame(item.bA, item.fA);
    const wB = worldFrame(item.bB, item.fB);
    const dp = sub(wB.o, wA.o);

    let angleDeg: number | undefined;
    let positionMm: number | undefined;
    let distanceMm: number | undefined;
    let limitViolation: string | undefined;

    if (item.joint.kind === 'revolute' || item.joint.kind === 'cylindrical') {
      const rawAngleDeg = (Math.atan2(dot(wA.y, wB.x), dot(wA.x, wB.x)) * 180) / Math.PI;
      if (item.joint.angleLimitsDeg) {
        const [lo, hi] = item.joint.angleLimitsDeg;
        angleDeg = unwrapAngleDeg(rawAngleDeg, 0.5 * (lo + hi));
        if (angleDeg < lo - 1e-4 || angleDeg > hi + 1e-4) {
          limitViolation = `${item.joint.id}: angle ${angleDeg.toFixed(2)}° outside [${lo}°, ${hi}°]`;
          violations.push(limitViolation);
        }
      } else {
        angleDeg = rawAngleDeg;
      }
    }
    if (item.joint.kind === 'slider' || item.joint.kind === 'cylindrical' || item.joint.kind === 'planar') {
      positionMm = dot(dp, wA.z);
      if (item.joint.positionLimitsMm) {
        const [lo, hi] = item.joint.positionLimitsMm;
        if (positionMm < lo - 1e-4 || positionMm > hi + 1e-4) {
          limitViolation = `${item.joint.id}: position ${positionMm.toFixed(3)} mm outside [${lo}, ${hi}] mm`;
          violations.push(limitViolation);
        }
      }
    }
    if (item.joint.kind === 'distance') {
      distanceMm = len(dp);
    }

    out.push({
      id: item.joint.id,
      kind: item.joint.kind,
      ...(angleDeg !== undefined ? { angleDeg } : {}),
      ...(positionMm !== undefined ? { positionMm } : {}),
      ...(distanceMm !== undefined ? { distanceMm } : {}),
      maxResidual,
      ...(limitViolation ? { limitViolation } : {}),
    });
  }
  return { joints: out, limitViolations: violations };
}

/**
 * Simultaneously solve all rigid-body poses in an open-chain or closed-loop 3D mechanism using
 * damped Levenberg-Marquardt with exact SO(3) exponential map rotation updates.
 */
export function solveClosedLoopMechanism(
  bodies: readonly MechanismBody[],
  joints: readonly MechanismJoint[],
  options: MechanismSolveOptions = {},
): MechanismSolveResult {
  const maxIter = options.maxIterations ?? 80;
  const tol = options.tolerance ?? 1e-6;
  const angScale = options.angularScaleMm ?? 50;
  const enforceLimits = options.enforceLimits === true;
  const { states, freeIndices, frames } = buildSystem(bodies, joints);

  const nVars = freeIndices.length * 6;
  const activeSet = new Map<string, ActiveJointLimit>();
  const activeLimitWeight = 1e4;
  const maxOuterPasses = enforceLimits ? 10 : 1;

  let mBase = evalAllResiduals(frames, angScale, undefined, enforceLimits).length;
  let totalIter = 0;
  let rFinal: number[] = evalAllResiduals(frames, angScale, undefined, enforceLimits);

  for (let outer = 0; outer < maxOuterPasses; outer++) {
    const activeList = enforceLimits ? Array.from(activeSet.values()) : [];
    let r = evalAllResiduals(frames, angScale, activeList, enforceLimits);
    const m = r.length;
    mBase = m - activeList.length;

    const weightedCost = (res: readonly number[]): number => {
      let s = 0;
      for (let i = 0; i < res.length; i++) {
        const v = i >= mBase ? res[i] * activeLimitWeight : res[i];
        s += v * v;
      }
      return 0.5 * s;
    };

    let cost = weightedCost(r);
    let maxRes = r.reduce((a, v) => Math.max(a, Math.abs(v)), 0);
    let lambda = 1e-4;
    let iter = 0;

    while (iter < maxIter && maxRes > tol && nVars > 0 && m > 0) {
      iter++;
      const J = computeJacobian(states, freeIndices, frames, m, angScale, activeList, enforceLimits);

      // Normal equations: (J^T W^2 J + lambda * I) delta = -J^T W^2 r
      const JTJ: number[][] = Array.from({ length: nVars }, () => new Array<number>(nVars).fill(0));
      const g = new Array<number>(nVars).fill(0);
      for (let row = 0; row < m; row++) {
        const w = row >= mBase ? activeLimitWeight : 1;
        const w2 = w * w;
        const Jr = J[row];
        const rv = r[row];
        for (let i = 0; i < nVars; i++) {
          const Jri = Jr[i];
          if (Jri === 0) continue;
          const w2Jri = w2 * Jri;
          g[i] -= w2Jri * rv;
          for (let j = i; j < nVars; j++) {
            JTJ[i][j] += w2Jri * Jr[j];
          }
        }
      }
      for (let i = 0; i < nVars; i++) {
        for (let j = 0; j < i; j++) JTJ[i][j] = JTJ[j][i];
      }

      let accepted = false;
      for (let attempt = 0; attempt < 10; attempt++) {
        const A = JTJ.map((row, i) => row.map((v, j) => (i === j ? v + lambda : v)));
        const delta = solveLinear(A, g);
        if (!delta) {
          lambda = Math.min(1e10, lambda * 10);
          continue;
        }

        // Trial update
        const saved = freeIndices.map(idx => ({ p: [...states[idx].p] as Vec3, R: [...states[idx].R] as Mat3 }));
        for (let fi = 0; fi < freeIndices.length; fi++) {
          const b = states[freeIndices[fi]];
          const base = fi * 6;
          b.p = [b.p[0] + delta[base], b.p[1] + delta[base + 1], b.p[2] + delta[base + 2]];
          b.R = matMul(expSO3([delta[base + 3], delta[base + 4], delta[base + 5]]), b.R);
        }

        const rNew = evalAllResiduals(frames, angScale, activeList, enforceLimits);
        const costNew = weightedCost(rNew);
        if (costNew < cost) {
          r = rNew;
          cost = costNew;
          maxRes = r.reduce((a, v) => Math.max(a, Math.abs(v)), 0);
          lambda = Math.max(1e-10, lambda * 0.3);
          accepted = true;
          break;
        }
        // Reject and increase damping
        for (let fi = 0; fi < freeIndices.length; fi++) {
          states[freeIndices[fi]].p = saved[fi].p;
          states[freeIndices[fi]].R = saved[fi].R;
        }
        lambda = Math.min(1e10, lambda * 5);
      }

      if (!accepted) break;
    }

    totalIter += iter;
    rFinal = r;

    if (!enforceLimits) break;

    // 1. Check inactive joint limits and activate any violated bounds.
    let activatedAny = false;
    for (let ji = 0; ji < frames.length; ji++) {
      const item = frames[ji];
      const wA = worldFrame(item.bA, item.fA);
      const wB = worldFrame(item.bB, item.fB);
      if ((item.joint.kind === 'revolute' || item.joint.kind === 'cylindrical') && item.joint.angleLimitsDeg) {
        const [lo, hi] = item.joint.angleLimitsDeg;
        const rawDeg = (Math.atan2(dot(wA.y, wB.x), dot(wA.x, wB.x)) * 180) / Math.PI;
        const angDeg = unwrapAngleDeg(rawDeg, 0.5 * (lo + hi));
        const minKey = `${ji}:angle:min`;
        const maxKey = `${ji}:angle:max`;
        if (!activeSet.has(minKey) && !activeSet.has(maxKey)) {
          if (angDeg < lo - 1e-5) {
            activeSet.set(minKey, { jointIndex: ji, kind: 'angle', side: 'min', boundValue: lo });
            activatedAny = true;
          } else if (angDeg > hi + 1e-5) {
            activeSet.set(maxKey, { jointIndex: ji, kind: 'angle', side: 'max', boundValue: hi });
            activatedAny = true;
          }
        }
      }
      if (
        (item.joint.kind === 'slider' || item.joint.kind === 'cylindrical' || item.joint.kind === 'planar') &&
        item.joint.positionLimitsMm
      ) {
        const [lo, hi] = item.joint.positionLimitsMm;
        const posMm = dot(sub(wB.o, wA.o), wA.z);
        const minKey = `${ji}:position:min`;
        const maxKey = `${ji}:position:max`;
        if (!activeSet.has(minKey) && !activeSet.has(maxKey)) {
          if (posMm < lo - 1e-5) {
            activeSet.set(minKey, { jointIndex: ji, kind: 'position', side: 'min', boundValue: lo });
            activatedAny = true;
          } else if (posMm > hi + 1e-5) {
            activeSet.set(maxKey, { jointIndex: ji, kind: 'position', side: 'max', boundValue: hi });
            activatedAny = true;
          }
        }
      }
    }

    if (activatedAny) {
      continue;
    }

    // 2. All inactive bounds are feasible; check least-squares Lagrange multipliers for active bounds.
    if (activeList.length > 0 && nVars > 0) {
      const JFull = computeJacobian(states, freeIndices, frames, m, angScale, activeList, enforceLimits);
      const gBase = new Array<number>(nVars).fill(0);
      for (let row = 0; row < mBase; row++) {
        const Jr = JFull[row];
        const rv = rFinal[row];
        for (let i = 0; i < nVars; i++) {
          gBase[i] += Jr[i] * rv;
        }
      }

      const nAct = activeList.length;
      const gram: number[][] = Array.from({ length: nAct }, () => new Array<number>(nAct).fill(0));
      const rhs = new Array<number>(nAct).fill(0);
      for (let i = 0; i < nAct; i++) {
        const Ji = JFull[mBase + i];
        let rg = 0;
        for (let k = 0; k < nVars; k++) rg += Ji[k] * gBase[k];
        rhs[i] = -rg;
        for (let j = i; j < nAct; j++) {
          const Jj = JFull[mBase + j];
          let s = 0;
          for (let k = 0; k < nVars; k++) s += Ji[k] * Jj[k];
          gram[i][j] = s + (i === j ? 1e-12 : 0);
          gram[j][i] = gram[i][j];
        }
      }

      const multipliers = solveLinear(gram, rhs);
      if (multipliers) {
        let worstKey: string | null = null;
        let worstViolation = 1e-6;
        for (let i = 0; i < nAct; i++) {
          const lim = activeList[i];
          const lam = multipliers[i];
          // For 'max' (q <= hi), valid multiplier has lam >= 0; invalid has lam < 0.
          // For 'min' (q >= lo), valid multiplier has lam <= 0; invalid has lam > 0.
          const violation = lim.side === 'max' ? -lam : lam;
          if (violation > worstViolation) {
            worstViolation = violation;
            worstKey = `${lim.jointIndex}:${lim.kind}:${lim.side}`;
          }
        }
        if (worstKey !== null) {
          activeSet.delete(worstKey);
          continue;
        }
      }
    }

    break;
  }

  let baseSumSq = 0;
  let maxResBase = 0;
  for (let i = 0; i < mBase; i++) {
    const v = rFinal[i];
    baseSumSq += v * v;
    const av = Math.abs(v);
    if (av > maxResBase) maxResBase = av;
  }
  let activeLimitsSatisfied = true;
  for (let i = mBase; i < rFinal.length; i++) {
    if (Math.abs(rFinal[i]) > tol) {
      activeLimitsSatisfied = false;
      break;
    }
  }
  const rmsResidual = mBase > 0 ? Math.sqrt(baseSumSq / mBase) : 0;
  const { joints: jointStates, limitViolations } = measureJointStates(frames, angScale, enforceLimits);
  const poses: SolvedBodyPose[] = states.map(s => ({
    id: s.id,
    position: s.p,
    rotation: eulerOf(s.R),
    matrix: s.R,
  }));

  return {
    converged: maxResBase <= tol && activeLimitsSatisfied,
    iterations: totalIter,
    maxResidual: maxResBase,
    rmsResidual,
    poses,
    joints: jointStates,
    limitViolations,
  };
}

/** Find fundamental closed kinematic cycles in the body-joint graph. */
function findFundamentalLoops(bodies: readonly MechanismBody[], joints: readonly MechanismJoint[]): string[][] {
  const adj = new Map<string, { to: string; jointIdx: number }[]>();
  for (const b of bodies) adj.set(b.id, []);
  joints.forEach((j, idx) => {
    adj.get(j.bodyA)?.push({ to: j.bodyB, jointIdx: idx });
    adj.get(j.bodyB)?.push({ to: j.bodyA, jointIdx: idx });
  });

  const visited = new Set<string>();
  const parent = new Map<string, { node: string; jointIdx: number } | null>();
  const depth = new Map<string, number>();
  const treeJoints = new Set<number>();

  for (const b of bodies) {
    if (visited.has(b.id)) continue;
    visited.add(b.id);
    parent.set(b.id, null);
    depth.set(b.id, 0);
    const queue = [b.id];
    while (queue.length) {
      const u = queue.shift()!;
      for (const edge of adj.get(u) ?? []) {
        if (!visited.has(edge.to)) {
          visited.add(edge.to);
          parent.set(edge.to, { node: u, jointIdx: edge.jointIdx });
          depth.set(edge.to, (depth.get(u) ?? 0) + 1);
          treeJoints.add(edge.jointIdx);
          queue.push(edge.to);
        }
      }
    }
  }

  const loops: string[][] = [];
  joints.forEach((j, idx) => {
    if (treeJoints.has(idx)) return;
    // Chord edge (bodyA, bodyB) closes a fundamental loop via LCA path
    const pathA: string[] = [];
    const pathB: string[] = [];
    let a: string | undefined = j.bodyA;
    let b: string | undefined = j.bodyB;
    while (a && b && a !== b) {
      if ((depth.get(a) ?? 0) >= (depth.get(b) ?? 0)) {
        pathA.push(a);
        a = parent.get(a)?.node;
      } else {
        pathB.push(b);
        b = parent.get(b)?.node;
      }
    }
    if (a) {
      loops.push([...pathA, a, ...pathB.reverse()]);
    }
  });
  return loops;
}

/**
 * Diagnose mechanism mobility (spatial Gruebler-Kutzbach, planar Gruebler, and exact instantaneous
 * Jacobian-rank DOF), redundant constraints, closed-loop cycles, and near-singularity conditioning.
 */
export function diagnoseMechanismDof(
  bodies: readonly MechanismBody[],
  joints: readonly MechanismJoint[],
  options: { readonly angularScaleMm?: number } = {},
): MechanismDofDiagnostics {
  const angScale = options.angularScaleMm ?? 50;
  const { states, freeIndices, frames } = buildSystem(bodies, joints);
  const r = evalAllResiduals(frames, angScale);
  const m = r.length;
  const nVars = freeIndices.length * 6;
  const J = computeJacobian(states, freeIndices, frames, m, angScale);
  const { rank, ratio } = qrRankAndConditioning(J, m, nVars);

  const planarConstraints = joints.reduce((sum, j) => {
    if (j.kind === 'fastened') return sum + 3;
    if (j.kind === 'revolute' || j.kind === 'slider') return sum + 2 + (j.angleDeg !== undefined || j.positionMm !== undefined ? 1 : 0);
    if (j.kind === 'distance') return sum + 1;
    return sum + 2;
  }, 0);

  const freeCount = freeIndices.length;
  const groundedCount = bodies.length - freeCount;

  return {
    bodyCount: bodies.length,
    groundedCount,
    freeBodyCount: freeCount,
    jointCount: joints.length,
    equationCount: m,
    jacobianRank: rank,
    actualDof: nVars - rank,
    spatialGrueblerDof: 6 * freeCount - m,
    planarGrueblerDof: 3 * freeCount - planarConstraints,
    redundantConstraints: Math.max(0, m - rank),
    closedLoops: findFundamentalLoops(bodies, joints),
    conditioningRatio: ratio,
    nearSingularity: rank > 0 && ratio < 1e-3,
  };
}

/**
 * Sweep one or more driven joints smoothly across [start, end] using warm-started continuation
 * (preserving assembly branch continuity without elbow-flipping) and optionally trace coupler points.
 */
export function sweepMechanismMotion(params: {
  readonly bodies: readonly MechanismBody[];
  readonly joints: readonly MechanismJoint[];
  readonly drivers: readonly { readonly jointId: string; readonly parameter: 'angleDeg' | 'positionMm'; readonly start: number; readonly end: number }[];
  readonly steps: number;
  readonly tracePoints?: readonly { readonly id: string; readonly bodyId: string; readonly localPoint: Vec3 }[];
  readonly solveOptions?: MechanismSolveOptions;
}): MechanismSweepResult {
  const totalSteps = Math.max(1, Math.floor(params.steps));
  let currentBodies: MechanismBody[] = params.bodies.map(b => ({ ...b, position: [...b.position], rotation: [...b.rotation] }));
  const stepResults: MechanismSweepStep[] = [];
  let allConverged = true;
  let maxResidualAcrossSweep = 0;
  let anyLimitViolations = false;

  for (let i = 0; i <= totalSteps; i++) {
    const u = i / totalSteps;
    const driverValues: Record<string, number> = {};
    const stepJoints = params.joints.map(j => {
      let next = j;
      for (const drv of params.drivers) {
        if (drv.jointId === j.id) {
          const val = drv.start + (drv.end - drv.start) * u;
          driverValues[drv.jointId] = val;
          next = drv.parameter === 'angleDeg' ? { ...next, angleDeg: val } : { ...next, positionMm: val };
        }
      }
      return next;
    });

    const solved = solveClosedLoopMechanism(currentBodies, stepJoints, params.solveOptions);
    if (!solved.converged) allConverged = false;
    if (solved.maxResidual > maxResidualAcrossSweep) maxResidualAcrossSweep = solved.maxResidual;
    if (solved.limitViolations.length > 0) anyLimitViolations = true;

    const poseMap = new Map(solved.poses.map(p => [p.id, p]));
    const tracedPoints: Record<string, Vec3> = {};
    for (const tp of params.tracePoints ?? []) {
      const pose = poseMap.get(tp.bodyId);
      if (pose) {
        tracedPoints[tp.id] = add(pose.position, applyMat3(pose.matrix, tp.localPoint));
      }
    }

    stepResults.push({
      stepIndex: i,
      driverValues,
      converged: solved.converged,
      maxResidual: solved.maxResidual,
      poses: solved.poses,
      joints: solved.joints,
      tracedPoints,
      limitViolations: solved.limitViolations,
    });

    // Warm-start next step from converged poses for smooth branch continuity
    if (solved.converged) {
      currentBodies = currentBodies.map(b => {
        const pose = poseMap.get(b.id)!;
        return { ...b, position: [...pose.position], rotation: [...pose.rotation] };
      });
    }
  }

  return {
    steps: stepResults,
    allConverged,
    maxResidualAcrossSweep,
    anyLimitViolations,
  };
}
