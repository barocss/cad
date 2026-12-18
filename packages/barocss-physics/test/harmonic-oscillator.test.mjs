import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeCriticalDamping,
  computeHarmonicOscillator,
} from '../src/harmonic-oscillator.ts';

function assertClose(actual, expected, tolerance = 1e-9) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `Expected ${actual} to be within ${tolerance} of ${expected}`,
  );
}

test('computeCriticalDamping matches 2 * sqrt(k * m)', () => {
  assertClose(computeCriticalDamping(4, 100), 40);
});

test('computeHarmonicOscillator classifies undamped, underdamped, critical, and overdamped regimes', () => {
  const undamped = computeHarmonicOscillator({ massKg: 4, stiffnessNPerM: 100 });
  assertClose(undamped.naturalFrequencyRadPerS, 5);
  assertClose(undamped.naturalFrequencyHz, 5 / (2 * Math.PI));
  assertClose(undamped.criticalDampingNsPerM, 40);
  assert.equal(undamped.dampingRatio, 0);
  assertClose(undamped.dampedFrequencyRadPerS, 5);
  assert.equal(undamped.regime, 'undamped');

  const under = computeHarmonicOscillator({ massKg: 4, stiffnessNPerM: 100, dampingNsPerM: 24 });
  assertClose(under.dampingRatio, 0.6);
  assertClose(under.dampedFrequencyRadPerS, 4);
  assert.equal(under.regime, 'underdamped');

  const critical = computeHarmonicOscillator({ massKg: 4, stiffnessNPerM: 100, dampingNsPerM: 40 });
  assertClose(critical.dampingRatio, 1);
  assert.equal(critical.dampedFrequencyRadPerS, 0);
  assert.equal(critical.regime, 'critically-damped');

  const over = computeHarmonicOscillator({ massKg: 4, stiffnessNPerM: 100, dampingNsPerM: 60 });
  assertClose(over.dampingRatio, 1.5);
  assert.equal(over.dampedFrequencyRadPerS, 0);
  assert.equal(over.regime, 'overdamped');
});

test('validation rejects non-finite and invalid values', () => {
  assert.throws(() => computeCriticalDamping(0, 100), RangeError);
  assert.throws(() => computeCriticalDamping(4, -1), RangeError);
  assert.throws(
    () => computeHarmonicOscillator({ massKg: Number.NaN, stiffnessNPerM: 100 }),
    RangeError,
  );
  assert.throws(
    () => computeHarmonicOscillator({ massKg: 4, stiffnessNPerM: 100, dampingNsPerM: -0.1 }),
    RangeError,
  );
});
