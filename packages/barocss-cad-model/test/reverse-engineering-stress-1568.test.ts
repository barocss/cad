import test from 'node:test';
import assert from 'node:assert/strict';
import {
  REVERSE_SCAN_PRESETS,
  buildReverseEngineeringStudioDoc,
  runReverseEngineeringStressSuite,
} from '../src/app/reverseEngineeringStress';
import { evaluateDoc } from '../src/engine/evaluate';

test('#1568 Reverse Engineering: 1M-point noisy scan -> watertight B-Rep (valid, RMS <0.05mm, <10s) & deviation heatmap', () => {
  const report = runReverseEngineeringStressSuite();
  assert.equal(report.qualified, true, report.summary);
  assert.equal(report.pointCount, 1_000_000);
  assert.equal(report.brepValid, true);
  assert.ok(report.rmsDeviationMM < 0.05, `rms=${report.rmsDeviationMM}`);
  assert.ok(report.elapsedMs < 10_000, `elapsedMs=${report.elapsedMs}`);
  assert.equal(report.boltHolesRecovered, 4);
  assert.equal(report.negativeControlsPassed, report.negativeControlsTotal);

  const doc = buildReverseEngineeringStudioDoc(REVERSE_SCAN_PRESETS[0]);
  const evalRes = evaluateDoc(doc);
  assert.equal(evalRes.bodies.length, 1);
  assert.ok(evalRes.bodies[0].volume > 50_000);
});
