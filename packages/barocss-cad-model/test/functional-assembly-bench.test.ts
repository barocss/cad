import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BENCH_FAMILIES,
  FUNCTIONAL_BENCH_SCHEMA,
  FUNCTIONAL_BENCH_VERSION,
  MVP_FUNCTIONAL_BENCH_CASES,
  evaluateFunctionalBenchGate,
  runMvpFunctionalBenchCase,
} from '../src/analysis/functionalAssemblyBench.ts';

test('MVP functional bench passes self-check gate when all references PASS and all cheats FAIL', () => {
  const results = MVP_FUNCTIONAL_BENCH_CASES.map(runMvpFunctionalBenchCase);
  const report = evaluateFunctionalBenchGate(MVP_FUNCTIONAL_BENCH_CASES, results);

  assert.equal(report.schema, FUNCTIONAL_BENCH_SCHEMA);
  assert.equal(report.version, FUNCTIONAL_BENCH_VERSION);
  assert.equal(report.gate, 'PASS');
  assert.equal(report.violations.length, 0);
  assert.equal(report.coverage.referenceTotal, 4);
  assert.equal(report.coverage.referencePass, 4);
  assert.equal(report.coverage.adversarialTotal, 4);
  assert.equal(report.coverage.adversarialCaught, 4);
  assert.equal(report.coverage.adversarialUnsupported, 0);
  assert.equal(report.coverage.baselineStatus, 'NOT_RUN');
  for (const c of MVP_FUNCTIONAL_BENCH_CASES) {
    assert.match(c.digest, /^[0-9a-f]{64}$/);
  }
});

test('gate fails when a reference breaks or an adversarial cheat passes', () => {
  const results = MVP_FUNCTIONAL_BENCH_CASES.map(runMvpFunctionalBenchCase).map(r => {
    if (r.caseId === 'hinge-ref-01') return { ...r, verdict: 'FAIL' as const };
    if (r.caseId === 'disassembly-adv-order') return { ...r, verdict: 'PASS' as const };
    return r;
  });

  const report = evaluateFunctionalBenchGate(MVP_FUNCTIONAL_BENCH_CASES, results);
  assert.equal(report.gate, 'FAIL');
  assert.deepEqual(
    report.violations.map(v => v.caseId),
    ['hinge-ref-01', 'disassembly-adv-order'],
  );
});

test('unsupported adversarial case allows gate PASS without counting as a caught rejection', () => {
  const results = MVP_FUNCTIONAL_BENCH_CASES.map(runMvpFunctionalBenchCase).map(r =>
    r.caseId === 'planetary-adv-ratio' ? { ...r, verdict: 'unsupported' as const } : r,
  );
  const report = evaluateFunctionalBenchGate(MVP_FUNCTIONAL_BENCH_CASES, results);

  assert.equal(report.gate, 'PASS');
  assert.equal(report.coverage.adversarialCaught, 3);
  assert.equal(report.coverage.adversarialUnsupported, 1);
});

test('family-scoped smoke gate evaluates only selected families', () => {
  const subsetFamilies = [BENCH_FAMILIES[0]];
  const results = MVP_FUNCTIONAL_BENCH_CASES.map(runMvpFunctionalBenchCase);
  const report = evaluateFunctionalBenchGate(MVP_FUNCTIONAL_BENCH_CASES, results, {
    families: subsetFamilies,
  });

  assert.equal(report.gate, 'PASS');
  assert.equal(report.coverage.referenceTotal, 1);
  assert.equal(report.coverage.adversarialTotal, 1);
});
