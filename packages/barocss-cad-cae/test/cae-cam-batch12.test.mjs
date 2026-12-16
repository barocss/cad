import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeBoltedJoint,
  analyzePressureVessel,
  generateFiveAxisSwarfToolpath,
} from '../src/index.ts';

test('#4392: analyzeBoltedJoint clamps member clamp load to 0 and assigns 100% external load to bolt after joint separation', () => {
  const res = analyzeBoltedJoint({
    thread: 'M10',
    propertyClass: '8.8',
    layers: [{ thicknessMM: 20, elasticModulusMPa: 200_000 }],
    externalAxialLoadMaxN: 50_000,
  });
  assert.equal(res.jointRemainsClosed, false);
  assert.equal(res.minMemberClampLoadN, 0, `minMemberClampLoadN must be clamped at 0, got ${res.minMemberClampLoadN}`);
  assert.ok(res.maxBoltLoadN >= 50_000 - 1e-6, `maxBoltLoadN must carry full 50kN after separation, got ${res.maxBoltLoadN}`);
  assert.ok(res.proofSafetyFactor < 1.0, `proofSafetyFactor must be < 1 when exceeding proof load, got ${res.proofSafetyFactor}`);
});

test('#4370: generateFiveAxisSwarfToolpath unwraps C-axis smoothly across +Y branch cut and holds C across vertical pole', () => {
  const swBranch = generateFiveAxisSwarfToolpath(
    [[0, 0, 0], [10, 0, 0], [20, 0, 0], [30, 0, 0]],
    [[-0.5, 10, 20], [9.9, 10, 20], [20.1, 10, 20], [30.5, 10, 20]],
  );
  assert.ok(swBranch.maxRotaryStepDeg < 5, `expected smooth C-axis across +Y branch cut, got maxRotaryStepDeg=${swBranch.maxRotaryStepDeg}`);

  const swPole = generateFiveAxisSwarfToolpath(
    [[0, 0, 0], [10, 0, 0], [20, 0, 0]],
    [[-1, 0, 20], [10, 0, 20], [21, 0, 20]],
  );
  assert.ok(swPole.maxRotaryStepDeg < 185, `vertical pole should not inject spurious 270° C jump, got maxRotaryStepDeg=${swPole.maxRotaryStepDeg}`);
  // Specifically check that waypoint 1 (vertical [0,0,1]) holds C from waypoint 0 (not jumping to 180°)
  assert.equal(swPole.waypoints[1].cDeg, swPole.waypoints[0].cDeg, `pole C=${swPole.waypoints[1].cDeg} must hold prev C=${swPole.waypoints[0].cDeg}`);
});

test('#4375: analyzePressureVessel rejects unsupported geometry string instead of silently falling back to torispherical head', () => {
  assert.throws(
    () => analyzePressureVessel({
      geometry: 'cylinder',
      insideDiameterMM: 500,
      wallThicknessMM: 10,
      internalPressureMPa: 2,
      allowableStressMPa: 138,
      weldJointEfficiency: 1.0,
      corrosionAllowanceMM: 0,
    }),
    /Unsupported pressure vessel geometry/i,
  );
});
