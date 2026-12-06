import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VERIFIED_FOUR_SEED_LEDGER,
  classifyBooleanRefusalDisposition,
  computeBooleanQualificationFingerprint,
  evaluateCadPart,
  runBooleanContactQualificationSuite,
} from '../dist/index.js';
import { random } from '../scripts/rb/property.mjs';
import { caseOf, documentOf } from '../scripts/rb/fuzz-gen.mjs';

function seedCaseTree(seed, index) {
  const rng = random(seed);
  let c;
  for (let i = 0; i <= index; i++) c = caseOf(rng);
  return c.tree;
}

test('#798: live Boolean contact, commutativity, mixed facet/exact, and refusal preservation qualification suite', () => {
  const report = runBooleanContactQualificationSuite();
  assert.equal(report.qualified, true, `Qualification failed:\n${JSON.stringify(report, null, 2)}`);

  // 1. All commutative operand-order pairs match fingerprints and independent analytic volumes
  assert.equal(report.commutativityControls.length, 3);
  for (const c of report.commutativityControls) {
    assert.equal(c.passed, true, `${c.name}: ${c.issues.join('; ')}`);
    assert.equal(c.fingerprintMatch, true, `${c.name}: fingerprints must match across A op B and B op A`);
    assert.equal(c.orderAB.strictValid, true);
    assert.equal(c.orderBA.strictValid, true);
    assert.equal(c.orderAB.openMeshEdges, 0);
    assert.equal(c.orderBA.openMeshEdges, 0);
  }

  // 2. Mixed faceted cube minus buried exact cylinder cavity (1 body, 2 shells, 8000 - 90*pi mm³)
  const cav = report.mixedCavityControl;
  assert.equal(cav.passed, true);
  assert.equal(cav.representation, 'faceted');
  assert.equal(cav.bodyCount, 1);
  assert.equal(cav.shellCount, 2);
  assert.deepEqual(cav.outerShellSurfaceKinds, ['facets']);
  assert.deepEqual(cav.innerShellSurfaceKinds, ['surface']);
  assert.ok(cav.volumeErrorMM3 < 1e-6);
  assert.ok(cav.maxCentroidErrorMM < 1e-7);

  // 3. Closed-shell 0.99 mm passing cut control (20261023:85)
  assert.equal(report.shellCutControl.passed, true);
  assert.ok(report.shellCutControl.volumeErrorMM3 < 1e-7);

  // 4. Typed refusals preserve inputs and route cleanly to #9 and preview-budget
  assert.equal(report.refusalControls.length, 2);
  for (const r of report.refusalControls) {
    assert.equal(r.passed, true, `${r.name}: ${r.issues.join('; ')}`);
    assert.equal(r.refused, true);
    assert.equal(r.inputPreserved, true);
  }
  assert.equal(report.refusalControls[0].disposition.ownerIssue, '#9');
  assert.equal(report.refusalControls[1].disposition.route, 'preview-cost-limit');
});

test('#798: four-seed 800-case fuzz & 2,456-pair commutativity disposition ledger and refusal routing', () => {
  const ledger = VERIFIED_FOUR_SEED_LEDGER;
  assert.equal(ledger.seeds.length, 4);
  assert.equal(ledger.totalCases, 800);
  assert.equal(ledger.totalOk, 763);
  assert.equal(ledger.totalRefused, 37);
  assert.equal(ledger.totalWrong, 0);
  assert.equal(ledger.totalInvalid, 0);
  assert.equal(ledger.totalCrash, 0);
  assert.equal(ledger.totalTimeout, 0);
  assert.equal(ledger.commutativityPairs, 2456);
  assert.equal(ledger.commutativitySame, 2417);
  assert.equal(ledger.commutativityBothRefused, 39);
  assert.equal(ledger.commutativityOneSided, 0);
  assert.equal(ledger.commutativityDiffer, 0);
  assert.equal(ledger.commutativityBroken, 0);

  // First seed (20261023) preserves 194 passing cases and 6 existing refusal dispositions
  const firstSeed = ledger.seeds[0];
  assert.equal(firstSeed.seed, 20261023);
  assert.equal(firstSeed.ok, 194);
  assert.equal(firstSeed.refused, 6);

  // Every seed's routed counts sum exactly to its total refused count
  for (const s of ledger.seeds) {
    assert.equal(s.ok + s.refused + s.wrong + s.invalid + s.crash + s.timeout, s.runs);
    const routedSum = s.routedCounts['#9'] + s.routedCounts['#6'] + s.routedCounts['#8'];
    assert.equal(routedSum, s.refused, `seed ${s.seed}: every refusal must be explicitly routed`);
  }

  // Verify exact refusal routing across every kernel diagnostic class observed in the 4-seed audit
  assert.equal(
    classifyBooleanRefusalDisposition('GEOMETRY', "analytic Boolean: the result's boundary touches itself at (2, 1, 4.5)").ownerIssue,
    '#9',
  );
  assert.equal(
    classifyBooleanRefusalDisposition('GEOMETRY', 'analytic Boolean: the result is not a manifold solid (edge shared by 4 faces)').ownerIssue,
    '#9',
  );
  assert.equal(
    classifyBooleanRefusalDisposition('GEOMETRY', 'analytic Boolean: sphere/cylinder difference is not a valid solid').ownerIssue,
    '#6',
  );
  assert.equal(
    classifyBooleanRefusalDisposition('GEOMETRY', 'analytic Boolean: every test ray was degenerate').ownerIssue,
    '#8',
  );
  assert.equal(
    classifyBooleanRefusalDisposition('CAPABILITY', 'too many triangles of the mesh near it').route,
    'preview-cost-limit',
  );
});

test('#798: 20261024:27@r.b external point-contact Union produces identical deterministic fingerprints across operand orders', () => {
  const seed = seedCaseTree(20261024, 27);
  const ab = seed.b;
  const ba = { ...ab, a: ab.b, b: ab.a };
  const docAB = documentOf(ab);
  const docBA = documentOf(ba);
  const outAB = evaluateCadPart(docAB.document).outputs.find(o => o.id === docAB.root);
  const outBA = evaluateCadPart(docBA.document).outputs.find(o => o.id === docBA.root);

  const fpAB = computeBooleanQualificationFingerprint(outAB);
  const fpBA = computeBooleanQualificationFingerprint(outBA);
  assert.equal(fpAB.strictValid, true);
  assert.equal(fpBA.strictValid, true);
  assert.equal(fpAB.bodyCount, 2);
  assert.equal(fpBA.bodyCount, 2);
  assert.equal(fpAB.openMeshEdges, 0);
  assert.equal(fpBA.openMeshEdges, 0);
  assert.equal(fpAB.hash, fpBA.hash, '20261024:27@r.b fingerprints must match across A∪B and B∪A');
  assert.ok(Math.abs(fpAB.volumeMM3 - 37.6835318686) < 1e-6);
});
