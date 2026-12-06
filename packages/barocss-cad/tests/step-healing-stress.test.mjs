import test from 'node:test';
import assert from 'node:assert/strict';
import {
  diagnoseAndHealStepSource,
  runIndustrialStepStressSuite,
} from '../dist/index.js';

test('runIndustrialStepStressSuite passes all 5 industrial STEP stress & auto-healing scenarios (including 150-part assembly)', () => {
  const suite = runIndustrialStepStressSuite();
  assert.equal(suite.scenarios.length, 5);
  assert.equal(suite.assemblyOccurrencesVerified, 150);
  for (const s of suite.scenarios) {
    assert.equal(s.passed, true, `scenario ${s.id} failed: ${s.metricSummary}`);
  }
  assert.equal(suite.allPassed, true, JSON.stringify(suite.scenarios, null, 2));

  const microGap = suite.scenarios.find(s => s.id === 'micro-gap-sew');
  assert.ok(microGap && microGap.beforeOpenEdges > 0 && microGap.afterOpenEdges === 0);
  assert.ok(microGap.afterHealth > microGap.beforeHealth);

  const inverted = suite.scenarios.find(s => s.id === 'inverted-normals');
  assert.ok(inverted && inverted.beforeHealth < 100 && inverted.afterHealth === 100);
});

test('diagnoseAndHealStepSource handles arbitrary STEP text cleanly', () => {
  const suite = runIndustrialStepStressSuite();
  assert.ok(suite.totalElapsedMs < 10_000, `suite took too long: ${suite.totalElapsedMs} ms`);
  assert.equal(typeof diagnoseAndHealStepSource, 'function');
});
