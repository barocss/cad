import test from 'node:test';
import assert from 'node:assert/strict';

import {
  computeBendAllowance,
  computeBendDeduction,
  computeBendMetrics,
  computeDevelopedFlatLength,
  computeOutsideSetback,
} from '../src/bend-allowance.ts';
import { din6935EffectiveKFactor } from '../src/sheet-metal.ts';

function assertClose(actual, expected, tolerance = 1e-9) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `Expected ${actual} to be within ${tolerance} of ${expected}`,
  );
}

test('computeBendMetrics matches closed-form formulas for a 90-degree bend', () => {
  const input = { thickness: 2, innerRadius: 3, angleDeg: 90, kFactor: 0.4 };
  const metrics = computeBendMetrics(input);

  const expectedBa = (Math.PI / 2) * (3 + 0.4 * 2);
  const expectedOssb = Math.tan(Math.PI / 4) * (3 + 2);
  const expectedBd = 2 * expectedOssb - expectedBa;

  assertClose(metrics.angleRad, Math.PI / 2);
  assertClose(metrics.bendAllowance, expectedBa);
  assertClose(metrics.outsideSetback, expectedOssb);
  assertClose(metrics.bendDeduction, expectedBd);

  assertClose(computeBendAllowance(input), expectedBa);
  assertClose(computeOutsideSetback(input), expectedOssb);
  assertClose(computeBendDeduction(input), expectedBd);
});

test('computeBendMetrics handles acute (60°) and obtuse (120°) bend angles', () => {
  const acute = computeBendMetrics({ thickness: 1.5, innerRadius: 2, angleDeg: 60, kFactor: 0.33 });
  assertClose(acute.outsideSetback, Math.tan((30 * Math.PI) / 180) * 3.5);
  assertClose(acute.bendAllowance, ((60 * Math.PI) / 180) * (2 + 0.33 * 1.5));
  assertClose(acute.bendDeduction, 2 * acute.outsideSetback - acute.bendAllowance);

  const obtuse = computeBendMetrics({ thickness: 1.5, innerRadius: 2, angleDeg: 120, kFactor: 0.5 });
  assertClose(obtuse.outsideSetback, Math.tan((60 * Math.PI) / 180) * 3.5);
  assertClose(obtuse.bendAllowance, ((120 * Math.PI) / 180) * (2 + 0.5 * 1.5));
  assertClose(obtuse.bendDeduction, 2 * obtuse.outsideSetback - obtuse.bendAllowance);
});

test('computeBendAllowance supports K-factor boundaries 0 and 1 and sharp inner radius 0', () => {
  const k0 = computeBendAllowance({ thickness: 2, innerRadius: 0, angleDeg: 90, kFactor: 0 });
  const k1 = computeBendAllowance({ thickness: 2, innerRadius: 0, angleDeg: 90, kFactor: 1 });
  assertClose(k0, 0);
  assertClose(k1, Math.PI);
});

test('computeDevelopedFlatLength subtracts bend deductions for a U-channel', () => {
  const bend = { thickness: 2, innerRadius: 2, angleDeg: 90, kFactor: 0.44 };
  const bd = computeBendDeduction(bend);
  const flatLength = computeDevelopedFlatLength({
    flangeLengths: [30, 50, 30],
    bends: [bend, bend],
  });
  assertClose(flatLength, 110 - 2 * bd);
});

test('validation rejects non-finite, negative, and out-of-range inputs', () => {
  assert.throws(
    () => computeBendAllowance({ thickness: 0, innerRadius: 2, angleDeg: 90, kFactor: 0.4 }),
    RangeError,
  );
  assert.throws(
    () => computeBendAllowance({ thickness: 2, innerRadius: -1, angleDeg: 90, kFactor: 0.4 }),
    RangeError,
  );
  assert.throws(
    () => computeBendAllowance({ thickness: 2, innerRadius: 2, angleDeg: 180, kFactor: 0.4 }),
    RangeError,
  );
  assert.throws(
    () => computeBendAllowance({ thickness: 2, innerRadius: 2, angleDeg: 0, kFactor: 0.4 }),
    RangeError,
  );
  assert.throws(
    () => computeBendAllowance({ thickness: 2, innerRadius: 2, angleDeg: 90, kFactor: 1.2 }),
    RangeError,
  );
  assert.throws(
    () => computeBendAllowance({ thickness: Number.NaN, innerRadius: 2, angleDeg: 90, kFactor: 0.4 }),
    RangeError,
  );
  assert.throws(
    () => computeDevelopedFlatLength({ flangeLengths: [], bends: [] }),
    RangeError,
  );
  assert.throws(
    () =>
      computeDevelopedFlatLength({
        flangeLengths: [20, 30],
        bends: [],
      }),
    RangeError,
  );
});

test('din6935EffectiveKFactor supports both positional and options-object overloads identically', () => {
  const posBend = din6935EffectiveKFactor(0.38, 2, 2);
  const optBend = din6935EffectiveKFactor({ baseKFactor: 0.38, innerRadius: 2, thickness: 2 });
  assert.deepEqual(optBend, posBend);
  assert.equal(optBend.classification, 'bend');
  assert.equal(optBend.kFactor, 0.38);

  const posRoll = din6935EffectiveKFactor(0.38, 12, 2, 5);
  const optRoll = din6935EffectiveKFactor({ baseKFactor: 0.38, innerRadius: 12, thickness: 2, threshold: 5 });
  assert.deepEqual(optRoll, posRoll);
  assert.equal(optRoll.classification, 'roll');
  assert.equal(optRoll.kFactor, 0.5);

  assert.throws(() => din6935EffectiveKFactor(null), /plain object/);
  assert.throws(() => din6935EffectiveKFactor({ baseKFactor: 0.38, innerRadius: 2, thickness: 2 }, 2), /not both/);
  const poisoned = JSON.parse('{"baseKFactor":0.38,"innerRadius":2,"thickness":2,"__proto__":{"polluted":true}}');
  assert.throws(() => din6935EffectiveKFactor(poisoned), /forbidden property key/);
});
