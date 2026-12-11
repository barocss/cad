import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MOLD_DESIGN_PRESETS,
  buildMoldToolingStudioDoc,
  runMoldDesignStressSuite,
} from '../src/app/moldDesignStress';
import { evaluateDoc } from '../src/engine/evaluate';

test('#1569 Injection Mold & Die: 4/4 watertight Core/Cavity/Slider B-Rep (<1e-4mm gap), conformal cooling & undercut detection', () => {
  const report = runMoldDesignStressSuite();
  assert.equal(report.qualified, true, report.summary);
  assert.equal(report.watertightBodies, 4);
  assert.ok(report.partingGapMM < 1e-4);
  assert.equal(report.undercutDetectedAlongZ, true);
  assert.ok(report.coolingReynolds > 10_000);
  assert.equal(report.negativeControlsPassed, report.negativeControlsTotal);

  const doc = buildMoldToolingStudioDoc(MOLD_DESIGN_PRESETS[0]);
  const evalRes = evaluateDoc(doc);
  assert.equal(evalRes.bodies.length, 4);
  for (const b of evalRes.bodies) {
    assert.ok(b.volume > 1000, `body ${b.id} volume=${b.volume}`);
  }
});
