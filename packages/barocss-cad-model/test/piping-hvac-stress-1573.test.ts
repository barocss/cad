import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PIPING_SKID_PRESETS,
  buildPipingSkidStudioDoc,
  runPipingHvacStressSuite,
} from '../src/app/pipingHvacStress';
import { evaluateDoc } from '../src/engine/evaluate';

test('#1573 Piping & HVAC: 22-branch plant skid, 100% fitting alignment, 0 clashes, <0.1mm spool BOM err & 3D B-Rep skid', () => {
  const report = runPipingHvacStressSuite();
  assert.equal(report.qualified, true, report.summary);
  assert.ok(report.branchCount >= 20);
  assert.equal(report.fittingAlignmentPct, 100);
  assert.equal(report.collisionCount, 0);
  assert.ok(report.maxCutLengthErrorMM < 0.1);
  assert.equal(report.negativeControlsPassed, report.negativeControlsTotal);

  const doc = buildPipingSkidStudioDoc(PIPING_SKID_PRESETS[0]);
  const evalRes = evaluateDoc(doc);
  assert.ok(evalRes.bodies.length >= 10, `bodies=${evalRes.bodies.length}`);
});
