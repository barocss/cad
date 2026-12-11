import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DIRECT_MODELING_STAGES,
  buildDirectModelingStudioDoc,
  getDirectModelingStageSummary,
  runDirectModelingStressSuite,
} from '../src/app/directModelingStress';
import { evaluateDoc } from '../src/engine/evaluate';

test('#1558 Direct Modeling STEP history-free unblend, face move & G1/G2 auto-reblend stress suite', () => {
  const report = runDirectModelingStressSuite();
  assert.equal(report.qualified, true, report.summary);
  assert.ok(report.stepBytes > 20_000, `STEP export bytes=${report.stepBytes}`);
  assert.equal(report.stepHistoryFreeNameless, true);
  assert.equal(report.stages.length, 4);
  for (const s of report.stages) {
    assert.equal(s.valid, true, `Stage ${s.id} invalid`);
  }
  assert.ok(Math.abs(report.pocketWallVolumeDeltaMM3 - (-2688)) < 1.0, `wall ΔV=${report.pocketWallVolumeDeltaMM3}`);
  assert.ok(report.boreShiftVolumeDriftMM3 < 0.05, `bore shift drift=${report.boreShiftVolumeDriftMM3}`);
  assert.equal(report.negativeControlsPassed, report.negativeControlsTotal);

  for (const spec of DIRECT_MODELING_STAGES) {
    const summary = getDirectModelingStageSummary(spec.id);
    assert.equal(summary.valid, true, `Summary ${spec.id} invalid`);
    const doc = buildDirectModelingStudioDoc(spec.id);
    const res = evaluateDoc(doc, 1, 8, false);
    assert.equal(res.ok, true, `StudioDoc ${spec.id} failed evaluation`);
    if (res.ok) {
      assert.equal(res.bodies.length, 1);
      assert.ok((res.bodies[0].volume ?? 0) > 0, `StudioDoc ${spec.id} volume must be > 0`);
      assert.ok(Math.abs((res.bodies[0].volume ?? 0) - summary.volumeMM3) < 1.0);
    }
  }
});
