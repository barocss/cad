import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ADDITIVE_LATTICE_PRESETS,
  buildAdditiveBracketStudioDoc,
  evaluateAdditiveTpmsLive,
  runAdditiveTpmsStressSuite,
} from '../src/app/additiveTpmsSimpStress';
import { evaluateDoc } from '../src/engine/evaluate';

test('#1564 Additive AM: SIMP topology opt (>=45% mass reduction), stress-graded watertight TPMS lattice, overhang supports & 3MF Beam+Mat export', () => {
  for (const p of ADDITIVE_LATTICE_PRESETS) {
    const live = evaluateAdditiveTpmsLive(p);
    assert.equal(live.dfm.watertight, true, `${p.id} must be watertight`);
    assert.equal(live.dfm.nonManifoldEdgeCount, 0);
    assert.equal(live.hasBeamLatticeExt, true);
    assert.ok(live.simp.massReductionPct >= 45);
    const doc = buildAdditiveBracketStudioDoc(p);
    const evalRes = evaluateDoc(doc, 1, 8, false);
    assert.equal(evalRes.ok, true, `StudioDoc ${p.id} failed evaluation`);
  }

  const report = runAdditiveTpmsStressSuite();
  assert.equal(report.qualified, true, report.summary);
  assert.ok(report.massReductionPct >= 45);
  assert.equal(report.watertightZeroNonManifold, true);
  assert.equal(report.threeMfValidWithBeamExt, true);
  assert.equal(report.negativeControlsPassed, report.negativeControlsTotal);
});
