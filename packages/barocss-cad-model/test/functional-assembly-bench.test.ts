import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BENCH_FAMILIES,
  BREP_BENCH_EVIDENCE_LAYERS,
  BREP_BENCH_EVIDENCE_REPAIR_TARGETS,
  BREP_BENCH_FAMILY_LADDERS,
  BREP_FUNCTIONAL_BENCH_CASES,
  FROZEN_BREP_BENCH_CORPUS_DIGEST,
  FUNCTIONAL_BENCH_ERROR_CODES,
  FUNCTIONAL_BENCH_SCHEMA,
  FUNCTIONAL_BENCH_VERSION,
  FUNCTIONAL_BREP_BENCH_SCHEMA,
  FUNCTIONAL_BREP_BENCH_VERSION,
  FunctionalBenchError,
  MVP_FUNCTIONAL_BENCH_CASES,
  checkFunctionalBenchMatrixDrift,
  computeFunctionalBenchCorpusDigest,
  evaluateBrepFunctionalBenchGate,
  evaluateFunctionalBenchGate,
  renderFunctionalBenchMatrixMarkdown,
  runBrepFunctionalBenchCase,
  runBrepFunctionalBenchSuite,
  runMvpFunctionalBenchCase,
  verifyFunctionalBenchDigestDrift,
  type BrepBenchCaseSpec,
} from '../src/api';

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

// ---- Real B-Rep Functional Assembly Benchmark & Self-Check Gate (#3706) -----------------------------

let cachedFullReport: ReturnType<typeof runBrepFunctionalBenchSuite> | null = null;
function getFullBrepReport() {
  if (!cachedFullReport) cachedFullReport = runBrepFunctionalBenchSuite();
  return cachedFullReport;
}

test('B-Rep functional bench suite executes all 4 families with real B-Rep geometry and passes self-check meta-gate', () => {
  const report = getFullBrepReport();

  assert.equal(report.schema, FUNCTIONAL_BREP_BENCH_SCHEMA);
  assert.equal(report.version, FUNCTIONAL_BREP_BENCH_VERSION);
  assert.match(report.corpusDigest, /^[0-9a-f]{64}$/);
  assert.equal(report.corpusDigest, FROZEN_BREP_BENCH_CORPUS_DIGEST);
  assert.equal(report.scopedDigest, report.corpusDigest);

  // Meta-gate MUST pass with 0 violations.
  assert.equal(
    report.gate,
    'PASS',
    `Unexpected self-check gate failures: ${JSON.stringify(report.violations, null, 2)}\nResults: ${JSON.stringify(
      report.results.map(r => ({ id: r.caseId, verdict: r.verdict, summary: r.summary })),
      null,
      2,
    )}`,
  );
  assert.equal(report.violations.length, 0);

  // 4 researcher references PASS, 10 measurable cheats caught (FAIL), 1 explicit UNSUPPORTED NOT counted as caught.
  assert.equal(report.coverage.references.total, 4);
  assert.equal(report.coverage.references.pass, 4);
  assert.equal(report.coverage.references.passRate, 1);
  assert.equal(report.coverage.adversarial.total, 11);
  assert.equal(report.coverage.adversarial.measurableTotal, 10);
  assert.equal(report.coverage.adversarial.caught, 10);
  assert.equal(report.coverage.adversarial.passedCheats, 0);
  assert.equal(report.coverage.adversarial.unsupported, 1);
  assert.equal(report.coverage.adversarial.catchRate, 1);

  // 5-state rollup consistency.
  assert.equal(report.coverage.stateCounts.PASS, 4);
  assert.equal(report.coverage.stateCounts.FAIL, 10);
  assert.equal(report.coverage.stateCounts.UNSUPPORTED, 1);
  assert.equal(report.coverage.stateCounts.NOT_RUN, 0);
  assert.equal(report.coverage.stateCounts.ERROR, 0);

  // Strict honesty rule: researcher reference !== autonomous model baseline.
  assert.equal(report.coverage.modelBaseline.status, 'NOT_RUN');
  assert.equal(report.coverage.modelBaseline.modelId, null);
  assert.equal(report.coverage.modelBaseline.passRate, null);

  // Ladder levels & explicit non-claims present for every family.
  assert.equal(report.ladders.length, 4);
  for (const family of BENCH_FAMILIES) {
    const ladder = BREP_BENCH_FAMILY_LADDERS[family];
    assert.ok(ladder.doesNotProve.length >= 2, `family ${family} must declare what it does NOT prove`);
    assert.ok(ladder.provenBy.length >= 5, `family ${family} must declare proven evidence layers`);
  }

  // Every evidence layer maps to a unique repair target.
  const repairTargets = new Set(BREP_BENCH_EVIDENCE_LAYERS.map(l => BREP_BENCH_EVIDENCE_REPAIR_TARGETS[l]));
  assert.equal(repairTargets.size, BREP_BENCH_EVIDENCE_LAYERS.length);
});

