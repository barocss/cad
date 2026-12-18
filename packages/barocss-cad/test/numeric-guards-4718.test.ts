import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  assertFiniteNumber,
  assertFinitePoint2D,
  assertFinitePoint3D,
  assertNonNegativeFinite,
  assertPositiveFinite,
  assertPositiveInteger,
} from '../src/guards/numeric-guards.ts';

describe('numeric-guards (#4718)', () => {
  it('rejects NaN, Infinity, and -Infinity across scalar guards', () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      assert.throws(() => assertFiniteNumber(bad, 'x'), RangeError);
      assert.throws(() => assertPositiveFinite(bad, 'thickness'), RangeError);
      assert.throws(() => assertNonNegativeFinite(bad, 'tol'), RangeError);
      assert.throws(() => assertPositiveInteger(bad, 'iterations'), RangeError);
    }
  });

  it('enforces sign and integer constraints', () => {
    assert.equal(assertPositiveFinite(0.5, 'thickness'), 0.5);
    assert.throws(() => assertPositiveFinite(0, 'thickness'), RangeError);
    assert.throws(() => assertPositiveFinite(-1, 'thickness'), RangeError);

    assert.equal(assertNonNegativeFinite(0, 'tol'), 0);
    assert.throws(() => assertNonNegativeFinite(-0.01, 'tol'), RangeError);

    assert.equal(assertPositiveInteger(10, 'maxIterations'), 10);
    assert.throws(() => assertPositiveInteger(0, 'maxIterations'), RangeError);
    assert.throws(() => assertPositiveInteger(2.5, 'maxIterations'), RangeError);
  });

  it('validates 2D and 3D point tuples', () => {
    assert.deepEqual(assertFinitePoint2D([1, -2.5], 'p2'), [1, -2.5]);
    assert.throws(() => assertFinitePoint2D([1, Number.NaN], 'p2'), RangeError);

    assert.deepEqual(assertFinitePoint3D([1, 2, 3], 'p3'), [1, 2, 3]);
    assert.throws(() => assertFinitePoint3D([1, Number.POSITIVE_INFINITY, 3], 'p3'), RangeError);
  });
});
