import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createFrozenB01B05B06B09Manifest,
  verifyMultiAgentWebMcpDelivery,
} from '../dist/index.js';

const REV = 'rev-2026-12-06-d520';
const MANIFEST = createFrozenB01B05B06B09Manifest(REV);

function fullSyntheticOutcomes(overrides = {}) {
  return [
    { scenarioId: 'B01', scope: 'part', revision: REV, webMcpL2Parity: true, passed: true, ...(overrides.B01 ?? {}) },
    { scenarioId: 'B05', scope: 'assembly', revision: REV, webMcpL2Parity: true, passed: true, ...(overrides.B05 ?? {}) },
    { scenarioId: 'B06', scope: 'drawing', revision: REV, webMcpL2Parity: true, passed: true, ...(overrides.B06 ?? {}) },
    { scenarioId: 'B09', scope: 'automation', revision: REV, webMcpL2Parity: true, passed: true, ...(overrides.B09 ?? {}) },
  ];
}

test('#1664 rejects empty outcomes, missing manifest, single part, and reused B01 across scopes/revisions', () => {
  // 1. Empty outcomes without manifest (exact #1664 repro)
  const emptyNoManifest = verifyMultiAgentWebMcpDelivery([]);
  assert.equal(emptyNoManifest.qualified, false);
  assert.equal(emptyNoManifest.structureQualified, false);
  assert.equal(emptyNoManifest.passRate, 0);
  assert.equal(emptyNoManifest.l2ParityRate, 0);
  assert.deepEqual(emptyNoManifest.scopesCovered, []);
  assert.ok(emptyNoManifest.reasons.some(r => /empty/i.test(r)));
  assert.ok(emptyNoManifest.reasons.some(r => /manifest/i.test(r)));

  // 2. Empty outcomes with pinned manifest
  const emptyWithManifest = verifyMultiAgentWebMcpDelivery([], MANIFEST);
  assert.equal(emptyWithManifest.qualified, false);
  assert.equal(emptyWithManifest.passRate, 0);
  assert.deepEqual(emptyWithManifest.missingScenarioIds, ['B01', 'B05', 'B06', 'B09']);
  assert.ok(emptyWithManifest.reasons.some(r => /empty/i.test(r)));

  // 3. Single part outcome only (missing B05, B06, B09)
  const singlePart = verifyMultiAgentWebMcpDelivery(
    [{ scenarioId: 'B01', scope: 'part', revision: REV, webMcpL2Parity: true, passed: true }],
    MANIFEST,
  );
  assert.equal(singlePart.qualified, false);
  assert.equal(singlePart.passRate, 0.25);
  assert.deepEqual(singlePart.missingScenarioIds, ['B05', 'B06', 'B09']);
  assert.ok(singlePart.reasons.some(r => r.includes('Missing required scenarioId "B05"')));

  // 4. Reused B01 across part and drawing with different revisions (exact #1664 repro)
  const reusedB01 = verifyMultiAgentWebMcpDelivery([
    { scenarioId: 'B01', scope: 'part', version: 'rev-a', webMcpL2Parity: true, passed: true },
    { scenarioId: 'B01', scope: 'drawing', version: 'rev-b', webMcpL2Parity: true, passed: true },
  ], MANIFEST);
  assert.equal(reusedB01.qualified, false);
  assert.deepEqual(reusedB01.duplicateScenarioIds, ['B01']);
  assert.ok(reusedB01.scopeMismatches.some(m => m.scenarioId === 'B01' && m.actual === 'drawing'));
  assert.ok(reusedB01.revisionMismatches.length >= 2);
  assert.ok(reusedB01.reasons.some(r => r.includes('Duplicate outcome for scenarioId "B01"')));

  // 5. Reused B01 without manifest also fails closed and notes inconsistent revisions
  const reusedNoManifest = verifyMultiAgentWebMcpDelivery([
    { scenarioId: 'B01', scope: 'part', version: 'rev-a', webMcpL2Parity: true, passed: true },
    { scenarioId: 'B01', scope: 'drawing', version: 'rev-b', webMcpL2Parity: true, passed: true },
  ]);
  assert.equal(reusedNoManifest.qualified, false);
  assert.deepEqual(reusedNoManifest.duplicateScenarioIds, ['B01']);
  assert.ok(reusedNoManifest.reasons.some(r => r.includes('inconsistent revisions')));
});

