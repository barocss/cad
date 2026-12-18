import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { validateDesignRules } from '../src/analysis/design-rules-validator.ts';

describe('validateDesignRules (#4841)', () => {
  it('returns PASS overall when all 6 deterministic rules have clean evidence', () => {
    const report = validateDesignRules({
      assemblySequence: { hasOrder: true },
      interlock: { interlockedPairs: [] },
      constraints: [
        { partId: 'housing', remainingDof: 0, axialRetained: true, redundantConstraints: 0 },
        { partId: 'shaft', remainingDof: 0, axialRetained: true, redundantConstraints: 0 },
      ],
      tolerances: [{ pair: ['shaft', 'bore'], nominalClearanceMm: 0.15, worstCaseStackMm: 0.08 }],
      fasteners: [{ fastenerId: 'bolt-1', accessible: true }],
    });

    assert.equal(report.overallStatus, 'PASS');
    assert.equal(report.passCount, 6);
    assert.equal(report.failCount, 0);
    assert.equal(report.unknownCount, 0);
  });

  it('reports FAIL with remediation and details for failing rules and UNKNOWN for missing evidence', () => {
    const report = validateDesignRules({
      assemblySequence: { hasOrder: false, blockedPartIds: ['pin-1'] },
      interlock: { interlockedPairs: [['a', 'b']] },
      constraints: [
        { partId: 'cover', remainingDof: 2, axialRetained: false, redundantConstraints: 1 },
      ],
      tolerances: [{ pair: ['gear', 'wall'], nominalClearanceMm: 0.05, worstCaseStackMm: 0.12 }],
    });

    assert.equal(report.overallStatus, 'FAIL');
    assert.equal(report.failCount, 5);
    assert.equal(report.unknownCount, 1);

    const byId = new Map(report.checks.map((c) => [c.ruleId, c]));
    assert.equal(byId.get('assembly_sequence')?.status, 'FAIL');
    assert.equal(byId.get('interlock')?.status, 'FAIL');
    assert.equal(byId.get('constraint_completeness')?.status, 'FAIL');
    assert.equal(byId.get('over_constraint')?.status, 'FAIL');
    assert.equal(byId.get('tolerance_interference')?.status, 'FAIL');
    assert.equal(byId.get('fastener_accessibility')?.status, 'UNKNOWN');
    assert.ok(byId.get('tolerance_interference')?.details[0]?.includes('min=-0.0700mm'));
  });
});