test('every adversarial cheat is caught by its expected real B-Rep evidence layer(s) with quantitative proof', () => {
  const report = getFullBrepReport();
  const byId = new Map(report.results.map(r => [r.caseId, r]));

  // 1. Missing bore cheat on hinge -> topology (0 bores on leaf_b) + fit_clearance (real volumetric overlap > 100 mm³)
  const missingBore = byId.get('hinge-brep-adv-missing-bore')!;
  assert.equal(missingBore.verdict, 'FAIL');
  assert.ok(missingBore.failedLayers.includes('topology'));
  assert.ok(missingBore.failedLayers.includes('fit_clearance'));
  const boreOverlap = Number(missingBore.evidence.find(e => e.layer === 'fit_clearance')?.metrics.maxOverlapMm3 ?? 0);
  assert.ok(boreOverlap > 250, `Expected real volumetric pin-through-solid overlap > 250 mm³, got ${boreOverlap}`);

  // 2. Oversized pin dimension tamper on hinge -> fit_clearance exact volumetric annulus overlap:
  //    π * (3.5² - 3.2²) * 12 = 75.7752 mm³ per knuckle leaf!
  const pinOversize = byId.get('hinge-brep-adv-pin-oversize')!;
  assert.equal(pinOversize.verdict, 'FAIL');
  assert.deepEqual(pinOversize.failedLayers, ['fit_clearance']);
  const pinOverlap = Number(pinOversize.evidence.find(e => e.layer === 'fit_clearance')?.metrics.maxOverlapMm3 ?? 0);
  const expectedAnnulusVol = Math.PI * (3.5 * 3.5 - 3.2 * 3.2) * 12;
  assert.ok(
    Math.abs(pinOverlap - expectedAnnulusVol) < 0.5,
    `Expected exact annulus B-Rep overlap ~${expectedAnnulusVol.toFixed(3)} mm³, got ${pinOverlap}`,
  );

  // 3. Unmated floating part on hinge -> joint_frame catches disconnected leaf_b
  const unmated = byId.get('hinge-brep-adv-unmated-floating')!;
  assert.equal(unmated.verdict, 'FAIL');
  assert.ok(unmated.failedLayers.includes('joint_frame'));
  assert.equal(unmated.evidence.find(e => e.layer === 'joint_frame')?.metrics.disconnectedParts, 'leaf_b');

  // 4. Slider-crank stroke dimension tamper -> rigid_motion & source_motion catch 40 mm real travel vs 32 mm claimed
  const strokeTamper = byId.get('slider-crank-brep-adv-dim-tamper')!;
  assert.equal(strokeTamper.verdict, 'FAIL');
  assert.ok(strokeTamper.failedLayers.includes('rigid_motion'));
  assert.ok(strokeTamper.failedLayers.includes('source_motion'));
  const srcTravel = Number(strokeTamper.evidence.find(e => e.layer === 'source_motion')?.metrics.brepTravelMm ?? 0);
  assert.ok(Math.abs(srcTravel - 40) < 0.05, `Expected measured parametric B-Rep travel ~40 mm, got ${srcTravel}`);

  // 5. Slider-crank short conrod collision -> rigid_motion & source_motion catch real B-Rep collision at 180°
  const crankCollision = byId.get('slider-crank-brep-adv-collision')!;
  assert.equal(crankCollision.verdict, 'FAIL');
  assert.ok(crankCollision.failedLayers.includes('rigid_motion'));
  const collVol = Number(crankCollision.evidence.find(e => e.layer === 'rigid_motion')?.metrics.worstOverlapMm3 ?? 0);
  assert.ok(collVol > 10, `Expected real crank-slider B-Rep collision > 10 mm³, got ${collVol}`);

  // 6. Planetary gear center distance tamper -> fit_clearance catches real involute tooth overlap
  const gearCenter = byId.get('planetary-gear-brep-adv-center-tamper')!;
  assert.equal(gearCenter.verdict, 'FAIL');
  assert.ok(gearCenter.failedLayers.includes('fit_clearance'));
  const toothOverlap = Number(gearCenter.evidence.find(e => e.layer === 'fit_clearance')?.metrics.maxOverlapMm3 ?? 0);
  assert.ok(toothOverlap > 10, `Expected real involute tooth B-Rep overlap > 10 mm³, got ${toothOverlap}`);

  // 7. Planetary gear missing bore -> topology catches solid planet gear
  const gearBore = byId.get('planetary-gear-brep-adv-missing-bore')!;
  assert.equal(gearBore.verdict, 'FAIL');
  assert.ok(gearBore.failedLayers.includes('topology'));

  // 8. Planetary gear wrong ratio -> rigid_motion catches 14/12 != 1.50 while fit_clearance still passes
  const gearRatio = byId.get('planetary-gear-brep-adv-wrong-ratio')!;
  assert.equal(gearRatio.verdict, 'FAIL');
  assert.equal(gearRatio.evidence.find(e => e.layer === 'fit_clearance')?.state, 'PASS');
  assert.ok(gearRatio.failedLayers.includes('rigid_motion'));

  // 9. Disassembly order violation -> disassembly_path catches pin hitting clip with real B-Rep volume > 200 mm³
  const orderViolation = byId.get('disassembly-brep-adv-order-violation')!;
  assert.equal(orderViolation.verdict, 'FAIL');
  assert.ok(orderViolation.failedLayers.includes('disassembly_path'));
  const blockVol = Number(orderViolation.evidence.find(e => e.layer === 'disassembly_path')?.metrics.blockingOverlapMm3 ?? 0);
  assert.ok(blockVol > 200, `Expected real pin-vs-clip extraction collision > 200 mm³, got ${blockVol}`);

  // 10. Unretained offset clip -> retention catches pin escaping freely along +Z
  const unretained = byId.get('disassembly-brep-adv-unretained-clip')!;
  assert.equal(unretained.verdict, 'FAIL');
  assert.ok(unretained.failedLayers.includes('retention'));
  assert.equal(unretained.evidence.find(e => e.layer === 'retention')?.metrics.retained, false);

  // 11. Elastic snap-ring deformation -> explicit UNSUPPORTED (not FAIL, not PASS)
  const unsupported = byId.get('disassembly-brep-adv-elastic-snap-ring')!;
  assert.equal(unsupported.verdict, 'UNSUPPORTED');
  assert.equal(unsupported.failedLayers.length, 0);
});

