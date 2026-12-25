// Kinematic Joint Contact-Limit Sweep with Relative-Motion Pair Filter (#30987).
// Sweeps a driven revolute (deg) or slider (mm) joint across [minValue, maxValue], filtering out
// static / rigidly co-moving occurrence pairs whose relative SE(3) transform does not change across
// the sweep so stationary touches never false-trigger a kinematic travel stop.
import { quatToMat3 } from './builder.js';
import { solveAssembly } from './solver.js';
import { checkAssemblyInterference } from './analysis.js';
import { brepEnclosingBounds } from '../brep/brep-enclosing-bounds.js';
import type { AssemblyLike, AssemblySolveOptions, AssemblySolveResult } from './types.js';
import type { RigidPose3D } from '../document/assembly-mate-solver.js';
import { clamp } from '../core/vec3.js';

export interface JointContactSweepOptions {
  /** Driven revolute or slider mate ID to sweep. */
  readonly mateId: string;
  /** Sweep start value (degrees for `revolute`, mm for `slider`). */
  readonly minValue: number;
  /** Sweep end value (degrees for `revolute`, mm for `slider`). */
  readonly maxValue: number;
  /** Number of uniform sweep intervals (default: 18; evaluates `steps + 1` samples). */
  readonly steps?: number;
  /** Optional bisection refinement iterations around the first contact transition (default: 6). */
  readonly refineSteps?: number;
  /** Surface touch tolerance in mm below which overlap counts as contact (default: `1e-3`). */
  readonly touchToleranceMm?: number;
  /** Base drive values for other mates during the sweep. */
  readonly baseDrives?: Readonly<Record<string, number>>;
  /** Optional additional occurrence pairs to ignore. */
  readonly ignorePairs?: readonly (readonly [string, string])[];
  /** Optional solve options forwarded to `solveAssembly`. */
  readonly solveOptions?: Omit<AssemblySolveOptions, 'drives'>;
}

export interface JointContactSweepSample {
  readonly value: number;
  readonly hasContact: boolean;
  readonly minClearanceMm: number;
  readonly contactPair: readonly [string, string] | null;
}

export interface JointContactSweepResult {
  readonly mateId: string;
  readonly sweepRange: readonly [number, number];
  /** First drive value in `[minValue, maxValue]` where a relatively-moving pair enters contact, or `null` if collision-free. */
  readonly firstContactValue: number | null;
  /** Collision-free travel range `[minValue, freeMax]` starting from `minValue`. */
  readonly freeRange: readonly [number, number];
  readonly contactPair: readonly [string, string] | null;
  readonly minClearanceMm: number;
  /** Pairs filtered out because their relative transform remained rigid/stationary across the sweep. */
  readonly filteredStaticPairs: readonly (readonly [string, string])[];
  readonly samples: readonly JointContactSweepSample[];
}

function relativeTransformSignature(poseA: RigidPose3D, poseB: RigidPose3D): readonly number[] {
  const ra = quatToMat3(poseA.rotation);
  const rb = quatToMat3(poseB.rotation);
  // Relative translation in A's local frame: R_A^T * (p_B - p_A)
  const dx = poseB.position[0] - poseA.position[0];
  const dy = poseB.position[1] - poseA.position[1];
  const dz = poseB.position[2] - poseA.position[2];
  const tx = ra[0] * dx + ra[3] * dy + ra[6] * dz;
  const ty = ra[1] * dx + ra[4] * dy + ra[7] * dz;
  const tz = ra[2] * dx + ra[5] * dy + ra[8] * dz;
  // Relative rotation matrix R_A^T * R_B (9 entries)
  const out = [tx, ty, tz];
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      out.push(ra[i] * rb[j] + ra[3 + i] * rb[3 + j] + ra[6 + i] * rb[6 + j]);
    }
  }
  return out;
}

function sameSignature(a: readonly number[], b: readonly number[], posTol = 1e-6, rotTol = 1e-6): boolean {
  for (let i = 0; i < 3; i++) {
    if (Math.abs(a[i] - b[i]) > posTol) return false;
  }
  for (let i = 3; i < 12; i++) {
    if (Math.abs(a[i] - b[i]) > rotTol) return false;
  }
  return true;
}

