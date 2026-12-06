import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateDoc } from '../src/engine/evaluate';
import {
  buildSliderCrankStudioDoc,
  runAssemblyKinematicsStressSuite,
} from '../src/app/assemblyKinematicsStress';

test('#1556 3D Assembly Mates, Slider-Crank/4-Bar SE(3) Kinematics, Dual-BVH Swept Interference & TNP v3 Mate Recovery', () => {
  // Verify live Studio B-Rep assembly evaluates cleanly with positive volumes for all 5 parts
  const studioDoc = buildSliderCrankStudioDoc(90, true);
  assert.equal(studioDoc.instances?.length, 5);
  for (const inst of studioDoc.instances ?? []) {
    const evalRes = evaluateDoc(inst.doc, 1, 8, false);
    assert.equal(evalRes.ok, true, `Instance ${inst.id} failed B-Rep eval`);
    if (evalRes.ok) {
      assert.ok(evalRes.bodies.length >= 1 && (evalRes.bodies[0].volume ?? 0) > 0);
    }
  }

  // Run full kinematic, swept-motion BVH clearance, 105-body scaling & TNP v3 stress suite
  const report = runAssemblyKinematicsStressSuite();
  assert.ok(report.sliderCrankMaxResidualMM < 1e-6, `Slider-crank residual ${report.sliderCrankMaxResidualMM}`);
  assert.ok(report.sliderCrankMaxAnalyticErrMM < 1e-5, `Slider-crank analytic err ${report.sliderCrankMaxAnalyticErrMM}`);
  assert.ok(report.fourBarMaxResidualMM < 1e-6, `4-bar residual ${report.fourBarMaxResidualMM}`);
  assert.equal(report.fourBarRemainingDof, 1, `4-bar DOF=${report.fourBarRemainingDof}`);
  assert.equal(report.nominalSweep.hasCollision, false, `nominalSweep=${JSON.stringify(report.nominalSweep)}`);
  assert.ok(report.nominalSweep.minClearanceMM > 4.0, `nominal minClearance=${report.nominalSweep.minClearanceMM}`);
  assert.equal(report.intrudingSweep.hasCollision, true, `intrudingSweep=${JSON.stringify(report.intrudingSweep)}`);
  assert.ok(report.intrudingSweep.collidingAnglesDeg.includes(90), `collidingAngles=${JSON.stringify(report.intrudingSweep.collidingAnglesDeg)}`);
  assert.ok(report.hundredPartBodyCount >= 100);
  assert.ok(report.hundredPartMaxResidualMM < 1e-6);
  assert.equal(report.tnpV3FaceSplitRecovered, true, `tnpV3FaceSplitRecovered=false`);
  assert.equal(report.qualified, true, `summary=${report.summary}`);
});