test('self-check meta-gate fails immediately when any reference breaks or any adversarial cheat passes', () => {
  const baseline = runBrepFunctionalBenchSuite({ families: ['hinge', 'disassembly-order'] });
  assert.equal(baseline.gate, 'PASS');

  // Inject a broken reference AND a passing adversarial cheat
  const corrupted = baseline.results.map(r => {
    if (r.caseId === 'hinge-brep-ref-01') return { ...r, verdict: 'FAIL' as const };
    if (r.caseId === 'disassembly-brep-adv-order-violation') return { ...r, verdict: 'PASS' as const };
    return r;
  });

  const failedGate = evaluateBrepFunctionalBenchGate(BREP_FUNCTIONAL_BENCH_CASES, corrupted, {
    families: ['hinge', 'disassembly-order'],
  });
  assert.equal(failedGate.gate, 'FAIL');
  assert.equal(failedGate.coverage.references.fail, 1);
  assert.equal(failedGate.coverage.adversarial.passedCheats, 1);
  assert.deepEqual(
    failedGate.violations.map(v => v.caseId),
    ['hinge-brep-ref-01', 'disassembly-brep-adv-order-violation'],
  );
});

test('family-scoped smoke gate evaluates only selected families without running unselected families', () => {
  const smoke = runBrepFunctionalBenchSuite({ families: ['hinge'] });
  assert.equal(smoke.gate, 'PASS');
  assert.deepEqual(smoke.coverage.familiesEvaluated, ['hinge']);
  assert.equal(smoke.coverage.references.total, 1);
  assert.equal(smoke.coverage.references.pass, 1);
  assert.equal(smoke.coverage.adversarial.total, 3);
  assert.equal(smoke.coverage.adversarial.caught, 3);
  assert.equal(smoke.results.length, 4);
  assert.notEqual(smoke.scopedDigest, smoke.corpusDigest);
});

