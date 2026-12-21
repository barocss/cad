import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyDoc, type StudioDoc } from '@barocss/cad-model/engine/doc';
import {
  ANALYSIS_KINDS,
  buildAnalysisEvidenceReport,
  verifyAnalysisEvidenceFreshness,
} from '../src/analysisEvidence.ts';
import { checkDocument } from '../src/check.ts';

function makeTwoPartAssemblyDoc(offsetX = 30, loadN = -120): StudioDoc {
  const base = emptyDoc();
  const plateDoc: StudioDoc = {
    ...base,
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] } as never,
      { id: 'n1', kind: 'extrude', sketch: 0, height: 10 } as never,
    ],
  };
  return {
    ...plateDoc,
    simulation: {
      version: 1,
      material: 'aluminum-6061',
      fixedFaces: [{ bodyKey: 'n1', face: 'n1.bottom' }],
      loads: [{ id: 'L1', target: { bodyKey: 'n1', face: 'n1.top' }, magnitudeN: Math.abs(loadN), direction: '-z' }],
    },
    instances: [
      { id: 'p1', name: 'Part 1', doc: plateDoc, position: [0, 0, 0], rotation: [0, 0, 0] },
      { id: 'p2', name: 'Part 2', doc: plateDoc, position: [offsetX, 0, 0], rotation: [0, 0, 0] },
    ],
  };
}

test('#4970 CLI/MCP analysis evidence binds interference and clearance reports to pose/simulation/model digests and rejects stale reports under strict checkDocument', async () => {
  assert.ok(ANALYSIS_KINDS.includes('interference'));
  assert.ok(ANALYSIS_KINDS.includes('clearance'));

  const doc0 = makeTwoPartAssemblyDoc(30, -120);
  const interferenceEvidence = buildAnalysisEvidenceReport({
    kind: 'interference',
    passed: true,
    doc: doc0,
    observation: { metric: 'clash_count', observed: 0, expected: 0 },
  });
  const clearanceEvidence = buildAnalysisEvidenceReport({
    kind: 'clearance',
    passed: true,
    doc: doc0,
    observation: { metric: 'min_clearance_mm', observed: 10, expected: 2, unit: 'mm' },
  });
  const feaEvidence = buildAnalysisEvidenceReport({
    kind: 'fea',
    passed: true,
    doc: doc0,
    convergenceSweepRun: true,
    meshConverged: true,
    observation: { metric: 'safety_factor', observed: 2.8, expected: 1.5 },
  });

  assert.equal(verifyAnalysisEvidenceFreshness(interferenceEvidence, doc0).effectiveGatePassed, true);
  assert.equal(verifyAnalysisEvidenceFreshness(clearanceEvidence, doc0).effectiveGatePassed, true);
  assert.equal(verifyAnalysisEvidenceFreshness(feaEvidence, doc0).effectiveGatePassed, true);

  // Pose change invalidates prior interference & clearance evidence (`effectiveGatePassed === false`)
  const poseMoved = makeTwoPartAssemblyDoc(12, -120);
  const staleInter = verifyAnalysisEvidenceFreshness(interferenceEvidence, poseMoved);
  const staleClear = verifyAnalysisEvidenceFreshness(clearanceEvidence, poseMoved);
  assert.equal(staleInter.fresh, false);
  assert.equal(staleInter.effectiveGatePassed, false);
  assert.equal(staleClear.fresh, false);
  assert.equal(staleClear.effectiveGatePassed, false);

  // Load change invalidates prior FEA evidence
  const loadChanged = makeTwoPartAssemblyDoc(30, -350);
  const staleFea = verifyAnalysisEvidenceFreshness(feaEvidence, loadChanged);
  assert.equal(staleFea.fresh, false);
  assert.equal(staleFea.effectiveGatePassed, false);

  // Strict checkDocument refuses stale interference/clearance/fea reports (never treats stale PASS as current PASS)
  const strictStale = await checkDocument(poseMoved, undefined, {
    strict: true,
    allowInterference: true,
    analysis: {
      kinds: ['interference', 'clearance'],
      reports: {
        interference: interferenceEvidence,
        clearance: clearanceEvidence,
      },
    },
  });
  assert.equal(strictStale.ok, false);
  assert.equal(strictStale.exitCode, 1);
  assert.equal(
    strictStale.evidence.checks.find(c => c.id === 'analysis:interference')?.status,
    'NOT_RUN',
  );
  assert.equal(
    strictStale.evidence.checks.find(c => c.id === 'analysis:clearance')?.status,
    'NOT_RUN',
  );
});
