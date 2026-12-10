import assert from 'node:assert/strict';
import test from 'node:test';
import { starterDoc } from '@barocss/cad-model/doc';
import {
  SEAM_GRADE_ORDER,
  evaluateStudioClassASeamAudit,
} from '../src/ui/classASeamAuditModel';

test('Class-A Seam Continuity Audit inspects live starterDoc B-rep seams (G0–G3) with zero broken seams', () => {
  assert.deepEqual(SEAM_GRADE_ORDER, ['G3', 'G2', 'G1', 'G0', 'broken']);

  const doc = starterDoc();
  const report = evaluateStudioClassASeamAudit(doc);
  assert.ok(report !== null, 'starter Bracket-01 should yield a live Class-A seam audit');
  assert.ok(report.audit.totalSeams >= 12, `expected >= 12 solid seams, got ${report.audit.totalSeams}`);
  assert.equal(report.audit.countsByGrade.broken, 0, 'watertight starter bracket must have 0 broken seams');
  assert.ok(report.audit.worstG0GapMM < 1e-4);
  assert.equal(report.grades.length, 5);
  assert.ok(report.topSeams.length >= 1);
  assert.ok(
    report.topSeams.every((s) => !/#\d+/.test(s.label)),
    'seam labels must never expose raw #<digits> references',
  );
});
