import assert from 'node:assert/strict';
import test from 'node:test';
import { qualifyHingeCableAcrossPoses } from '../dist/index.js';

const BASE_SPEC = {
  hingeOriginMM: [0, 0, 0],
  hingeAxis: [0, 0, 1],
  fixedAnchorMM: [30, 0, 0],
  movingAnchorAtZeroMM: [10, 0, 0],
  cableLengthMM: 20,
  minClearanceMM: 0,
};

test('#1663: tension failure control (20 mm cable, 0..90 deg, 5 samples) fails with -11.623 mm slack and exact endpoints', () => {
  const report = qualifyHingeCableAcrossPoses(BASE_SPEC, 0, 90, 5);
  assert.equal(report.samples.length, 5);
  assert.equal(report.samples[0].angleDeg, 0);
  assert.equal(report.samples[report.samples.length - 1].angleDeg, 90);
  assert.equal(report.qualified, false);
  assert.equal(report.minSlackMM, -11.623);
  assert.equal(report.worstAngleDeg, 90);
});

test('#1663: sufficient length control (35 mm cable, 0..90 deg) passes with positive slack and exact endpoints', () => {
  const report = qualifyHingeCableAcrossPoses({ ...BASE_SPEC, cableLengthMM: 35 }, 0, 90, 5);
  assert.equal(report.samples.length, 5);
  assert.equal(report.samples[0].angleDeg, 0);
  assert.equal(report.samples[report.samples.length - 1].angleDeg, 90);
  assert.equal(report.qualified, true);
  assert.equal(report.minSlackMM, 3.377);
});

test('#1663: mid-stroke knuckle pinch fails even when 0 deg and 180 deg endpoints clear', () => {
  const report = qualifyHingeCableAcrossPoses(
    {
      hingeOriginMM: [0, 0, 0],
      hingeAxis: [0, 0, 1],
      fixedAnchorMM: [20, 10, 0],
      movingAnchorAtZeroMM: [20, -10, 0],
      cableLengthMM: 60,
      minClearanceMM: 3,
      pinchPointMM: [10, 15, 0],
    },
    0,
    180,
    19,
  );
  assert.equal(report.samples[0].pass, true);
  assert.equal(report.samples[report.samples.length - 1].pass, true);
  assert.equal(report.qualified, false);
  assert.ok(report.minPinchClearanceMM < 3);
  assert.ok(report.worstAngleDeg > 0 && report.worstAngleDeg < 180);
});

test('#1663: rejects NaN, fractional (4.5), <2, negative, and infinite sampleCount instead of passing empty or overshooting', () => {
  for (const badCount of [Number.NaN, 4.5, 1, 0, -5, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 100_001]) {
    assert.throws(
      () => qualifyHingeCableAcrossPoses(BASE_SPEC, 0, 90, badCount),
      err => err instanceof RangeError && /sampleCount/.test(err.message),
      `expected RangeError for sampleCount=${String(badCount)}`,
    );
  }
});

test('#1663: rejects invalid/inverted angle ranges and degenerate geometry specs', () => {
  assert.throws(() => qualifyHingeCableAcrossPoses(BASE_SPEC, Number.NaN, 90, 5), RangeError);
  assert.throws(() => qualifyHingeCableAcrossPoses(BASE_SPEC, 0, Number.POSITIVE_INFINITY, 5), RangeError);
  assert.throws(() => qualifyHingeCableAcrossPoses(BASE_SPEC, 90, 0, 5), RangeError);
  assert.throws(() => qualifyHingeCableAcrossPoses({ ...BASE_SPEC, hingeAxis: [0, 0, 0] }, 0, 90, 5), RangeError);
  assert.throws(() => qualifyHingeCableAcrossPoses({ ...BASE_SPEC, cableLengthMM: 0 }, 0, 90, 5), RangeError);
  assert.throws(() => qualifyHingeCableAcrossPoses({ ...BASE_SPEC, cableLengthMM: Number.NaN }, 0, 90, 5), RangeError);
  assert.throws(() => qualifyHingeCableAcrossPoses({ ...BASE_SPEC, minClearanceMM: -1 }, 0, 90, 5), RangeError);
  assert.throws(() => qualifyHingeCableAcrossPoses({ ...BASE_SPEC, fixedAnchorMM: [Number.NaN, 0, 0] }, 0, 90, 5), RangeError);
});
