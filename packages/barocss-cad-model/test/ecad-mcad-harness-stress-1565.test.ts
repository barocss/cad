import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ECAD_MCAD_SCENARIOS,
  buildEcadMcadStudioDoc,
  evaluateEcadMcadLive,
  runEcadMcadHarnessStressSuite,
} from '../src/app/ecadMcadHarnessStress';
import { evaluateDoc } from '../src/engine/evaluate';

test('#1565 ECAD-MCAD Co-Design: KiCad IDX sync, 100% clearance clash detection, thermal path & 3-branch wire harness (<0.5mm err)', () => {
  for (const sc of ECAD_MCAD_SCENARIOS) {
    const live = evaluateEcadMcadLive(sc);
    assert.ok(live.nailboardSvg.startsWith('<svg') && live.nailboardSvg.includes('NAILBOARD'));
    const doc = buildEcadMcadStudioDoc(sc);
    const evalRes = evaluateDoc(doc, 1, 8, false);
    assert.equal(evalRes.ok, true, `StudioDoc ${sc.id} failed evaluation`);
    if (evalRes.ok) {
      assert.equal(evalRes.bodies.length, 8);
    }
  }

  const report = runEcadMcadHarnessStressSuite();
  assert.equal(report.qualified, true, report.summary);
  assert.equal(report.clashDetectionRatePct, 100);
  assert.equal(report.bendRadiusViolations, 0);
  assert.ok(report.maxHarnessLengthErrorMM < 0.5);
  assert.equal(report.negativeControlsPassed, report.negativeControlsTotal);
});
