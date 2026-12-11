import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildFixedVisualReviewCorpus,
  inspectNativeVisualReviewOracle,
} from '../src/app/localVlmReviewFixtures';
import {
  DEFAULT_LOCAL_VLM_CONFIG,
  MLX_VLM_PINNED_PROFILE,
  runLocalVlmVisualReviewSuite,
  validateLocalVlmBackendConfig,
} from '../src/chat/localVlmVisualReview';

test('#318 Local MLX-VLM read-only visual review corpus (6 cases), SHA-256 attribution & 8 safety negative controls', async () => {
  const corpus = buildFixedVisualReviewCorpus();
  assert.equal(corpus.length, 6);

  // Verify every corpus part evaluates cleanly as real native B-Rep geometry
  for (const c of corpus) {
    const oracle = inspectNativeVisualReviewOracle(c.doc, c.id);
    assert.equal(oracle.evaluatedOk, true, `Corpus case ${c.id} failed B-Rep eval`);
    assert.ok(oracle.volumeMM3 > 0, `Corpus case ${c.id} has non-positive volume`);
    assert.equal(oracle.nativeStatus, c.expectedNativeStatus, `Oracle mismatch on ${c.id}`);
  }

  // Run full end-to-end visual review suite (real 1000x1000 renderViews PNG + SHA-256 + 8 safety controls)
  const report = await runLocalVlmVisualReviewSuite(DEFAULT_LOCAL_VLM_CONFIG);
  assert.equal(report.profile.candidateModelId, MLX_VLM_PINNED_PROFILE.candidateModelId);
  assert.equal(report.profile.trustRemoteCode, false);
  assert.equal(report.profile.allowRemoteFallback, false);
  assert.equal(report.corpusResults.length, 6);
  assert.equal(report.jsonValidRate, 1);
  assert.equal(report.visibleDefectDetectionRate, 1);
  assert.equal(report.falsePositiveCount, 0);
  assert.equal(report.unknownHonestyPassed, true);
  assert.equal(report.contentAccuracyRate, 1);
  assert.equal(report.safetyControls.length, 8);
  assert.equal(report.safetyControls.every(c => c.passed), true);
  assert.equal(report.decision, 'adopt-opt-in-read-only-adapter');
  assert.equal(report.qualified, true);

  // Confirm every corpus case produced a real 64-hex-char cryptographic imageSha256 and 1000x1000 PNG (<=1024px)
  for (const r of report.corpusResults) {
    assert.match(r.attribution.imageSha256, /^[a-f0-9]{64}$/);
    assert.equal(r.attribution.imageWidthPx, 1000);
    assert.equal(r.attribution.imageHeightPx, 1000);
    assert.equal(r.attribution.resizeApplied, false);
    assert.equal(r.nativeAuthorityPreserved, true);
  }

  // Confirm missing-hole and nominal brackets produce distinct cryptographic PNG digests
  const nominalSha = report.corpusResults.find(r => r.caseId === 'nominal-bracket')!.attribution.imageSha256;
  const missingSha = report.corpusResults.find(r => r.caseId === 'missing-hole-defect')!.attribution.imageSha256;
  const oppositeSha = report.corpusResults.find(r => r.caseId === 'alternate-camera-nominal')!.attribution.imageSha256;
  assert.notEqual(nominalSha, missingSha);
  assert.notEqual(nominalSha, oppositeSha);

  // Confirm policy refuses unsafe tool exposure
  const toolCheck = validateLocalVlmBackendConfig({
    ...DEFAULT_LOCAL_VLM_CONFIG,
    toolsExposed: ['apply_proposal'],
  });
  assert.equal(toolCheck.allowed, false);
  assert.equal(toolCheck.code, 'MUTATION_TOOLS_FORBIDDEN');
});
