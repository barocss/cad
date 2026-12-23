import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeBendSpringback,
  computeSpringbackRatio,
} from '../src/index.ts';

function assertClose(actual, expected, tolerance = 1e-6) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `Expected ${actual} to be within ${tolerance} of ${expected}`,
  );
}

test('computeSpringbackRatio follows Gardiner equation for mild steel', () => {
  const ratio = computeSpringbackRatio(4, 2, 250, 200_000);
  const x = (4 * 250) / (200_000 * 2);
  const expected = 4 * x ** 3 - 3 * x + 1;
  assertClose(ratio, expected);
  assert.ok(ratio > 0.99 && ratio < 1);
});

test('computeBendSpringback returns compensated angle, springback delta, and unloaded radius', () => {
  const res = computeBendSpringback({
    innerRadiusMm: 6,
    thicknessMm: 1.5,
    yieldStrengthMPa: 500,
    youngsModulusMPa: 70_000,
    targetBendAngleDeg: 90,
  });

  const x = (6 * 500) / (70_000 * 1.5);
  const expectedKs = 4 * x ** 3 - 3 * x + 1;
  assertClose(res.springbackRatio, expectedKs);
  assertClose(res.compensatedBendAngleDeg, 90 / expectedKs);
  assertClose(res.springbackAngleDeg, 90 / expectedKs - 90);
  assertClose(res.expectedFinalRadiusMm, 6 / expectedKs);
  assert.ok(res.compensatedBendAngleDeg > 90);
  assert.ok(res.expectedFinalRadiusMm > 6);
});

test('validation rejects non-finite, non-positive, and out-of-range inputs', () => {
  assert.throws(() => computeSpringbackRatio(0, 2, 250, 200_000), RangeError);
  assert.throws(() => computeSpringbackRatio(4, -1, 250, 200_000), RangeError);
  assert.throws(
    () =>
      computeBendSpringback({
        innerRadiusMm: 4,
        thicknessMm: 2,
        yieldStrengthMPa: 250,
        youngsModulusMPa: 200_000,
        targetBendAngleDeg: 0,
      }),
    RangeError,
  );
  assert.throws(
    () =>
      computeBendSpringback({
        innerRadiusMm: 4,
        thicknessMm: 2,
        yieldStrengthMPa: 250,
        youngsModulusMPa: 200_000,
        targetBendAngleDeg: 185,
      }),
    RangeError,
  );
  assert.throws(
    () =>
      computeBendSpringback({
        innerRadiusMm: Number.NaN,
        thicknessMm: 2,
        yieldStrengthMPa: 250,
        youngsModulusMPa: 200_000,
        targetBendAngleDeg: 90,
      }),
    RangeError,
  );
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -5]) {
    assert.throws(() => computeSpringbackRatio(bad, 2, 250, 200_000), RangeError);
    assert.throws(() => computeSpringbackRatio(4, bad, 250, 200_000), RangeError);
    assert.throws(() => computeSpringbackRatio(4, 2, bad, 200_000), RangeError);
    assert.throws(() => computeSpringbackRatio(4, 2, 250, bad), RangeError);
  }
});

test('#5191 Gardiner purely elastic regime (x >= 0.5) returns springbackRatio = 0 and refuses computeBendSpringback', () => {
  // Ti-6Al-4V / high-strength spring steel: sigma_y = 1100 MPa, E = 110,000 MPa, t = 1.0 mm
  // x = R_i * 1100 / (110_000 * 1.0) = R_i / 100
  for (const radiusMm of [50, 50.0001, 75, 86.6, 100, 250]) {
    const ks = computeSpringbackRatio(radiusMm, 1.0, 1100, 110_000);
    assert.equal(ks, 0, `expected K_s = 0 in elastic regime for R_i = ${radiusMm} mm (x = ${radiusMm / 100})`);
    assert.throws(
      () =>
        computeBendSpringback({
          innerRadiusMm: radiusMm,
          thicknessMm: 1.0,
          yieldStrengthMPa: 1100,
          youngsModulusMPa: 110_000,
          targetBendAngleDeg: 90,
        }),
      RangeError,
      `computeBendSpringback must refuse purely elastic bend at R_i = ${radiusMm} mm`,
    );
  }

  // Monotone strictly decreasing across plastic domain x in (0, 0.5)
  let prev = 1;
  for (const radiusMm of [1, 5, 10, 20, 30, 40, 49]) {
    const ks = computeSpringbackRatio(radiusMm, 1.0, 1100, 110_000);
    assert.ok(ks > 0 && ks < prev, `expected strictly decreasing K_s at R_i = ${radiusMm}: ${ks} < ${prev}`);
    prev = ks;
  }
});

test('#5191/#5237 refuses overbend > 180 deg and accepts mild steel / aluminum 90 deg and rolled-hem bends via @barocss/cad-sheet index', () => {
  // Inside plastic domain (R_i = 25 mm -> x = 0.25 -> K_s = 0.3125), 90 / 0.3125 = 288 deg > 180 deg
  assert.throws(
    () =>
      computeBendSpringback({
        innerRadiusMm: 25,
        thicknessMm: 1.0,
        yieldStrengthMPa: 1100,
        youngsModulusMPa: 110_000,
        targetBendAngleDeg: 90,
      }),
    RangeError,
  );

  // Typical mild steel and aluminum 90° and rolled-hem (160°) bends via top-level index export
  for (const [label, input] of [
    ['mild-steel-90', { innerRadiusMm: 3, thicknessMm: 1.5, yieldStrengthMPa: 250, youngsModulusMPa: 200_000, targetBendAngleDeg: 90 }],
    ['aluminum-5052-90', { innerRadiusMm: 4, thicknessMm: 2.0, yieldStrengthMPa: 193, youngsModulusMPa: 70_300, targetBendAngleDeg: 90 }],
    ['mild-steel-rolled-hem-160', { innerRadiusMm: 2, thicknessMm: 1.0, yieldStrengthMPa: 250, youngsModulusMPa: 200_000, targetBendAngleDeg: 160 }],
  ]) {
    const res = computeBendSpringback(input);
    assert.ok(res.springbackRatio > 0 && res.springbackRatio < 1, `${label}: K_s in (0, 1)`);
    assert.ok(res.springbackAngleDeg > 0, `${label}: positive springback angle`);
    assert.ok(
      res.compensatedBendAngleDeg > input.targetBendAngleDeg && res.compensatedBendAngleDeg <= 180,
      `${label}: compensated angle in (target, 180]`,
    );
    assert.ok(res.expectedFinalRadiusMm > input.innerRadiusMm, `${label}: unloaded radius > inner radius`);
  }
});
