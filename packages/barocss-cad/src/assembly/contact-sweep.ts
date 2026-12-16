// Kinematic Joint Contact-Limit Sweep with Relative-Motion Pair Filter (#30987).
// Sweeps a driven revolute (deg) or slider (mm) joint across [minValue, maxValue], filtering out
// static / rigidly co-moving occurrence pairs whose relative SE(3) transform does not change across
// the sweep so stationary touches never false-trigger a kinematic travel stop.
import { quatToMat3 } from './builder.js';
import { solveAssembly } from './solver.js';
import { checkAssemblyInterference } from './analysis.js';
import type { AssemblyLike, AssemblySolveOptions, AssemblySolveResult } from './types.js';
import type { RigidPose3D } from '../document/assembly-mate-solver.js';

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


/**
 * Sweep a kinematic revolute or slider joint across `[minValue, maxValue]` to find its first
 * physical contact limit, automatically filtering out stationary or rigidly co-moving part pairs
 * whose relative `SE(3)` transform does not vary along the sweep (#30987).
 */
export function sweepJointContactLimits(
  assembly: AssemblyLike,
  options: JointContactSweepOptions,
): JointContactSweepResult {
  const steps = Math.max(1, Math.min(360, Math.floor(options.steps ?? 18)));
  const refineSteps = Math.max(0, Math.min(20, Math.floor(options.refineSteps ?? 6)));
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

  const evalContact = (value: number, cached?: AssemblySolveResult): JointContactSweepSample => {
    const solved = cached ?? solveAt(value);
    const report = checkAssemblyInterference(solved, {
      ignorePairs: allIgnored,
      touchToleranceMm,
      computeExactVolume: true,
      segmentsPerQuarter: 6,
    });
    const hit = report.pairs.find(p => p.classification === 'collision' || p.interfering);
    return {
      value,
      hasContact: hit !== undefined,
      minClearanceMm: report.minClearanceMm,
      contactPair: hit ? [hit.idA, hit.idB] : null,
    };
  };

  const samples: JointContactSweepSample[] = [];
  let minClearanceMm = Infinity;
  let firstHitIdx = -1;
  for (let k = 0; k <= steps; k++) {
    const value = options.minValue + ((options.maxValue - options.minValue) * k) / steps;
    const cached = k === 0 ? solvedStart : k === steps ? solvedEnd : undefined;
    const sample = evalContact(value, cached);
    samples.push(sample);
    if (sample.minClearanceMm < minClearanceMm) minClearanceMm = sample.minClearanceMm;
    if (sample.hasContact && firstHitIdx < 0) firstHitIdx = k;
  }

  let firstContactValue: number | null = null;
  let contactPair: readonly [string, string] | null = null;
  if (firstHitIdx === 0) {
    firstContactValue = samples[0].value;
    contactPair = samples[0].contactPair;
  } else if (firstHitIdx > 0) {
    let lo = samples[firstHitIdx - 1].value;
    let hi = samples[firstHitIdx].value;
    contactPair = samples[firstHitIdx].contactPair;
    for (let r = 0; r < refineSteps; r++) {
      const mid = 0.5 * (lo + hi);
      const s = evalContact(mid);
      if (s.hasContact) {
        hi = mid;
        contactPair = s.contactPair ?? contactPair;
      } else {
        lo = mid;
      }
    }
    firstContactValue = hi;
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
