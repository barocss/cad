import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyDoc, type StudioDoc } from '@barocss/cad-model/engine/doc';
import {
  DEFAULT_MESH_CONVERGENCE_POLICY,
  verifyAnalysisEvidenceFreshness,
} from '../src/analysisEvidence.ts';
import {
  analyzeDfmForDoc,
  analyzeFeaForDoc,
  analyzeThermalForDoc,
  analyzeToleranceStackUp,
} from '../src/cae.ts';
import { checkDocument } from '../src/check.ts';

function makeBoxDoc(width = 40, depth = 20, height = 10): StudioDoc {
  const doc = emptyDoc();
  return {
    ...doc,
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [width, depth] } as never,
      { id: 'n1', kind: 'extrude', sketch: 0, height } as never,
    ],
  };
}

test('#4443 FEA, thermal, DFM, and tolerance reports wrap EvidenceReport bound to doc/spec hash', () => {
  const doc = makeBoxDoc(40, 20, 10);
  const modified = makeBoxDoc(42, 20, 10);

  const fea = analyzeFeaForDoc(doc, {
    voxelSizeMM: 5,
    loadForceN: [0, 0, -50],
    targetSafetyFactor: 1.0,
  });
  assert.ok(fea.evidence, 'FEA report must include evidence');
  assert.equal(fea.evidence.schema, 'barocss-evidence-report');
  assert.ok(fea.evidence.inputHashes.docHash, 'FEA evidence must bind docHash');
  assert.equal(fea.meshConvergencePolicy?.defaultThresholdPct, DEFAULT_MESH_CONVERGENCE_POLICY.defaultThresholdPct);
  assert.equal(fea.meshConvergencePolicy?.runSweepByDefault, false);
  const feaMeshCheck = fea.evidence.checks.find(c => c.id === 'mesh-convergence:fea');
  assert.equal(feaMeshCheck?.status, 'NOT_RUN');
  assert.equal(feaMeshCheck?.gap, 'not_attempted');
  assert.equal(verifyAnalysisEvidenceFreshness(fea.evidence, doc).fresh, true);
  const feaStale = verifyAnalysisEvidenceFreshness(fea.evidence, modified);
  assert.equal(feaStale.fresh, false);
  assert.equal(feaStale.effectiveGatePassed, false);
  assert.ok(feaStale.mismatchedFields.includes('docHash'));

  const thermal = analyzeThermalForDoc(doc, { resolution: [6, 4, 4] });
  assert.ok(thermal.evidence, 'Thermal report must include evidence');
  assert.equal(thermal.evidence.schema, 'barocss-evidence-report');
  assert.equal(thermal.meshConvergencePolicy?.defaultThresholdPct, 5);
  assert.equal(verifyAnalysisEvidenceFreshness(thermal.evidence, doc).fresh, true);
  assert.equal(verifyAnalysisEvidenceFreshness(thermal.evidence, modified).fresh, false);

  const dfm = analyzeDfmForDoc(doc);
  assert.ok(dfm.evidence, 'DFM report must include evidence');
  assert.equal(dfm.evidence.schema, 'barocss-evidence-report');
  assert.equal(verifyAnalysisEvidenceFreshness(dfm.evidence, doc).fresh, true);
  assert.equal(verifyAnalysisEvidenceFreshness(dfm.evidence, modified).fresh, false);

  const tol = analyzeToleranceStackUp({
    doc,
    contributors: [
      { id: 'c1', name: 'Length A', nominal: 10, plusTol: 0.1, minusTol: 0.1, sensitivity: 1 },
      { id: 'c2', name: 'Length B', nominal: 20, plusTol: 0.1, minusTol: 0.1, sensitivity: 1 },
    ],
    spec: { lsl: 29.6, usl: 30.4 },
    targetCpk: 1.0,
  });
  assert.ok(tol.evidence, 'Tolerance report must include evidence');
  assert.equal(tol.evidence.schema, 'barocss-evidence-report');
  assert.equal(verifyAnalysisEvidenceFreshness(tol.evidence, doc).fresh, true);
  assert.equal(verifyAnalysisEvidenceFreshness(tol.evidence, modified).fresh, false);
});

test('#4443 checkDocument optional analysis checks fail under --strict when NOT_RUN or stale', async () => {
  const doc = makeBoxDoc(40, 20, 10);
  const modified = makeBoxDoc(45, 20, 10);

  // Missing requested analysis report -> NOT_RUN -> passes non-strict, fails strict
  const nonStrictMissing = await checkDocument(doc, undefined, {
    strict: false,
    analysis: { kinds: ['fea'] },
  });
  assert.equal(nonStrictMissing.ok, true);
  assert.equal(nonStrictMissing.evidence.checks.find(c => c.id === 'analysis:fea')?.status, 'NOT_RUN');

  const strictMissing = await checkDocument(doc, undefined, {
    strict: true,
    analysis: { kinds: ['fea'] },
  });
  assert.equal(strictMissing.ok, false);
  assert.equal(strictMissing.exitCode, 1);

  // Stale report -> invalidated as NOT_RUN -> fails strict
  const dfm = analyzeDfmForDoc(doc);
  assert.ok(dfm.evidence);
  const staleCheck = await checkDocument(modified, undefined, {
    strict: true,
    analysis: { kinds: ['dfm'], reports: { dfm: dfm.evidence } },
  });
  assert.equal(staleCheck.ok, false);
  assert.equal(staleCheck.exitCode, 1);
  const staleEntry = staleCheck.evidence.checks.find(c => c.id === 'analysis:dfm');
  assert.equal(staleEntry?.status, 'NOT_RUN');
  assert.match(staleEntry?.reason ?? '', /Stale dfm evidence report/i);

  // Fresh report -> PASS (or report's measured verdict)
  const freshCheck = await checkDocument(doc, undefined, {
    strict: true,
    analysis: { kinds: ['dfm'], reports: { dfm: dfm.evidence } },
  });
  const freshEntry = freshCheck.evidence.checks.find(c => c.id === 'analysis:dfm');
  assert.ok(freshEntry);
  assert.notEqual(freshEntry.status, 'NOT_RUN');
  assert.equal(freshEntry.status, dfm.evidence.checks[0]?.status);
});
