import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeGearCenterDistance,
  computePitchDiameter,
  computeSpurGearMesh,
} from '../src/gear-mesh.ts';

function assertClose(actual, expected, tolerance = 1e-9) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `Expected ${actual} to be within ${tolerance} of ${expected}`,
  );
}

test('computePitchDiameter and computeGearCenterDistance match standard metric formulas', () => {
  assert.equal(computePitchDiameter(2, 20), 40);
  assert.equal(computeGearCenterDistance(2, 20, 40), 60);
  assert.equal(computeGearCenterDistance(2, 20, 60, true), 40);
});

test('computeSpurGearMesh computes pitch, ratio, and 20-deg base pitch', () => {
  const spec = computeSpurGearMesh({
    moduleMm: 2.5,
    pinionTeeth: 16,
    gearTeeth: 48,
  });

  assertClose(spec.pitchDiameterPinionMm, 40);
  assertClose(spec.pitchDiameterGearMm, 120);
  assertClose(spec.centerDistanceMm, 80);
  assertClose(spec.gearRatio, 3);
  assertClose(spec.circularPitchMm, Math.PI * 2.5);
  assertClose(spec.basePitchMm, Math.PI * 2.5 * Math.cos((20 * Math.PI) / 180));
});

test('validation rejects non-integer teeth, invalid pressure angles, and equal internal teeth', () => {
  assert.throws(() => computePitchDiameter(2, 16.5), RangeError);
  assert.throws(() => computeGearCenterDistance(2, 20, 20, true), RangeError);
  assert.throws(() => computePitchDiameter(0, 20), RangeError);
  assert.throws(
    () =>
      computeSpurGearMesh({
        moduleMm: 2,
        pinionTeeth: 16,
        gearTeeth: 32,
        pressureAngleDeg: 45,
      }),
    RangeError,
  );
});
