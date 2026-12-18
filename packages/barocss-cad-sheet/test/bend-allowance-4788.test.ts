import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  computeBendMetrics,
  computeDevelopedFlatLength,
} from '../src/bend-allowance.ts';

describe('computeDevelopedFlatLength outside setback guards (#4788)', () => {
  it('throws RangeError when outer flange length is shorter than bend outside setback', () => {
    assert.throws(
      () =>
        computeDevelopedFlatLength({
          flangeLengths: [1, 1],
          bends: [{ thickness: 2, innerRadius: 3, angleDeg: 90, kFactor: 0.4 }],
        }),
      /flangeLengths\[0\] \(1\) must be >= required outside setback/,
    );

    assert.throws(
      () =>
        computeDevelopedFlatLength({
          flangeLengths: [10, 10],
          bends: [{ thickness: 2, innerRadius: 3, angleDeg: 150, kFactor: 0.4 }],
        }),
      /flangeLengths\[0\] \(10\) must be >= required outside setback/,
    );
  });

  it('throws RangeError when middle flange length is shorter than the sum of adjacent setbacks', () => {
    assert.throws(
      () =>
        computeDevelopedFlatLength({
          flangeLengths: [10, 8, 10],
          bends: [
            { thickness: 2, innerRadius: 3, angleDeg: 90, kFactor: 0.4 },
            { thickness: 2, innerRadius: 3, angleDeg: 90, kFactor: 0.4 },
          ],
        }),
      /flangeLengths\[1\] \(8\) must be >= required outside setback/,
    );
  });

  it('accepts exact boundary flanges equal to outside setback and returns bend allowance', () => {
    const bend = { thickness: 2, innerRadius: 3, angleDeg: 90, kFactor: 0.4 };
    const m = computeBendMetrics(bend);
    const flat = computeDevelopedFlatLength({
      flangeLengths: [m.outsideSetback, m.outsideSetback],
      bends: [bend],
    });
    assert.ok(Math.abs(flat - m.bendAllowance) < 1e-9);
    assert.ok(flat > 0);
  });
});
