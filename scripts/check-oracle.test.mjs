import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  evaluateOracleCase,
  ORACLE_CASES,
  ORACLE_MIN_CASES,
  runOracleSuite,
} from './oracle-suite.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('analytic oracle suite passes all >= 40 closed-form reference parts across 13 categories', () => {
  assert.ok(ORACLE_CASES.length >= ORACLE_MIN_CASES, `expected >= ${ORACLE_MIN_CASES} oracle cases, got ${ORACLE_CASES.length}`);

  const report = runOracleSuite();
  assert.equal(
    report.ok,
    true,
    `Oracle suite failed:\n${report.untrackedFailures.map(f => `  - ${f.id}: ${f.failures.join('; ')}`).join('\n')}`,
  );
  assert.equal(report.untrackedFailureCount, 0);
  assert.equal(report.passed, report.total);
  assert.ok(report.byCategory.length >= 12, `expected >= 12 categories, got ${report.byCategory.length}`);

  // Verify published docs/oracle.md stays in sync with live catalog.
  const docPath = join(REPO_ROOT, 'docs/oracle.md');
  assert.equal(existsSync(docPath), true, 'docs/oracle.md must be committed');
  const docText = readFileSync(docPath, 'utf8');
  assert.ok(docText.includes(`${report.passed} / ${report.total}`), 'docs/oracle.md must report current match rate');
  for (const c of ORACLE_CASES) {
    assert.ok(docText.includes(`\`${c.id}\``), `docs/oracle.md missing part ${c.id}`);
  }
});

test('oracle gate fails deterministically on intentionally broken volume, centroid, or bbox expectations', () => {
  const base = ORACLE_CASES[0];
  assert.ok(base, 'expected at least one oracle case');

  const brokenVol = {
    ...base,
    id: `${base.id}-broken-vol`,
    expected: { ...base.expected, volume: base.expected.volume * 1.05 },
  };
  const rVol = evaluateOracleCase(brokenVol);
  assert.equal(rVol.passed, false);
  assert.equal(rVol.status, 'fail');
  assert.ok(rVol.failures.some(m => m.includes('volume rel err')));

  const brokenCom = {
    ...base,
    id: `${base.id}-broken-com`,
    expected: { ...base.expected, centroid: [base.expected.centroid[0] + 1, base.expected.centroid[1], base.expected.centroid[2]] },
  };
  const rCom = evaluateOracleCase(brokenCom);
  assert.equal(rCom.passed, false);
  assert.ok(rCom.failures.some(m => m.includes('centroid abs err')));

  const brokenSuite = runOracleSuite([base, brokenVol], { minCases: 2, minMatchRate: 1.0 });
  assert.equal(brokenSuite.ok, false);
  assert.equal(brokenSuite.untrackedFailureCount, 1);
  assert.equal(brokenSuite.matchRate, 0.5);
});

test('tracked discrepancies are explicitly surfaced and never silently excluded from total or matchRate', () => {
  const base = ORACLE_CASES[0];
  const tracked = {
    ...base,
    id: `${base.id}-tracked`,
    trackedIssue: 'barocss/cad#9999',
    expected: { ...base.expected, surfaceArea: base.expected.surfaceArea * 1.25 },
  };
  const report = runOracleSuite([base, tracked], { minCases: 2, minMatchRate: 0.5 });
  assert.equal(report.total, 2);
  assert.equal(report.passed, 1);
  assert.equal(report.trackedDiscrepancyCount, 1);
  assert.equal(report.untrackedFailureCount, 0);
  assert.equal(report.matchRate, 0.5);
  assert.equal(report.trackedDiscrepancies[0].trackedIssue, 'barocss/cad#9999');

  // Even when tracked, dropping below minMatchRate must fail the gate.
  const strictGate = runOracleSuite([base, tracked], { minCases: 2, minMatchRate: 0.9 });
  assert.equal(strictGate.ok, false);
});