interface BodyBoundsInfo {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
  readonly radius: number;
}

function collectBodyBounds(solved: AssemblySolveResult): ReadonlyMap<string, BodyBoundsInfo> {
  const out = new Map<string, BodyBoundsInfo>();
  for (const body of solved.resolvedBodies) {
    const b = brepEnclosingBounds(body.brep);
    const dx = b.max[0] - b.min[0];
    const dy = b.max[1] - b.min[1];
    const dz = b.max[2] - b.min[2];
    const radius = 0.5 * Math.hypot(dx, dy, dz);
    out.set(body.id, { min: b.min, max: b.max, radius: Number.isFinite(radius) ? radius : 0 });
  }
  return out;
}

function rotationDeltaRad(poseA: RigidPose3D, poseB: RigidPose3D): number {
  const ra = quatToMat3(poseA.rotation);
  const rb = quatToMat3(poseB.rotation);
  // trace(R_A^T * R_B) = sum_i col_i(A) . col_i(B) = sum_k ra[k] * rb[k]
  let tr = 0;
  for (let k = 0; k < 9; k++) tr += ra[k] * rb[k];
  const cosTheta = clamp(0.5 * (tr - 1), -1, 1);
  return Math.acos(cosTheta);
}

function maxPointDisplacement(poseA: RigidPose3D, poseB: RigidPose3D, radius: number): { readonly disp: number; readonly sagitta: number } {
  const trans = Math.hypot(
    poseB.position[0] - poseA.position[0],
    poseB.position[1] - poseA.position[1],
    poseB.position[2] - poseA.position[2],
  );
  const dTheta = rotationDeltaRad(poseA, poseB);
  const rotDisp = 2 * radius * Math.sin(0.5 * dTheta);
  const sagitta = radius * (1 - Math.cos(0.5 * dTheta));
  return { disp: trans + rotDisp, sagitta };
}

function aabbSeparation(a: BodyBoundsInfo, b: BodyBoundsInfo): number {
  let sq = 0;
  for (let k = 0; k < 3; k++) {
    if (a.max[k] < b.min[k]) {
      const d = b.min[k] - a.max[k];
      sq += d * d;
    } else if (b.max[k] < a.min[k]) {
      const d = a.min[k] - b.max[k];
      sq += d * d;
    }
  }
  return Math.sqrt(sq);
}

function sweptAabbsOverlap(
  a0: BodyBoundsInfo,
  a1: BodyBoundsInfo,
  padA: number,
  b0: BodyBoundsInfo,
  b1: BodyBoundsInfo,
  padB: number,
  tol: number,
): boolean {
  const extra = padA + padB + tol;
  for (let k = 0; k < 3; k++) {
    const aMin = Math.min(a0.min[k], a1.min[k]) - extra;
    const aMax = Math.max(a0.max[k], a1.max[k]) + extra;
    const bMin = Math.min(b0.min[k], b1.min[k]);
    const bMax = Math.max(b0.max[k], b1.max[k]);
    if (aMax < bMin || bMax < aMin) return false;
  }
  return true;
}


/**
 * Sweep a kinematic revolute or slider joint across `[minValue, maxValue]` to find its first
 * physical contact limit, automatically filtering out stationary or rigidly co-moving part pairs
 * whose relative `SE(3)` transform does not vary along the sweep (#30987).
 */
