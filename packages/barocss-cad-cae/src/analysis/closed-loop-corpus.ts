// Closed-loop mechanism accuracy corpus thresholds and regression gate (#4846).
// Pure TypeScript with zero runtime imports.

export type ClosedLoopCaseId =
  | 'four-bar'
  | 'crank-slider'
  | 'six-bar'
  | 'spatial-rssr'
  | 'parallel-gripper'
  | 'near-singular-scissor';

export interface ClosedLoopCaseSpec {
  readonly caseId: ClosedLoopCaseId;
  readonly maxClosureResidualMm: number;
  readonly maxTrajectoryErrorMm: number;
  readonly maxIterations: number;
  readonly nearSingular: boolean;
  readonly referenceSource: string;
}

export interface ClosedLoopCaseObservation {
  readonly caseId: ClosedLoopCaseId;
  readonly closureResidualMm: number;
  readonly trajectoryErrorMm: number;
  readonly iterations: number;
  readonly converged: boolean;
  readonly poseNote?: string;
}

export type ClosedLoopFailureReason =
  | 'not_converged'
  | 'closure_residual_exceeded'
  | 'trajectory_error_exceeded'
  | 'iterations_exceeded';

export interface ClosedLoopCaseResult {
  readonly caseId: ClosedLoopCaseId;
  readonly passed: boolean;
  readonly nearSingular: boolean;
  readonly failureReasons: readonly ClosedLoopFailureReason[];
  readonly observation: ClosedLoopCaseObservation;
  readonly spec: ClosedLoopCaseSpec;
}

export interface ClosedLoopCorpusReport {
  readonly passed: boolean;
  readonly total: number;
  readonly passedCount: number;
  readonly failedCount: number;
  readonly knownLimitations: readonly ClosedLoopCaseResult[];
  readonly results: readonly ClosedLoopCaseResult[];
}

export const CLOSED_LOOP_CORPUS_SPECS: readonly ClosedLoopCaseSpec[] = Object.freeze([
  {
    caseId: 'four-bar',
    maxClosureResidualMm: 1e-4,
    maxTrajectoryErrorMm: 1e-3,
    maxIterations: 40,
    nearSingular: false,
    referenceSource: 'analytic planar four-bar closure',
  },
  {
    caseId: 'crank-slider',
    maxClosureResidualMm: 1e-4,
    maxTrajectoryErrorMm: 1e-3,
    maxIterations: 40,
    nearSingular: false,
    referenceSource: 'analytic slider-crank position equation',
  },
  {
    caseId: 'six-bar',
    maxClosureResidualMm: 5e-4,
    maxTrajectoryErrorMm: 5e-3,
    maxIterations: 80,
    nearSingular: false,
    referenceSource: 'coupled two-loop reference sweep',
  },
  {
    caseId: 'spatial-rssr',
    maxClosureResidualMm: 1e-3,
    maxTrajectoryErrorMm: 1e-2,
    maxIterations: 100,
    nearSingular: false,
    referenceSource: '3D spherical-distance closure reference',
  },
  {
    caseId: 'parallel-gripper',
    maxClosureResidualMm: 5e-4,
    maxTrajectoryErrorMm: 2e-3,
    maxIterations: 60,
    nearSingular: false,
    referenceSource: 'symmetric four-bar jaw reference',
  },
  {
    caseId: 'near-singular-scissor',
    maxClosureResidualMm: 1e-2,
    maxTrajectoryErrorMm: 5e-2,
    maxIterations: 150,
    nearSingular: true,
    referenceSource: 'flattened scissor dead-point stress test',
  },
]);

function findSpec(
  specs: readonly ClosedLoopCaseSpec[],
  caseId: ClosedLoopCaseId,
): ClosedLoopCaseSpec | null {
  for (const spec of specs) {
    if (spec.caseId === caseId) return spec;
  }
  return null;
}

/**
 * Evaluates closed-loop solver observations against explicit accuracy thresholds,
 * surfacing failures and near-singular limitations without masking regressions.
 */
export function evaluateClosedLoopCorpus(
  observations: readonly ClosedLoopCaseObservation[],
  specs: readonly ClosedLoopCaseSpec[] = CLOSED_LOOP_CORPUS_SPECS,
): ClosedLoopCorpusReport {
  if (!Array.isArray(observations)) {
    throw new RangeError('observations must be an array');
  }

  const results: ClosedLoopCaseResult[] = [];
  const knownLimitations: ClosedLoopCaseResult[] = [];
  let passedCount = 0;

  for (let i = 0; i < observations.length; i += 1) {
    const obs = observations[i];
    if (!obs || typeof obs !== 'object') {
      throw new RangeError(`observations[${i}] must be an object`);
    }
    const spec = findSpec(specs, obs.caseId);
    if (!spec) {
      throw new RangeError(`unknown closed-loop corpus case: ${String(obs.caseId)}`);
    }
    if (
      typeof obs.closureResidualMm !== 'number' ||
      !Number.isFinite(obs.closureResidualMm) ||
      obs.closureResidualMm < 0
    ) {
      throw new RangeError(`observations[${i}].closureResidualMm must be finite and non-negative`);
    }
    if (
      typeof obs.trajectoryErrorMm !== 'number' ||
      !Number.isFinite(obs.trajectoryErrorMm) ||
      obs.trajectoryErrorMm < 0
    ) {
      throw new RangeError(`observations[${i}].trajectoryErrorMm must be finite and non-negative`);
    }
    if (typeof obs.iterations !== 'number' || !Number.isInteger(obs.iterations) || obs.iterations < 0) {
      throw new RangeError(`observations[${i}].iterations must be a non-negative integer`);
    }

    const failureReasons: ClosedLoopFailureReason[] = [];
    if (!obs.converged) failureReasons.push('not_converged');
    if (obs.closureResidualMm > spec.maxClosureResidualMm) {
      failureReasons.push('closure_residual_exceeded');
    }
    if (obs.trajectoryErrorMm > spec.maxTrajectoryErrorMm) {
      failureReasons.push('trajectory_error_exceeded');
    }
    if (obs.iterations > spec.maxIterations) {
      failureReasons.push('iterations_exceeded');
    }

    const passed = failureReasons.length === 0;
    const result: ClosedLoopCaseResult = {
      caseId: obs.caseId,
      passed,
      nearSingular: spec.nearSingular,
      failureReasons,
      observation: obs,
      spec,
    };
    results.push(result);
    if (passed) {
      passedCount += 1;
    } else if (spec.nearSingular) {
      knownLimitations.push(result);
    }
  }

  const total = results.length;
  const failedCount = total - passedCount;
  return {
    passed: failedCount === 0,
    total,
    passedCount,
    failedCount,
    knownLimitations,
    results,
  };
}
