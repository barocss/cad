import assert from 'node:assert/strict';
import test from 'node:test';
import {
  STRUCTURAL_FEA_SCENARIOS,
  buildStructuralFeaStudioDoc,
  evaluateStructuralFeaLive,
  runStructuralFeaStressSuite,
} from '../src/app/structuralFeaStress';
import { evaluateDoc } from '../src/engine/evaluate';

test('#1562 Matrix-Free Structural FEA: SRI cantilever (<5% err), B-Rep L-bracket voxelization, TNP plane rebind & heatmap SVG', () => {
  for (const sc of STRUCTURAL_FEA_SCENARIOS) {
    const live = evaluateStructuralFeaLive(sc);
    assert.equal(live.converged, true, `Scenario ${sc.id} did not converge`);
    assert.ok(live.maxDisplacementMM > 0 && live.maxVonMisesMPa > 0 && live.minSafetyFactor > 0);
    assert.ok(live.heatmapSvg.startsWith('<svg') && live.heatmapSvg.includes('MIN SF'));
    const doc = buildStructuralFeaStudioDoc(sc);
    const evalRes = evaluateDoc(doc, 1, 8, false);
    assert.equal(evalRes.ok, true, `StudioDoc ${sc.id} failed evaluation`);
  }

  const report = runStructuralFeaStressSuite();
  assert.equal(report.qualified, true, report.summary);
  assert.ok(report.cantileverDeflectionErrPct < 5.0);
  assert.ok(report.cantileverStressErrPct < 5.0);
  assert.equal(report.parametricRebindSfImproved, true);
  assert.equal(report.wgslKernelValid, true);
  assert.equal(report.negativeControlsPassed, report.negativeControlsTotal);
});
