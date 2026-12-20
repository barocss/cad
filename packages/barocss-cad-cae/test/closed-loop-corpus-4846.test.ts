import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CLOSED_LOOP_CORPUS_SPECS,
  evaluateClosedLoopCorpus,
} from '../src/analysis/closed-loop-corpus.ts';

describe('evaluateClosedLoopCorpus (#4846)', () => {
  it('passes when all 6 corpus cases meet closure, trajectory, and iteration limits', () => {
    const report = evaluateClosedLoopCorpus([
      { caseId: 'four-bar', closureResidualMm: 1e-6, trajectoryErrorMm: 1e-4, iterations: 12, converged: true },
      { caseId: 'crank-slider', closureResidualMm: 2e-6, trajectoryErrorMm: 2e-4, iterations: 10, converged: true },
      { caseId: 'six-bar', closureResidualMm: 1e-4, trajectoryErrorMm: 1e-3, iterations: 32, converged: true },
      { caseId: 'spatial-rssr', closureResidualMm: 5e-4, trajectoryErrorMm: 4e-3, iterations: 48, converged: true },
      { caseId: 'parallel-gripper', closureResidualMm: 8e-5, trajectoryErrorMm: 5e-4, iterations: 22, converged: true },
      { caseId: 'near-singular-scissor', closureResidualMm: 3e-3, trajectoryErrorMm: 2e-2, iterations: 90, converged: true },
    ]);

    assert.equal(CLOSED_LOOP_CORPUS_SPECS.length, 6);
    assert.equal(report.passed, true);
    assert.equal(report.passedCount, 6);
    assert.equal(report.failedCount, 0);
    assert.equal(report.knownLimitations.length, 0);
  });

  it('flags regressions and records near-singular failures explicitly in knownLimitations', () => {
    const report = evaluateClosedLoopCorpus([
      { caseId: 'four-bar', closureResidualMm: 5e-3, trajectoryErrorMm: 1e-4, iterations: 12, converged: true },
      {
        caseId: 'near-singular-scissor',
        closureResidualMm: 0.08,
        trajectoryErrorMm: 0.12,
        iterations: 200,
        converged: false,
        poseNote: 'flat angle 0.5 deg',
      },
    ]);

    assert.equal(report.passed, false);
    assert.equal(report.failedCount, 2);
    assert.deepEqual(report.results[0].failureReasons, ['closure_residual_exceeded']);
    assert.equal(report.knownLimitations.length, 1);
    assert.equal(report.knownLimitations[0].caseId, 'near-singular-scissor');
    assert.deepEqual(report.knownLimitations[0].failureReasons, [
      'not_converged',
      'closure_residual_exceeded',
      'trajectory_error_exceeded',
      'iterations_exceeded',
    ]);
  });
});
