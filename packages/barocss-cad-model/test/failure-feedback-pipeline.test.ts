import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CANONICAL_FAILURE_CATEGORIES,
  FAILURE_CATEGORY_DESCRIPTIONS,
  FAILURE_FEEDBACK_SCHEMA,
  compareTaxonomySnapshots,
  computeFailureFingerprint,
  createFailureRecord,
  createFailureTaxonomyRegistry,
  evaluateDeterministicCheck,
  ingestFailureToCase,
  isCanonicalFailureCategory,
  mergeFailureCases,
  runFailureFeedbackSuite,
  summarizeFailureTaxonomy,
  type RegressionEvalCase,
} from '../src/analysis/failureFeedbackPipeline.ts';

describe('Failure Feedback Pipeline (#4929)', () => {
  it('defines all 6 canonical taxonomy categories and supports extensible custom categories with validation', () => {
    assert.deepEqual(CANONICAL_FAILURE_CATEGORIES, [
      'concurrent_change_misattribution',
      'state_carryover_ignored',
      'measurement_misread',
      'physical_path_missing',
      'reference_lost',
      'silent_degradation',
    ]);
    for (const cat of CANONICAL_FAILURE_CATEGORIES) {
      assert.equal(isCanonicalFailureCategory(cat), true);
      assert.ok(FAILURE_CATEGORY_DESCRIPTIONS[cat].length > 10);
    }

    const baseReg = createFailureTaxonomyRegistry();
    assert.equal(baseReg.has('state_carryover_ignored'), true);
    assert.equal(baseReg.has('custom:cam_gouge'), false);

    const extReg = baseReg.register('custom:cam_gouge', 'CAM rapid retract gouged stock wall.');
    assert.equal(extReg.has('custom:cam_gouge'), true);
    assert.equal(baseReg.has('custom:cam_gouge'), false, 'registry updates must be immutable');
    assert.equal(extReg.list().length, 7);

    // Unregistered category rejected when registry is enforced; malformed slugs always rejected
    assert.throws(
      () =>
        createFailureRecord(
          {
            category: 'custom:unknown_tag',
            source: 'qa',
            reproInput: { task: 'check wall' },
            expected: 'PASS',
            actual: 'FAIL',
          },
          extReg,
        ),
      RangeError,
    );
    assert.throws(
      () =>
        createFailureRecord({
          category: 'Bad Category!',
          source: 'qa',
          reproInput: { task: 'check' },
          expected: 1,
          actual: 0,
        }),
      RangeError,
    );
    assert.throws(
      () =>
        createFailureRecord({
          category: 'silent_degradation',
          source: 'qa',
          reproInput: {},
          expected: 1,
          actual: 0,
        }),
      RangeError,
    );
  });

  it('computes order-invariant SHA-256 fingerprints and deduplicates repeated QA/production reports cleanly', () => {
    const qaReport = createFailureRecord({
      id: 'qa-001',
      category: 'state_carryover_ignored',
      source: 'qa',
      tags: ['thermal', 'assembly'],
      reproInput: {
        task: 'heat shaft +120C then insert into bore',
        params: { tempC: 120, gapMm: 0.08 },
      },
      expected: { verdict: 'FAIL' },
      actual: { verdict: 'PASS' },
      verifierRule: 'state_carryover',
      deterministicCheck: {
        kind: 'verifier_rule',
        ruleId: 'state_carryover',
        expectedVerdict: 'FAIL',
      },
      recordedAt: '2026-12-20T10:00:00Z',
    });

    // Same failure reported from production with different param key order, id, source, and timestamp
    const prodReport = createFailureRecord({
      id: 'prod-992',
      category: 'state_carryover_ignored',
      source: 'production',
      tags: ['thermal', 'customer-bench'],
      reproInput: {
        params: { gapMm: 0.08, tempC: 120 },
        task: 'heat shaft +120C then insert into bore',
      },
      expected: { verdict: 'FAIL' },
      actual: { verdict: 'PASS', extraNoise: true },
      verifierRule: 'state_carryover',
      deterministicCheck: {
        kind: 'verifier_rule',
        ruleId: 'state_carryover',
        expectedVerdict: 'FAIL',
      },
      recordedAt: '2026-12-21T15:30:00Z',
    });

    const fpQa = computeFailureFingerprint(qaReport);
    const fpProd = computeFailureFingerprint(prodReport);
    assert.match(fpQa, /^[a-f0-9]{64}$/);
    assert.equal(fpQa, fpProd);

    const initial = ingestFailureToCase(qaReport);
    assert.equal(initial.schema, FAILURE_FEEDBACK_SCHEMA);
    assert.equal(initial.status, 'failing');
    assert.equal(initial.occurrences, 1);

    const merged = mergeFailureCases([initial], [prodReport]);
    assert.equal(merged.addedCount, 0);
    assert.equal(merged.mergedCount, 1);
    assert.equal(merged.regressedCount, 0);
    assert.equal(merged.cases.length, 1);
    const deduped = merged.cases[0];
    assert.equal(deduped.occurrences, 2);
    assert.deepEqual(deduped.sources, ['production', 'qa']);
    assert.deepEqual(deduped.sourceRecordIds, ['qa-001', 'prod-992']);
    assert.deepEqual(deduped.tags, ['assembly', 'customer-bench', 'thermal']);
    assert.equal(deduped.firstSeenAt, '2026-12-20T10:00:00Z');
    assert.equal(deduped.lastSeenAt, '2026-12-21T15:30:00Z');
  });

  it('completes end-to-end QA failure -> ingest -> fail before fix -> pass after fix -> regressed on break -> taxonomy before/after delta', async () => {
    // 1. Ingest 3 failures across distinct categories (QA, benchmark, production)
    const qaThermalCase = ingestFailureToCase({
      id: 'qa-thermal-1',
      category: 'state_carryover_ignored',
      source: 'qa',
      reproInput: { task: 'heating followed by shaft insertion', params: { deltaTempC: 120, clearanceMm: 0.08 } },
      expected: -0.0688,
      actual: 0.06,
      verifierRule: 'state_carryover',
      deterministicCheck: {
        kind: 'numeric_threshold',
        metric: 'carryoverMinClearanceMm',
        op: '<',
        target: 0,
        unit: 'mm',
      },
      recordedAt: '2026-12-20T09:00:00Z',
    });

    const benchMeasureCase = ingestFailureToCase({
      id: 'bench-measure-1',
      category: 'measurement_misread',
      source: 'benchmark',
      reproInput: { task: 'measure min wall thickness of bracket', params: { expectedMinWallMm: 2.0 } },
      expected: 2.0,
      actual: 12.0, // misread bounding box thickness instead of minimum wall thickness
      deterministicCheck: {
        kind: 'numeric_threshold',
        metric: 'minWallMm',
        op: 'abs_diff_le',
        target: 2.0,
        tolerance: 0.05,
        unit: 'mm',
      },
      recordedAt: '2026-12-20T09:05:00Z',
    });

    const prodSilentCase = ingestFailureToCase({
      id: 'prod-silent-1',
      category: 'silent_degradation',
      source: 'production',
      reproInput: { task: 'boolean difference with degenerate tool', params: { toolRadiusMm: 0 } },
      expected: { requireError: true },
      actual: { bodies: [] },
      solverCode: 'VALUE',
      deterministicCheck: {
        kind: 'no_silent_empty',
        minCount: 1,
        requireErrorOnFailure: true,
      },
      recordedAt: '2026-12-20T09:10:00Z',
    });

    let corpus: readonly RegressionEvalCase[] = [qaThermalCase, benchMeasureCase, prodSilentCase];

    // 2. Run BEFORE fix (regression gate): all 3 fail deterministically -> overallPassRate = 0
    const beforeRun = await runFailureFeedbackSuite(
      corpus,
      (evalCase) => {
        if (evalCase.category === 'state_carryover_ignored') {
          return { observed: { carryoverMinClearanceMm: 0.06 } }; // ignored thermal carryover
        }
        if (evalCase.category === 'measurement_misread') {
          return { observed: { minWallMm: 12.0 } }; // still misreading bbox thickness
        }
        return { observed: { bodies: [] } }; // silent empty without error!
      },
      { target: 'regression_gate', runId: 'before-fix', evaluatedAt: '2026-12-20T10:00:00Z' },
    );

    assert.equal(beforeRun.gatePassed, false);
    assert.equal(beforeRun.summary.totalCases, 3);
    assert.equal(beforeRun.summary.failing, 3);
    assert.equal(beforeRun.summary.passing, 0);
    assert.equal(beforeRun.summary.overallPassRate, 0);
    corpus = beforeRun.cases;
    const beforeSnapshot = summarizeFailureTaxonomy(corpus, { label: 'before-skill-v2', includeEmptyCanonical: true });

    // 3. Apply fixes for thermal carryover & silent degradation (agent_eval run): 2/3 transition failing -> passing with fixEvidence
    const afterFixRun = await runFailureFeedbackSuite(
      corpus,
      (evalCase) => {
        if (evalCase.category === 'state_carryover_ignored') {
          return {
            observed: { carryoverMinClearanceMm: -0.0688 },
            fixEvidence: 'PR #6149: thermal carryover integrated into check/MCP',
          };
        }
        if (evalCase.category === 'measurement_misread') {
          return { observed: { minWallMm: 12.0 } }; // not fixed yet
        }
        return {
          observed: { bodies: [], refusal: { code: 'VALUE' } },
          fixEvidence: 'PR #6150: explicit VALUE refusal on zero-radius tool',
        };
      },
      { target: 'agent_eval', runId: 'after-skill-v2', evaluatedAt: '2026-12-21T10:00:00Z' },
    );

    assert.equal(afterFixRun.gatePassed, false); // measurement_misread still failing
    assert.equal(afterFixRun.newlyFixedIds.length, 2);
    assert.equal(afterFixRun.stillFailingIds.length, 1);
    assert.equal(afterFixRun.summary.passing, 2);
    assert.equal(afterFixRun.summary.failing, 1);
    assert.ok(Math.abs(afterFixRun.summary.overallPassRate - 2 / 3) < 1e-9);

    const fixedThermal = afterFixRun.cases.find((c) => c.caseId === qaThermalCase.caseId)!;
    assert.equal(fixedThermal.status, 'passing');
    assert.equal(fixedThermal.fixEvidence, 'PR #6149: thermal carryover integrated into check/MCP');
    assert.equal(fixedThermal.fixedAt, '2026-12-21T10:00:00Z');

    // 4. Compare before vs after taxonomy snapshots: quantify per-category pass-rate improvements!
    const afterSnapshot = summarizeFailureTaxonomy(afterFixRun.cases, { label: 'after-skill-v2', includeEmptyCanonical: true });
    const delta = compareTaxonomySnapshots(beforeSnapshot, afterSnapshot);
    assert.equal(delta.beforeLabel, 'before-skill-v2');
    assert.equal(delta.afterLabel, 'after-skill-v2');
    assert.ok(Math.abs(delta.overallPassRateDelta - 2 / 3) < 1e-9);
    assert.deepEqual(delta.improvedCategories, ['state_carryover_ignored', 'silent_degradation']);
    assert.deepEqual(delta.regressedCategories, []);
    const thermalDelta = delta.byCategory.find((d) => d.category === 'state_carryover_ignored')!;
    assert.equal(thermalDelta.beforePassRate, 0);
    assert.equal(thermalDelta.afterPassRate, 1);
    assert.equal(thermalDelta.passRateDelta, 1);
    assert.equal(thermalDelta.trend, 'improved');

    // 5. Regression catch: break `state_carryover_ignored` again -> transitions `passing` -> `regressed`!
    const regressionRun = await runFailureFeedbackSuite(
      afterFixRun.cases,
      (evalCase) => {
        if (evalCase.category === 'state_carryover_ignored') {
          return { observed: { carryoverMinClearanceMm: 0.06 } }; // regressed!
        }
        if (evalCase.category === 'measurement_misread') {
          return { observed: { minWallMm: 2.01 }, fixEvidence: 'Fixed wall thickness query' };
        }
        return { observed: { bodies: [], refusal: { code: 'VALUE' } } };
      },
      { target: 'regression_gate', runId: 'regression-check', evaluatedAt: '2026-12-22T10:00:00Z' },
    );

    assert.equal(regressionRun.gatePassed, false);
    assert.deepEqual(regressionRun.newlyRegressedIds, [qaThermalCase.caseId]);
    assert.deepEqual(regressionRun.newlyFixedIds, [benchMeasureCase.caseId]);
    assert.equal(regressionRun.summary.regressed, 1);
    assert.equal(regressionRun.summary.passing, 2);

    const regDelta = compareTaxonomySnapshots(afterSnapshot, regressionRun.summary);
    assert.deepEqual(regDelta.regressedCategories, ['state_carryover_ignored']);
    assert.deepEqual(regDelta.improvedCategories, ['measurement_misread']);

    // 6. Re-ingesting a duplicate failure onto a passing case also transitions `passing -> regressed`
    const reingested = mergeFailureCases(regressionRun.cases, [
      {
        id: 'qa-silent-recurrence',
        category: 'silent_degradation',
        source: 'qa',
        reproInput: { task: 'boolean difference with degenerate tool', params: { toolRadiusMm: 0 } },
        expected: { requireError: true },
        actual: { bodies: [] },
        solverCode: 'VALUE',
        deterministicCheck: {
          kind: 'no_silent_empty',
          minCount: 1,
          requireErrorOnFailure: true,
        },
        recordedAt: '2026-12-23T08:00:00Z',
      },
    ]);
    assert.equal(reingested.mergedCount, 1);
    assert.equal(reingested.regressedCount, 1);
    const reSilent = reingested.cases.find((c) => c.caseId === prodSilentCase.caseId)!;
    assert.equal(reSilent.status, 'regressed');
    assert.equal(reSilent.occurrences, 2);
  });

  it('handles evaluator exceptions safely as deterministic failures and validates all check kinds', async () => {
    assert.equal(
      evaluateDeterministicCheck({ kind: 'exact_match', field: 'code', expected: 'OK' }, { code: 'OK' }).passed,
      true,
    );
    assert.equal(
      evaluateDeterministicCheck({ kind: 'numeric_threshold', metric: 'gap', op: '>=', target: 0.1 }, { gap: Number.NaN }).passed,
      false,
    );
    assert.equal(
      evaluateDeterministicCheck({ kind: 'custom_predicate', name: 'non_zero', description: 'truthy' }, true).passed,
      true,
    );

    const refLostCase = ingestFailureToCase({
      id: 'qa-ref-1',
      category: 'reference_lost',
      source: 'qa',
      reproInput: { task: 'rebuild fillet after sketch edit' },
      expected: 'BOUND',
      actual: 'DETACHED',
      recordedAt: '2026-12-20T12:00:00Z',
    });

    const crashRun = await runFailureFeedbackSuite(
      [refLostCase],
      () => {
        throw new Error('simulated kernel crash');
      },
      { target: 'regression_gate', evaluatedAt: '2026-12-20T12:05:00Z' },
    );
    assert.equal(crashRun.gatePassed, false);
    assert.equal(crashRun.results[0].passed, false);
    assert.match(crashRun.results[0].detail, /simulated kernel crash/);

    // Category filter evaluates only selected categories while preserving untouched cases
    const physCase = ingestFailureToCase({
      id: 'qa-phys-1',
      category: 'physical_path_missing',
      source: 'qa',
      reproInput: { task: 'extract trapped core from hollow cage' },
      expected: 'UNBLOCKED',
      actual: 'INTERLOCKED',
      recordedAt: '2026-12-20T12:10:00Z',
    });
    const filteredRun = await runFailureFeedbackSuite(
      [refLostCase, physCase],
      () => ({ passed: true, fixEvidence: 'Split cage into two halves' }),
      {
        target: 'agent_eval',
        categories: ['physical_path_missing'],
        evaluatedAt: '2026-12-20T12:15:00Z',
      },
    );
    assert.equal(filteredRun.evaluatedCount, 1);
    assert.equal(filteredRun.gatePassed, true);
    assert.equal(filteredRun.cases.length, 2);
    assert.equal(filteredRun.cases.find((c) => c.caseId === refLostCase.caseId)?.status, 'failing');
    assert.equal(filteredRun.cases.find((c) => c.caseId === physCase.caseId)?.status, 'passing');
  });

  it('prevents canonical serialization collisions, handles BigInt/circular objects safely, and guards non-finite/prototype/duplicate-registry inputs', async () => {
    // 1. exact_match MUST distinguish null, undefined, NaN, +Infinity, -Infinity, -0 vs 0, BigInt
    assert.equal(evaluateDeterministicCheck({ kind: 'exact_match', expected: null }, Number.NaN).passed, false);
    assert.equal(evaluateDeterministicCheck({ kind: 'exact_match', expected: null }, undefined).passed, false);
    assert.equal(evaluateDeterministicCheck({ kind: 'exact_match', expected: null }, Infinity).passed, false);
    assert.equal(evaluateDeterministicCheck({ kind: 'exact_match', expected: Infinity }, -Infinity).passed, false);
    assert.equal(evaluateDeterministicCheck({ kind: 'exact_match', expected: Number.NaN }, Number.NaN).passed, true);
    assert.equal(evaluateDeterministicCheck({ kind: 'exact_match', expected: 0 }, -0).passed, false);
    assert.equal(evaluateDeterministicCheck({ kind: 'exact_match', expected: 123n }, 123n).passed, true);
    assert.equal(evaluateDeterministicCheck({ kind: 'exact_match', expected: 123n }, 124n).passed, false);

    // 2. Fingerprints must NOT collide across null / NaN / +Infinity / -Infinity / BigInt / circular inputs
    const fpNull = computeFailureFingerprint({
      category: 'measurement_misread',
      source: 'qa',
      reproInput: { params: { x: null } },
      expected: 1,
      actual: 0,
    });
    const fpNan = computeFailureFingerprint({
      category: 'measurement_misread',
      source: 'qa',
      reproInput: { params: { x: Number.NaN } },
      expected: 1,
      actual: 0,
    });
    const fpPosInf = computeFailureFingerprint({
      category: 'measurement_misread',
      source: 'qa',
      reproInput: { params: { x: Infinity } },
      expected: 1,
      actual: 0,
    });
    const fpNegInf = computeFailureFingerprint({
      category: 'measurement_misread',
      source: 'qa',
      reproInput: { params: { x: -Infinity } },
      expected: 1,
      actual: 0,
    });
    const fpSet = new Set([fpNull, fpNan, fpPosInf, fpNegInf]);
    assert.equal(fpSet.size, 4, 'null, NaN, +Infinity, -Infinity must produce distinct fingerprints');

    const circularA: Record<string, unknown> = { label: 'loop' };
    circularA.self = circularA;
    const fpCirc = computeFailureFingerprint({
      category: 'reference_lost',
      source: 'qa',
      reproInput: { doc: circularA, params: { big: 9007199254740993n } },
      expected: 'ok',
      actual: 'err',
    });
    assert.match(fpCirc, /^[a-f0-9]{64}$/);

    // Suite runner must NOT crash when evaluator returns circular object or BigInt for exact_match
    const exactCase = ingestFailureToCase({
      id: 'qa-exact-circ',
      category: 'measurement_misread',
      source: 'qa',
      reproInput: { task: 'return scalar' },
      expected: { code: 'OK' },
      actual: 'bad',
      deterministicCheck: { kind: 'exact_match', expected: { code: 'OK' } },
      recordedAt: '2026-12-20T12:00:00Z',
    });
    const circSuite = await runFailureFeedbackSuite(
      [exactCase],
      () => ({ observed: { ref: circularA, count: 42n } }),
      { target: 'regression_gate', evaluatedAt: '2026-12-20T12:05:00Z' },
    );
    assert.equal(circSuite.gatePassed, false);
    assert.equal(circSuite.results[0].passed, false);
    assert.ok(circSuite.results[0].detail.includes('Circular'));

    // 3. Direct evaluateDeterministicCheck guards: non-finite target/tolerance, invalid op, Infinity count, prototype keys
    assert.equal(
      evaluateDeterministicCheck(
        { kind: 'numeric_threshold', metric: 'gap', op: '<=', target: Infinity },
        { gap: 99999 },
      ).passed,
      false,
    );
    assert.equal(
      evaluateDeterministicCheck(
        { kind: 'numeric_threshold', metric: 'gap', op: 'abs_diff_le', target: 1, tolerance: Number.NaN },
        { gap: 1 },
      ).passed,
      false,
    );
    assert.equal(
      evaluateDeterministicCheck(
        { kind: 'numeric_threshold', metric: 'gap', op: 'invalid_op' as unknown as '>=', target: 1 },
        { gap: 5 },
      ).passed,
      false,
    );
    assert.throws(
      () =>
        createFailureRecord({
          category: 'measurement_misread',
          source: 'qa',
          reproInput: { task: 'op check' },
          expected: 1,
          actual: 0,
          deterministicCheck: {
            kind: 'numeric_threshold',
            metric: 'gap',
            op: 'bogus' as unknown as '>=',
            target: 1,
          },
        }),
      RangeError,
    );
    assert.equal(
      evaluateDeterministicCheck({ kind: 'no_silent_empty', minCount: 1 }, { count: Infinity }).passed,
      false,
    );
    assert.equal(
      evaluateDeterministicCheck({ kind: 'no_silent_empty', minCount: 1 }, { count: Number.NaN }).passed,
      false,
    );
    // Own-property check: inherited prototype properties must never match
    assert.equal(
      evaluateDeterministicCheck(
        { kind: 'exact_match', field: 'toString', expected: Object.prototype.toString },
        {},
      ).passed,
      false,
    );
    const protoNum = Object.create({ gap: 5.0 }) as Record<string, unknown>;
    assert.equal(
      evaluateDeterministicCheck(
        { kind: 'numeric_threshold', metric: 'gap', op: '>=', target: 1 },
        protoNum,
      ).passed,
      false,
    );

    // 4. Registry boundary: reject duplicate registrations & Object.prototype reserved keys
    const reg = createFailureTaxonomyRegistry().register('custom:mesh_gap', 'Open mesh boundary');
    assert.throws(() => reg.register('custom:mesh_gap', 'Duplicate overwrite'), RangeError);
    assert.throws(() => reg.register('state_carryover_ignored', 'Overwrite canonical'), RangeError);
    assert.throws(() => createFailureTaxonomyRegistry({ state_carryover_ignored: 'dup' }), RangeError);
    for (const reserved of ['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty']) {
      assert.throws(() => reg.register(reserved, 'reserved key'), RangeError, `expected ${reserved} to be rejected`);
      assert.throws(
        () =>
          createFailureRecord({
            category: reserved,
            source: 'qa',
            reproInput: { task: 'reserved' },
            expected: 1,
            actual: 0,
          }),
        RangeError,
        `expected ${reserved} to be rejected in createFailureRecord`,
      );
    }
  });
});
