import test from 'node:test';
import assert from 'node:assert/strict';

import {
  computeBoltedJointSpec,
  computeProofPreload,
  computeTensileStressArea,
  computeTighteningTorque,
} from '../src/bolted-joint.ts';

function assertClose(actual, expected, tolerance = 1e-6) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `Expected ${actual} to be within ${tolerance} of ${expected}`,
  );
}

test('computeTensileStressArea matches ISO 898-1 values for M10x1.5 and M8x1.25', () => {
  assertClose(computeTensileStressArea(10, 1.5), 57.99, 0.05);
  assertClose(computeTensileStressArea(8, 1.25), 36.61, 0.05);
});

test('computeBoltedJointSpec calculates default 75% utilization and K=0.20 torque for M10 Class 8.8', () => {
  const spec = computeBoltedJointSpec({
    nominalDiameterMm: 10,
    pitchMm: 1.5,
    proofStrengthMPa: 600,
  });

  const expectedArea = (Math.PI / 4) * (10 - 0.9382 * 1.5) ** 2;
  const expectedPreload = 0.75 * expectedArea * 600;
  const expectedTorque = (0.2 * expectedPreload * 10) / 1000;

  assertClose(spec.tensileStressAreaMm2, expectedArea, 1e-9);
  assertClose(spec.preloadN, expectedPreload, 1e-6);
  assertClose(spec.tighteningTorqueNm, expectedTorque, 1e-6);
  assertClose(spec.axialStressMPa, 450, 1e-6);
  assertClose(spec.safetyFactorToProof, 1 / 0.75, 1e-9);
});

test('computeProofPreload and computeTighteningTorque respect custom utilization and nut factor', () => {
  const area = computeTensileStressArea(12, 1.75);
  const preload = computeProofPreload({
    tensileStressAreaMm2: area,
    proofStrengthMPa: 830,
    utilization: 0.9,
  });
  const torque = computeTighteningTorque({
    preloadN: preload,
    nominalDiameterMm: 12,
    nutFactorK: 0.14,
  });

  assertClose(preload, 0.9 * area * 830, 1e-6);
  assertClose(torque, (0.14 * preload * 12) / 1000, 1e-6);
});

test('validation rejects non-finite, non-positive, and out-of-range inputs', () => {
  assert.throws(() => computeTensileStressArea(0, 1.5), RangeError);
  assert.throws(() => computeTensileStressArea(10, 0), RangeError);
  assert.throws(() => computeTensileStressArea(1, 2), RangeError);
  assert.throws(() => computeTensileStressArea(Number.NaN, 1.5), RangeError);

  assert.throws(
    () => computeProofPreload({ tensileStressAreaMm2: 58, proofStrengthMPa: 600, utilization: 0 }),
    RangeError,
  );
  assert.throws(
    () => computeProofPreload({ tensileStressAreaMm2: 58, proofStrengthMPa: 600, utilization: 1.1 }),
    RangeError,
  );
  assert.throws(
    () => computeTighteningTorque({ preloadN: 20000, nominalDiameterMm: 10, nutFactorK: -0.2 }),
    RangeError,
  );
});