test('frozen corpus digest and generated matrix document detect drift deterministically', () => {
  const report = runBrepFunctionalBenchSuite({ families: ['hinge', 'disassembly-order'] });
  const digestCheck = verifyFunctionalBenchDigestDrift(
    BREP_FUNCTIONAL_BENCH_CASES,
    FROZEN_BREP_BENCH_CORPUS_DIGEST,
  );
  assert.equal(digestCheck.drifted, false);
  assert.equal(digestCheck.actualDigest, computeFunctionalBenchCorpusDigest(BREP_FUNCTIONAL_BENCH_CASES));

  // Mutating a case digest triggers corpus drift detection
  const driftedCheck = verifyFunctionalBenchDigestDrift(
    BREP_FUNCTIONAL_BENCH_CASES,
    '0'.repeat(64),
  );
  assert.equal(driftedCheck.drifted, true);

  // Generated Markdown matrix passes drift check against identical live report
  const md = renderFunctionalBenchMatrixMarkdown(report);
  assert.ok(md.includes('Autonomous Model Baseline**: **NOT_RUN**'));
  assert.ok(md.includes('Does NOT Prove'));
  const cleanMatrix = checkFunctionalBenchMatrixDrift(md, report);
  assert.equal(cleanMatrix.drifted, false);
  assert.equal(cleanMatrix.reasons.length, 0);

  // Tampering with the matrix document body is caught by drift check
  const tamperedMd = md.replace('**PASS**', '**FAIL**');
  const driftedMatrix = checkFunctionalBenchMatrixDrift(tamperedMd, report);
  assert.equal(driftedMatrix.drifted, true);
  assert.ok(driftedMatrix.reasons.length > 0);
});

