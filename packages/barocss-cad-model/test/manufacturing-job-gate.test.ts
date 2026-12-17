import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_SIMULATION_MACHINE,
  dispatchManufacturingJob,
  evaluateTwoStageCheck,
  issueJobApproval,
  prepareManufacturingJob,
  validateGcodeAllowlist,
} from '../src/analysis/manufacturingJobGate';

const ARTIFACT_HASH = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const REPORT_HASH = '09f8e7d6c5b4a39281706f5e4d3c2b1a';

describe('manufacturing job gate and hash-bound approval (#3711)', () => {
  it('collects all prepare refusal reasons when inputs are incomplete', () => {
    const res = prepareManufacturingJob({
      jobId: 'job-001',
      artifactHash: 'bad-hash',
      reportHash: REPORT_HASH,
      material: 'PLA',
      machineProfile: DEFAULT_SIMULATION_MACHINE,
      openQuestions: ['Wall thickness confirmed?'],
      assemblyMethod: null,
      failedChecks: [
        {
          code: 'MIN_WALL',
          severity: 'refuse',
          metric: 'wall=0.4mm < 0.8mm',
          cause: 'Wall below minimum printable thickness.',
          fix: 'Increase wall thickness to >= 0.8mm.',
        },
      ],
    });

    assert.equal(res.ok, false);
    const codes = res.refusals.map(r => r.code);
    assert.ok(codes.includes('INVALID_ARTIFACT_HASH'));
    assert.ok(codes.includes('UNSPECIFIED_ASSEMBLY_METHOD'));
    assert.ok(codes.includes('OPEN_QUESTIONS_PRESENT'));
    assert.ok(codes.includes('MIN_WALL'));
  });

  it('separates warnings from refusals and blocks disallowed G-code commands', () => {
    const gcodeRefusals = validateGcodeAllowlist([
      'G28 ; home',
      'G1 X10 Y10 F1200',
      'M999 ; unknown command',
    ]);
    assert.equal(gcodeRefusals.length, 1);
    assert.equal(gcodeRefusals[0].code, 'DISALLOWED_GCODE_COMMAND');
    assert.ok(gcodeRefusals[0].metric.includes('M999'));

    const twoStage = evaluateTwoStageCheck(
      [
        {
          code: 'THIN_RIB',
          severity: 'warn',
          metric: 'rib=1.1mm',
          cause: 'Near warning threshold.',
          fix: 'Consider thickening rib to 1.5mm.',
        },
      ],
      gcodeRefusals,
    );
    assert.equal(twoStage.ok, false);
    assert.equal(twoStage.warnings.length, 1);
    assert.equal(twoStage.refusals.length, 1);
  });

  it('blocks dispatch if artifact changes or approval is reused, and forbids resend on lost response', () => {
    const prepared = prepareManufacturingJob({
      jobId: 'job-002',
      artifactHash: ARTIFACT_HASH,
      reportHash: REPORT_HASH,
      material: 'PETG',
      machineProfile: DEFAULT_SIMULATION_MACHINE,
      assemblyMethod: 'M4-bolted',
    });
    assert.equal(prepared.ok, true);
    if (!prepared.job) throw new Error('Expected prepared job');

    const approvalModified = issueJobApproval(prepared.job, 'appr-mod');
    const changed = dispatchManufacturingJob(
      prepared.job,
      approvalModified,
      'ffffffffffffffffffffffffffffffff',
      DEFAULT_SIMULATION_MACHINE.id,
    );
    assert.equal(changed.ok, false);
    assert.equal(changed.refusal?.code, 'ARTIFACT_HASH_CHANGED');
    assert.equal(approvalModified.revoked, true);

    const approvalSingleUse = issueJobApproval(prepared.job, 'appr-once');
    const first = dispatchManufacturingJob(
      prepared.job,
      approvalSingleUse,
      ARTIFACT_HASH,
      DEFAULT_SIMULATION_MACHINE.id,
    );
    assert.equal(first.ok, true);
    assert.equal(first.status, 'dispatched');

    const second = dispatchManufacturingJob(
      prepared.job,
      approvalSingleUse,
      ARTIFACT_HASH,
      DEFAULT_SIMULATION_MACHINE.id,
    );
    assert.equal(second.ok, false);
    assert.equal(second.refusal?.code, 'APPROVAL_ALREADY_CONSUMED');

    const approvalLost = issueJobApproval(prepared.job, 'appr-lost');
    const lost = dispatchManufacturingJob(
      prepared.job,
      approvalLost,
      ARTIFACT_HASH,
      DEFAULT_SIMULATION_MACHINE.id,
      'lost_response',
    );
    assert.equal(lost.ok, false);
    assert.equal(lost.status, 'StartUnconfirmed');
    assert.equal(lost.resendAllowed, false);
  });
});
