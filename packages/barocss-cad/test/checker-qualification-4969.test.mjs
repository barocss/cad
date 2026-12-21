import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHECKER_QUALIFICATION_STATUSES,
  EVIDENCE_STATUSES,
  buildEvidenceReport,
  evaluateQualifiedReadiness,
  isEvidenceError,
  qualifyCheckerWithContrastPair,
} from '../dist/index.js';

const CONTRAST_PAIR = {
  pairId: 'pair:interference-overlap-v1',
  checkerId: 'check:assembly-interference',
  knownGood: { gapMm: 2.0 },
  knownBad: { gapMm: -1.5 },
  description: 'Separated plates (2.0 mm clearance) must PASS; overlapping plates (-1.5 mm) must FAIL.',
};

test('#4969 checker passing known-good with observation and rejecting known-bad qualifies and counts toward readiness', () => {
  const qual = qualifyCheckerWithContrastPair({
    pair: CONTRAST_PAIR,
    checkerVersion: '1.2.0',
    qualifiedAt: '2026-12-21T08:00:00.000Z',
    runCheck: sample =>
      sample.gapMm >= 0
        ? {
            id: CONTRAST_PAIR.checkerId,
            name: 'Assembly Interference',
            status: 'PASS',
            observation: { metric: 'min_gap_mm', observed: sample.gapMm, expected: 0, unit: 'mm' },
          }
        : {
            id: CONTRAST_PAIR.checkerId,
            name: 'Assembly Interference',
            status: 'FAIL',
            gap: 'failed',
            reason: `Interference detected (${sample.gapMm} mm)`,
            observation: { metric: 'min_gap_mm', observed: sample.gapMm, expected: 0, unit: 'mm' },
          },
  });

  assert.equal(qual.status, 'qualified');
  assert.equal(qual.pairId, CONTRAST_PAIR.pairId);
  assert.equal(qual.checkerId, CONTRAST_PAIR.checkerId);
  assert.equal(qual.checkerVersion, '1.2.0');
  assert.equal(qual.qualifiedAt, '2026-12-21T08:00:00.000Z');
  assert.deepEqual(qual.expected, { knownGood: 'PASS', knownBad: 'FAIL' });
  assert.deepEqual(qual.actual, { knownGood: 'PASS', knownBad: 'FAIL' });
  assert.equal(qual.failureReason, undefined);

  const report = buildEvidenceReport({
    checkerVersion: '1.2.0',
    surface: 'validator',
    inputs: { docRevision: 'rev-101' },
    requiredQualificationCheckIds: [CONTRAST_PAIR.checkerId],
    qualifications: [qual],
    checks: [
      {
        id: CONTRAST_PAIR.checkerId,
        name: 'Assembly Interference',
        status: 'PASS',
        observation: { metric: 'min_gap_mm', observed: 1.25, unit: 'mm' },
      },
      {
        id: 'check:dfm-wall',
        name: 'DFM Wall Thickness',
        status: 'PASS',
        observation: { metric: 'min_wall_mm', observed: 2.0, unit: 'mm' },
      },
    ],
  });

  assert.equal(report.gate.passed, true);
  assert.ok(report.qualification);
  assert.equal(report.qualification.qualifiedPassCount, 2);
  assert.deepEqual(report.qualification.unqualifiedPassIds, []);
  assert.deepEqual(report.qualification.failedQualificationIds, []);
  assert.equal(report.qualification.effectiveReadinessPassed, true);
  assert.equal(report.checks[0].qualificationStatus, 'qualified');
});

test('#4969 false-clear checker passing known-bad records qualification_failed and excludes PASS from readiness aggregation', () => {
  const qual = qualifyCheckerWithContrastPair({
    pair: CONTRAST_PAIR,
    checkerVersion: '1.2.0',
    runCheck: () => ({
      id: CONTRAST_PAIR.checkerId,
      name: 'Assembly Interference',
      status: 'PASS',
      observation: { metric: 'clash_count', observed: 0 },
    }),
  });

  assert.equal(qual.status, 'qualification_failed');
  assert.deepEqual(qual.actual, { knownGood: 'PASS', knownBad: 'PASS' });
  assert.match(qual.failureReason ?? '', /false-clear/);

  const report = buildEvidenceReport({
    checkerVersion: '1.2.0',
    surface: 'validator',
    inputs: { docRevision: 'rev-102' },
    requiredQualificationCheckIds: [CONTRAST_PAIR.checkerId],
    qualifications: [qual],
    checks: [
      {
        id: CONTRAST_PAIR.checkerId,
        name: 'Assembly Interference',
        status: 'PASS',
        observation: { metric: 'clash_count', observed: 0 },
      },
      {
        id: 'check:mass',
        name: 'Mass Budget',
        status: 'PASS',
        observation: { metric: 'mass_g', observed: 42 },
      },
    ],
  });

  // Only check:mass counts; the false-clear checker's PASS is excluded from qualifiedPassCount!
  assert.equal(report.qualification?.qualifiedPassCount, 1);
  assert.deepEqual(report.qualification?.failedQualificationIds, [CONTRAST_PAIR.checkerId]);
  assert.equal(report.qualification?.effectiveReadinessPassed, false);
  assert.equal(report.checks[0].qualificationStatus, 'qualification_failed');
});