test('#1664 rejects unexpected ID, scope mismatch, revision mismatch, failed scenario, L2 parity failure, and invalid manifest', () => {
  // Unexpected scenario ID alongside all 4 expected scenarios
  const extraId = verifyMultiAgentWebMcpDelivery([
    ...fullSyntheticOutcomes(),
    { scenarioId: 'B99', scope: 'part', revision: REV, webMcpL2Parity: true, passed: true },
  ], MANIFEST);
  assert.equal(extraId.qualified, false);
  assert.deepEqual(extraId.unexpectedScenarioIds, ['B99']);
  assert.ok(extraId.reasons.some(r => r.includes('Unexpected scenarioId "B99"')));

  // Scope mismatch (B05 reported as part instead of assembly)
  const badScope = verifyMultiAgentWebMcpDelivery(
    fullSyntheticOutcomes({ B05: { scope: 'part' } }),
    MANIFEST,
  );
  assert.equal(badScope.qualified, false);
  assert.deepEqual(badScope.scopeMismatches, [{ scenarioId: 'B05', expected: 'assembly', actual: 'part' }]);

  // Revision mismatch (B06 evaluated on stale revision)
  const badRev = verifyMultiAgentWebMcpDelivery(
    fullSyntheticOutcomes({ B06: { revision: 'rev-stale-001' } }),
    MANIFEST,
  );
  assert.equal(badRev.qualified, false);
  assert.deepEqual(badRev.revisionMismatches, [{ scenarioId: 'B06', expected: REV, actual: 'rev-stale-001' }]);

  // Failed control (B09 failed)
  const failedCtrl = verifyMultiAgentWebMcpDelivery(
    fullSyntheticOutcomes({ B09: { passed: false } }),
    MANIFEST,
  );
  assert.equal(failedCtrl.qualified, false);
  assert.deepEqual(failedCtrl.failedScenarioIds, ['B09']);
  assert.equal(failedCtrl.passRate, 0.75);

  // L2 parity failure control (B01 missing WebMCP L2 parity)
  const parityFail = verifyMultiAgentWebMcpDelivery(
    fullSyntheticOutcomes({ B01: { webMcpL2Parity: false } }),
    MANIFEST,
  );
  assert.equal(parityFail.qualified, false);
  assert.deepEqual(parityFail.l2ParityFailedScenarioIds, ['B01']);
  assert.equal(parityFail.l2ParityRate, 0.75);

  // Invalid manifest (duplicate expected IDs / blank revision)
  const badManifest = verifyMultiAgentWebMcpDelivery(fullSyntheticOutcomes(), {
    scenarios: [
      { scenarioId: 'B01', scope: 'part', revision: REV },
      { scenarioId: 'B01', scope: 'part', revision: REV },
    ],
  });
  assert.equal(badManifest.qualified, false);
  assert.ok(badManifest.reasons.some(r => r.includes('duplicate expected scenarioId "B01"')));
});

test('#1664 synthetic B01/B05/B06/B09 control passes structural check while keeping live provider & geometry/file verification separate', () => {
  // Synthetic structural control only (no live provider run, no independent geometry/native checks claimed)
  const synth = verifyMultiAgentWebMcpDelivery(fullSyntheticOutcomes(), MANIFEST);
  assert.equal(synth.qualified, true);
  assert.equal(synth.structureQualified, true);
  assert.equal(synth.passRate, 1);
  assert.equal(synth.l2ParityRate, 1);
  assert.deepEqual(synth.matchedScenarioIds, ['B01', 'B05', 'B06', 'B09']);
  assert.deepEqual(synth.missingScenarioIds, []);
  assert.deepEqual(synth.duplicateScenarioIds, []);
  assert.deepEqual(synth.unexpectedScenarioIds, []);
  assert.deepEqual(synth.scopeMismatches, []);
  assert.deepEqual(synth.revisionMismatches, []);
  assert.deepEqual(synth.reasons, []);

  // External verification MUST stay false unless explicitly attested on every scenario
  assert.equal(synth.externalVerification.liveProviderVerified, false);
  assert.equal(synth.externalVerification.independentGeometryVerified, false);
  assert.equal(synth.externalVerification.nativeFileVerified, false);

  // Partial external flags must NOT flip aggregate flags to true
  const partial = verifyMultiAgentWebMcpDelivery(
    fullSyntheticOutcomes({
      B01: { liveProviderExecuted: true, independentGeometryChecked: true, nativeFileChecked: true },
    }),
    MANIFEST,
  );
  assert.equal(partial.structureQualified, true);
  assert.equal(partial.externalVerification.liveProviderVerified, false);
  assert.deepEqual(partial.externalVerification.liveProviderScenarioIds, ['B01']);

  // Full external flags across all 4 scenarios report all external checks separately as verified
  const attested = verifyMultiAgentWebMcpDelivery(
    fullSyntheticOutcomes({
      B01: { liveProviderExecuted: true, independentGeometryChecked: true, nativeFileChecked: true },
      B05: { liveProviderExecuted: true, independentGeometryChecked: true, nativeFileChecked: true },
      B06: { liveProviderExecuted: true, independentGeometryChecked: true, nativeFileChecked: true },
      B09: { liveProviderExecuted: true, independentGeometryChecked: true, nativeFileChecked: true },
    }),
    MANIFEST,
  );
  assert.equal(attested.structureQualified, true);
  assert.equal(attested.externalVerification.liveProviderVerified, true);
  assert.equal(attested.externalVerification.independentGeometryVerified, true);
  assert.equal(attested.externalVerification.nativeFileVerified, true);
});
