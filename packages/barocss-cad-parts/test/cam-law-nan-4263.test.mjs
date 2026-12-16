import assert from 'node:assert/strict';
import test from 'node:test';
import { camLaw } from '../src/index.ts';

test('#4263: camLaw rejects NaN and Infinity normalized phase u', () => {
  for (const law of ['uniform', 'harmonic', 'cycloidal', 'polynomial-345', 'modified-trapezoid']) {
    assert.throws(() => camLaw(law, Number.NaN), /INVALID_INPUT|finite/i);
    assert.throws(() => camLaw(law, Number.POSITIVE_INFINITY), /INVALID_INPUT|finite/i);
  }
});