test('#4969 unbound / always-empty checker (#4965 regression class) is caught during contrast-pair qualification', () => {
  // Case A: unbound evaluator returning NOT_RUN on both inputs
  const notRunQual = qualifyCheckerWithContrastPair({
    pair: CONTRAST_PAIR,
    checkerVersion: '1.2.0',
    runCheck: () => ({
      id: CONTRAST_PAIR.checkerId,
      name: 'Assembly Interference',
      status: 'NOT_RUN',
      gap: 'cannot_measure',
      reason: 'ASSEMBLY_GEOMETRY_EVALUATOR_UNBOUND',
    }),
  });
  assert.equal(notRunQual.status, 'qualification_failed');
  assert.deepEqual(notRunQual.actual, { knownGood: 'NOT_RUN', knownBad: 'NOT_RUN' });
  assert.match(notRunQual.failureReason ?? '', /unbound or unexecuted/);

  // Case B: unobserved empty PASS (`{ status: 'PASS' }` without measured observation)
  const unobservedQual = qualifyCheckerWithContrastPair({
    pair: CONTRAST_PAIR,
    checkerVersion: '1.2.0',
    runCheck: () => ({
      id: CONTRAST_PAIR.checkerId,
      name: 'Assembly Interference',
      status: 'PASS',
    }),
  });
  assert.equal(unobservedQual.status, 'qualification_failed');
  assert.deepEqual(unobservedQual.actual, { knownGood: 'ERROR', knownBad: 'ERROR' });
  assert.match(unobservedQual.failureReason ?? '', /UNOBSERVED_PASS/);
});

test('#4969 checkerVersion bump invalidates prior qualification record to unqualified and blocks readiness', () => {
  const qualV1 = qualifyCheckerWithContrastPair({
    pair: CONTRAST_PAIR,
    checkerVersion: '1.0.0',
    runCheck: sample =>
      sample.gapMm >= 0
        ? {
            id: CONTRAST_PAIR.checkerId,
            name: 'Assembly Interference',
            status: 'PASS',
            observation: { metric: 'min_gap_mm', observed: sample.gapMm },
          }
        : {
            id: CONTRAST_PAIR.checkerId,
            name: 'Assembly Interference',
            status: 'FAIL',
            gap: 'failed',
            reason: 'overlap',
          },
  });
  assert.equal(qualV1.status, 'qualified');

  // Report runs at checkerVersion 1.1.0 with only the 1.0.0 qualification record
  const reportV11 = buildEvidenceReport({
    checkerVersion: '1.1.0',
    surface: 'validator',
    inputs: { docRevision: 'rev-103' },
    requiredQualificationCheckIds: [CONTRAST_PAIR.checkerId],
    qualifications: [qualV1],
    checks: [
      {
        id: CONTRAST_PAIR.checkerId,
        name: 'Assembly Interference',
        status: 'PASS',
        observation: { metric: 'min_gap_mm', observed: 3.0 },
      },
    ],
  });

  assert.equal(reportV11.checks[0].status, 'PASS');
  assert.equal(reportV11.checks[0].qualificationStatus, 'unqualified');
  assert.equal(reportV11.qualification?.qualifiedPassCount, 0);
  assert.deepEqual(reportV11.qualification?.unqualifiedPassIds, [CONTRAST_PAIR.checkerId]);
  assert.equal(reportV11.qualification?.effectiveReadinessPassed, false);

  // Also verify evaluateQualifiedReadiness when currentCheckerVersion advances after report creation
  const reportV10 = buildEvidenceReport({
    checkerVersion: '1.0.0',
    surface: 'validator',
    inputs: { docRevision: 'rev-103' },
    checks: [
      {
        id: CONTRAST_PAIR.checkerId,
        name: 'Assembly Interference',
        status: 'PASS',
        observation: { metric: 'min_gap_mm', observed: 3.0 },
      },
    ],
  });
  const upgradedEval = evaluateQualifiedReadiness(reportV10, {
    requiredCheckIds: [CONTRAST_PAIR.checkerId],
    qualifications: [qualV1],
    currentCheckerVersion: '1.0.1',
  });
  assert.equal(upgradedEval.checkStatuses[CONTRAST_PAIR.checkerId], 'unqualified');
  assert.equal(upgradedEval.qualifiedPassCount, 0);
  assert.equal(upgradedEval.effectiveReadinessPassed, false);

  // Qualification status vocabulary is strictly disjoint from execution statuses (PASS/FAIL/SKIP/ERROR/NOT_RUN)
  for (const qs of CHECKER_QUALIFICATION_STATUSES) {
    assert.equal(EVIDENCE_STATUSES.includes(qs), false, `${qs} must be distinct from execution statuses`);
  }

  assert.throws(
    () =>
      qualifyCheckerWithContrastPair({
        pair: { ...CONTRAST_PAIR, pairId: '   ' },
        checkerVersion: '1.0.0',
        runCheck: () => ({ id: 'x', name: 'x', status: 'FAIL' }),
      }),
    err => isEvidenceError(err),
  );
});