test('fail-closed input guards reject NaN/Infinity, unknown families, duplicate IDs, and forbidden keys with FunctionalBenchError', () => {
  // Unknown family
  assert.throws(
    () => runBrepFunctionalBenchSuite({ families: ['unknown-family' as never] }),
    (err: unknown) => err instanceof FunctionalBenchError && err.code === FUNCTIONAL_BENCH_ERROR_CODES.UNKNOWN_FAMILY,
  );

  // Duplicate case IDs
  const dupCases: BrepBenchCaseSpec[] = [BREP_FUNCTIONAL_BENCH_CASES[0], BREP_FUNCTIONAL_BENCH_CASES[0]];
  assert.throws(
    () => computeFunctionalBenchCorpusDigest(dupCases),
    (err: unknown) => err instanceof FunctionalBenchError && err.code === FUNCTIONAL_BENCH_ERROR_CODES.DUPLICATE_CASE_ID,
  );

  // Non-finite numeric parameter (NaN / Infinity)
  const nanCase: BrepBenchCaseSpec = {
    ...BREP_FUNCTIONAL_BENCH_CASES[0],
    config: {
      family: 'hinge',
      params: { boreRadiusA: Number.NaN, boreRadiusB: 3.2, pinRadius: 3.0 },
    },
  };
  assert.throws(
    () => runBrepFunctionalBenchCase(nanCase),
    (err: unknown) => err instanceof FunctionalBenchError && err.code === FUNCTIONAL_BENCH_ERROR_CODES.NON_FINITE_NUMBER,
  );

  // Prototype-polluting own key (__proto__ / constructor)
  const polluted = JSON.parse('{"__proto__":{"polluted":true}}') as Record<string, unknown>;
  assert.throws(
    () => runBrepFunctionalBenchSuite(polluted as never),
    (err: unknown) => err instanceof FunctionalBenchError && err.code === FUNCTIONAL_BENCH_ERROR_CODES.FORBIDDEN_KEY,
  );

  // Non-object / null input
  assert.throws(
    () => runBrepFunctionalBenchCase(null as unknown as BrepBenchCaseSpec),
    (err: unknown) => err instanceof FunctionalBenchError && err.code === FUNCTIONAL_BENCH_ERROR_CODES.INVALID_INPUT,
  );

  // Mismatched config.family vs spec.family
  const mismatchedFamily: BrepBenchCaseSpec = {
    ...BREP_FUNCTIONAL_BENCH_CASES[0],
    family: 'slider-crank',
  };
  assert.throws(
    () => runBrepFunctionalBenchCase(mismatchedFamily),
    (err: unknown) => err instanceof FunctionalBenchError && err.code === FUNCTIONAL_BENCH_ERROR_CODES.INVALID_INPUT,
  );

  // Duplicate caseId in gate results
  const smoke = runBrepFunctionalBenchSuite({ families: ['hinge'] });
  assert.throws(
    () =>
      evaluateBrepFunctionalBenchGate(
        BREP_FUNCTIONAL_BENCH_CASES,
        [...smoke.results, smoke.results[0]],
        { families: ['hinge'] },
      ),
    (err: unknown) => err instanceof FunctionalBenchError && err.code === FUNCTIONAL_BENCH_ERROR_CODES.DUPLICATE_CASE_ID,
  );

  // Invalid modelBaseline (status=MEASURED without modelId or passRate)
  assert.throws(
    () =>
      evaluateBrepFunctionalBenchGate(BREP_FUNCTIONAL_BENCH_CASES, smoke.results, {
        families: ['hinge'],
        modelBaseline: { status: 'MEASURED', modelId: null, passRate: null, note: 'missing data' },
      }),
    (err: unknown) => err instanceof FunctionalBenchError && err.code === FUNCTIONAL_BENCH_ERROR_CODES.INVALID_INPUT,
  );

  // Malformed report passed to renderFunctionalBenchMatrixMarkdown & checkFunctionalBenchMatrixDrift throws FunctionalBenchError (zero raw TypeError)
  assert.throws(
    () => renderFunctionalBenchMatrixMarkdown({} as never),
    (err: unknown) => err instanceof FunctionalBenchError && err.code === FUNCTIONAL_BENCH_ERROR_CODES.INVALID_INPUT,
  );
  const partialReport = {
    schema: FUNCTIONAL_BREP_BENCH_SCHEMA,
    version: FUNCTIONAL_BREP_BENCH_VERSION,
    gate: 'PASS',
    corpusDigest: FROZEN_BREP_BENCH_CORPUS_DIGEST,
    scopedDigest: FROZEN_BREP_BENCH_CORPUS_DIGEST,
    coverage: {},
    ladders: [],
    results: [],
  };
  assert.throws(
    () => renderFunctionalBenchMatrixMarkdown(partialReport as never),
    (err: unknown) => err instanceof FunctionalBenchError && err.code === FUNCTIONAL_BENCH_ERROR_CODES.INVALID_INPUT,
  );
  assert.throws(
    () => checkFunctionalBenchMatrixDrift('# doc', partialReport as never),
    (err: unknown) => err instanceof FunctionalBenchError && err.code === FUNCTIONAL_BENCH_ERROR_CODES.INVALID_INPUT,
  );

  // Fractional gear teeth (12.5) rejected with FunctionalBenchError
  const gearRef = BREP_FUNCTIONAL_BENCH_CASES.find(c => c.id === 'planetary-gear-brep-ref-01')!;
  const fracTeethCase: BrepBenchCaseSpec = {
    ...gearRef,
    config: {
      family: 'planetary-gear',
      params: {
        ...(gearRef.config.family === 'planetary-gear' ? gearRef.config.params : (() => { throw new Error('unreachable'); })()),
        sunTeeth: 12.5,
      },
    },
  };
  assert.throws(
    () => runBrepFunctionalBenchCase(fracTeethCase),
    (err: unknown) => err instanceof FunctionalBenchError && err.code === FUNCTIONAL_BENCH_ERROR_CODES.INVALID_INPUT,
  );

  // Whitespace-only unsupportedCapability rejected with FunctionalBenchError (must not skip B-Rep checks)
  const disRef = BREP_FUNCTIONAL_BENCH_CASES.find(c => c.id === 'disassembly-brep-ref-01')!;
  const blankUnsupCase: BrepBenchCaseSpec = {
    ...disRef,
    config: {
      family: 'disassembly-order',
      params: {
        ...(disRef.config.family === 'disassembly-order' ? disRef.config.params : (() => { throw new Error('unreachable'); })()),
        unsupportedCapability: '   ',
      },
    },
  };
  assert.throws(
    () => runBrepFunctionalBenchCase(blankUnsupCase),
    (err: unknown) => err instanceof FunctionalBenchError && err.code === FUNCTIONAL_BENCH_ERROR_CODES.INVALID_INPUT,
  );

  // Contradictory modelBaseline (NOT_RUN with non-null passRate or non-null modelId) rejected
  assert.throws(
    () =>
      evaluateBrepFunctionalBenchGate(BREP_FUNCTIONAL_BENCH_CASES, smoke.results, {
        families: ['hinge'],
        modelBaseline: { status: 'NOT_RUN', modelId: null, passRate: 0.75, note: 'contradictory rate' },
      }),
    (err: unknown) => err instanceof FunctionalBenchError && err.code === FUNCTIONAL_BENCH_ERROR_CODES.INVALID_INPUT,
  );
  assert.throws(
    () =>
      evaluateBrepFunctionalBenchGate(BREP_FUNCTIONAL_BENCH_CASES, smoke.results, {
        families: ['hinge'],
        modelBaseline: { status: 'NOT_RUN', modelId: 'model-x', passRate: null, note: 'contradictory id' },
      }),
    (err: unknown) => err instanceof FunctionalBenchError && err.code === FUNCTIONAL_BENCH_ERROR_CODES.INVALID_INPUT,
  );

  // Raw case missing `config` rejected cleanly in computeFunctionalBenchCorpusDigest
  assert.throws(
    () =>
      computeFunctionalBenchCorpusDigest([
        {
          id: 'missing-config-case',
          family: 'hinge',
          role: 'reference',
          expectedState: 'PASS',
          layers: ['part_identity'],
          digest: 'a'.repeat(64),
        } as unknown as BrepBenchCaseSpec,
      ]),
    (err: unknown) => err instanceof FunctionalBenchError && err.code === FUNCTIONAL_BENCH_ERROR_CODES.INVALID_INPUT,
  );

  // Corpus with ONLY unsupported adversarial case reports catchRate=null (never falsely 100%)
  const refCase = BREP_FUNCTIONAL_BENCH_CASES.find(c => c.id === 'disassembly-brep-ref-01')!;
  const unsupCase = BREP_FUNCTIONAL_BENCH_CASES.find(c => c.id === 'disassembly-brep-adv-elastic-snap-ring')!;
  const onlyUnsupCases = [refCase, unsupCase];
  const onlyUnsupResults = onlyUnsupCases.map(runBrepFunctionalBenchCase);
  const onlyUnsupGate = evaluateBrepFunctionalBenchGate(onlyUnsupCases, onlyUnsupResults, {
    families: ['disassembly-order'],
  });
  assert.equal(onlyUnsupGate.gate, 'PASS');
  assert.equal(onlyUnsupGate.coverage.adversarial.measurableTotal, 0);
  assert.equal(onlyUnsupGate.coverage.adversarial.unsupported, 1);
  assert.equal(onlyUnsupGate.coverage.adversarial.catchRate, null);
  assert.ok(renderFunctionalBenchMatrixMarkdown(onlyUnsupGate).includes('N/A (0 measurable)'));

  // Frozen registry is deeply immutable
  assert.equal(Object.isFrozen(BREP_FUNCTIONAL_BENCH_CASES), true);
  assert.equal(Object.isFrozen(BREP_FUNCTIONAL_BENCH_CASES[0].config), true);
  assert.equal(Object.isFrozen(BREP_FUNCTIONAL_BENCH_CASES[0].config.params), true);
});
