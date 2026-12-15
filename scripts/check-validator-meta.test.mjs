import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  VALIDATOR_META_CASES,
  VALIDATOR_META_MIN_CASES,
  evaluateValidatorMetaCase,
  runValidatorMetaSelfTest,
  runValidatorMetaSuite,
} from './validator-meta-corpus.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('#3730 known-bad corpus rejects every defective case for its exact expected failure code and reason', async () => {
  assert.ok(
    VALIDATOR_META_CASES.length >= VALIDATOR_META_MIN_CASES,
    `expected >= ${VALIDATOR_META_MIN_CASES} known-bad cases, got ${VALIDATOR_META_CASES.length}`,
  );

  const report = await runValidatorMetaSuite();
  assert.equal(
    report.ok,
    true,
    `Validator meta-verification failed:\n${report.failures.map(f => `  - [${f.status}] ${f.id}: ${f.detail}`).join('\n')}`,
  );
  assert.equal(report.passed, report.total);
  assert.equal(report.falsePassCount, 0);
  assert.equal(report.wrongReasonCount, 0);
  assert.equal(report.crashCount, 0);

  // Ensure coverage spans all 8 validator families
  const coveredValidators = new Set(report.byValidator.map(v => v.validator));
  for (const required of ['checkBrep', 'check', 'interference', 'analyze_fea', 'analyze_thermal', 'tolerance', 'dfm', 'export_step']) {
    assert.ok(coveredValidators.has(required), `missing known-bad coverage for validator "${required}"`);
  }

  // Verify published docs/validator-meta.md stays in sync with live corpus & checklist
  const docPath = join(REPO_ROOT, 'docs/validator-meta.md');
  assert.equal(existsSync(docPath), true, 'docs/validator-meta.md must be committed');
  const docText = readFileSync(docPath, 'utf8');
  assert.ok(docText.includes(`${report.passed} / ${report.total}`), 'docs/validator-meta.md must match current count');
  assert.ok(docText.includes('New Validator & Refusal Code Checklist'), 'docs/validator-meta.md must include checklist');
  for (const c of VALIDATOR_META_CASES) {
    assert.ok(docText.includes(`\`${c.id}\``), `docs/validator-meta.md missing case ${c.id}`);
  }
});

test('#3730 self-test proves intentionally neutralized or wrong-reason validators fail the CI gate', async () => {
  const selfTest = await runValidatorMetaSelfTest();
  assert.equal(
    selfTest.ok,
    true,
    `Self-test failed:\n${selfTest.probes.filter(p => !p.caught).map(p => `  - ${p.id}: observed=${p.observedStatus}`).join('\n')}`,
  );
  assert.equal(selfTest.caught, selfTest.total);
  assert.ok(selfTest.total >= 6);

  // Full suite run with a neutralized checkBrep must fail gate with falsePassCount > 0
  const neutralizedSuite = await runValidatorMetaSuite(VALIDATOR_META_CASES, {
    validators: {
      checkBrep: () => ({ valid: true, issues: [] }),
    },
  });
  assert.equal(neutralizedSuite.ok, false);
  assert.ok(neutralizedSuite.falsePassCount >= 5, `expected >= 5 false passes when checkBrep is neutralized, got ${neutralizedSuite.falsePassCount}`);

  // Failing for the wrong reason on a known-bad case must be marked wrong-reason (never passed!)
  const openShellCase = VALIDATOR_META_CASES.find(c => c.id === 'kb-brep-open-shell');
  assert.ok(openShellCase);
  const wrongReason = await evaluateValidatorMetaCase(openShellCase, {
    checkBrep: () => ({ valid: false, issues: ['geometry: edge e0 end is 5 mm from vertex v0'] }),
  });
  assert.equal(wrongReason.passed, false);
  assert.equal(wrongReason.status, 'wrong-reason');
  assert.equal(wrongReason.observedCode, 'BREP_VERTEX_EDGE_GAP');
});