export function sweepJointContactLimits(
  assembly: AssemblyLike,
  options: JointContactSweepOptions,
): JointContactSweepResult {
  const steps = clamp(Math.floor(options.steps ?? 18), 1, 360);
  const refineSteps = clamp(Math.floor(options.refineSteps ?? 6), 0, 20);
  const touchToleranceMm = options.touchToleranceMm ?? 1e-3;
  const baseDrives = options.baseDrives ?? {};

  const solveAt = (value: number): AssemblySolveResult => solveAssembly(assembly, {
    ...(options.solveOptions ?? {}),
    drives: { ...baseDrives, [options.mateId]: value },
  });

  // Sample start, end, midpoint, and incommensurable/irrational interior fractions so periodic multi-turn
  // (e.g. 0..720 deg) or rational gear-ratio motions never alias into false static-pair filtering (#4396).
  const solvedStart = solveAt(options.minValue);
  const solvedEnd = solveAt(options.maxValue);
  const span = options.maxValue - options.minValue;
  const probeFractions = [1 / (3 * Math.PI), 1 / Math.E, 0.5, Math.SQRT1_2, 1 - 1 / (5 * Math.PI)];
  const probePoses = [
    solvedStart.poses,
    ...probeFractions.map(t => solveAt(options.minValue + span * t).poses),
    solvedEnd.poses,
  ];
  const pStart = solvedStart.poses;

  const partIds = Object.keys(pStart);
  const filteredStaticPairs: [string, string][] = [];
  for (let i = 0; i < partIds.length; i++) {
    for (let j = i + 1; j < partIds.length; j++) {
      const idA = partIds[i];
      const idB = partIds[j];
      const sig0 = relativeTransformSignature(pStart[idA], pStart[idB]);
      let isStatic = true;
      for (let pi = 1; pi < probePoses.length; pi++) {
        const sigK = relativeTransformSignature(probePoses[pi][idA], probePoses[pi][idB]);
        if (!sameSignature(sig0, sigK)) {
          isStatic = false;
          break;
        }
      }
      if (isStatic) {
        filteredStaticPairs.push([idA, idB]);
      }
    }
  }

  const allIgnored: [string, string][] = [
    ...filteredStaticPairs,
    ...(options.ignorePairs ?? []).map(([a, b]) => [a, b] as [string, string]),
  ];

  const ignoredKeySet = new Set<string>();
  for (const [a, b] of allIgnored) {
    ignoredKeySet.add(`${a}\0${b}`);
    ignoredKeySet.add(`${b}\0${a}`);
  }

  const evalContactSolved = (
    value: number,
    cached?: AssemblySolveResult,
  ): { readonly sample: JointContactSweepSample; readonly solved: AssemblySolveResult } => {
    const solved = cached ?? solveAt(value);
    const report = checkAssemblyInterference(solved, {
      ignorePairs: allIgnored,
      touchToleranceMm,
      computeExactVolume: true,
      segmentsPerQuarter: 6,
    });
    const hit = report.pairs.find(p => p.classification === 'collision' || p.interfering);
    return {
      solved,
      sample: {
        value,
        hasContact: hit !== undefined,
        minClearanceMm: report.minClearanceMm,
        contactPair: hit ? [hit.idA, hit.idB] : null,
      },
    };
  };

  // Recursive swept-AABB + conservative-advancement subdivision (#5166) so thin obstacles
  // cannot be tunneled through between adjacent coarse samples.
  const MAX_SUBDIV_DEPTH = 10;
  const mayTunnelInInterval = (solvedLo: AssemblySolveResult, solvedHi: AssemblySolveResult): boolean => {
    const boundsLo = collectBodyBounds(solvedLo);
    const boundsHi = collectBodyBounds(solvedHi);
    const motion = new Map<string, { readonly disp: number; readonly sagitta: number }>();
    for (const id of partIds) {
      const pLo = solvedLo.poses[id];
      const pHi = solvedHi.poses[id];
      const bLo = boundsLo.get(id);
      if (!pLo || !pHi || !bLo) continue;
      motion.set(id, maxPointDisplacement(pLo, pHi, bLo.radius));
    }
    for (let i = 0; i < partIds.length; i++) {
      const idA = partIds[i];
      const aLo = boundsLo.get(idA);
      const aHi = boundsHi.get(idA);
      const mA = motion.get(idA);
      if (!aLo || !aHi || !mA) continue;
      for (let j = i + 1; j < partIds.length; j++) {
        const idB = partIds[j];
        if (ignoredKeySet.has(`${idA}\0${idB}`)) continue;
        const bLo = boundsLo.get(idB);
        const bHi = boundsHi.get(idB);
        const mB = motion.get(idB);
        if (!bLo || !bHi || !mB) continue;
        const maxPairDisp = mA.disp + mB.disp;
        if (maxPairDisp <= touchToleranceMm) continue;
        if (!sweptAabbsOverlap(aLo, aHi, mA.sagitta, bLo, bHi, mB.sagitta, touchToleranceMm)) continue;
        const gapLo = aabbSeparation(aLo, bLo);
        const gapHi = aabbSeparation(aHi, bHi);
        if (maxPairDisp + touchToleranceMm > gapLo + gapHi) {
          return true;
        }
      }
    }
    return false;
  };

  const findContactInInterval = (
    loVal: number,
    loSolved: AssemblySolveResult,
    hiVal: number,
    hiSolved: AssemblySolveResult,
    depth: number,
  ): { readonly lo: number; readonly hi: number; readonly contactPair: readonly [string, string] | null; readonly minClearanceMm: number } | null => {
    if (depth >= MAX_SUBDIV_DEPTH || Math.abs(hiVal - loVal) <= 1e-6) return null;
    if (!mayTunnelInInterval(loSolved, hiSolved)) return null;
    const midVal = 0.5 * (loVal + hiVal);
    const midEval = evalContactSolved(midVal);
    if (midEval.sample.hasContact) {
      // Search left half first in case an even earlier separate contact exists before midVal
      const earlier = findContactInInterval(loVal, loSolved, midVal, midEval.solved, depth + 1);
      if (earlier) return earlier;
      return {
        lo: loVal,
        hi: midVal,
        contactPair: midEval.sample.contactPair,
        minClearanceMm: midEval.sample.minClearanceMm,
      };
    }
    const leftHit = findContactInInterval(loVal, loSolved, midVal, midEval.solved, depth + 1);
    if (leftHit) return leftHit;
    return findContactInInterval(midVal, midEval.solved, hiVal, hiSolved, depth + 1);
  };

  const samples: JointContactSweepSample[] = [];
  let minClearanceMm = Infinity;
  let firstContactBracket: { readonly lo: number; readonly hi: number; readonly contactPair: readonly [string, string] | null } | null = null;
  let prevSolved: AssemblySolveResult | null = null;
  let prevSample: JointContactSweepSample | null = null;
  for (let k = 0; k <= steps; k++) {
    const value = options.minValue + ((options.maxValue - options.minValue) * k) / steps;
    const cached = k === 0 ? solvedStart : k === steps ? solvedEnd : undefined;
    const { sample, solved } = evalContactSolved(value, cached);
    samples.push(sample);
    if (sample.minClearanceMm < minClearanceMm) minClearanceMm = sample.minClearanceMm;
    if (firstContactBracket === null) {
      if (sample.hasContact) {
        firstContactBracket = k === 0
          ? { lo: sample.value, hi: sample.value, contactPair: sample.contactPair }
          : { lo: prevSample!.value, hi: sample.value, contactPair: sample.contactPair };
      } else if (prevSolved && prevSample) {
        const subHit = findContactInInterval(prevSample.value, prevSolved, sample.value, solved, 0);
        if (subHit) {
          if (subHit.minClearanceMm < minClearanceMm) minClearanceMm = subHit.minClearanceMm;
          firstContactBracket = { lo: subHit.lo, hi: subHit.hi, contactPair: subHit.contactPair };
        }
      }
    }
    prevSolved = solved;
    prevSample = sample;
  }

  let firstContactValue: number | null = null;
  let contactPair: readonly [string, string] | null = null;
  if (firstContactBracket !== null) {
    if (firstContactBracket.lo === firstContactBracket.hi) {
      firstContactValue = firstContactBracket.lo;
      contactPair = firstContactBracket.contactPair;
    } else {
      let lo = firstContactBracket.lo;
      let hi = firstContactBracket.hi;
      contactPair = firstContactBracket.contactPair;
      for (let r = 0; r < refineSteps; r++) {
        const mid = 0.5 * (lo + hi);
        const { sample: s } = evalContactSolved(mid);
        if (s.hasContact) {
          hi = mid;
          contactPair = s.contactPair ?? contactPair;
        } else {
          lo = mid;
        }
      }
      firstContactValue = hi;
    }
  }

  return {
    mateId: options.mateId,
    sweepRange: [options.minValue, options.maxValue],
    firstContactValue,
    freeRange: [options.minValue, firstContactValue ?? options.maxValue],
    contactPair,
    minClearanceMm: Number.isFinite(minClearanceMm) ? minClearanceMm : 0,
    filteredStaticPairs,
    samples,
  };
}
