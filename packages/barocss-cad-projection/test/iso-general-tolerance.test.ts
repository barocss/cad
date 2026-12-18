import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatIso2768Callout,
  lookupIso2768LinearTolerance,
} from '../src/iso-general-tolerance.ts';

test('lookupIso2768LinearTolerance matches ISO 2768-1 Table 1 across all bands', () => {
  assert.equal(lookupIso2768LinearTolerance(0.5, 'f'), 0.05);
  assert.equal(lookupIso2768LinearTolerance(3, 'c'), 0.2);
  assert.equal(lookupIso2768LinearTolerance(6, 'm'), 0.1);
  assert.equal(lookupIso2768LinearTolerance(25, 'm'), 0.2);
  assert.equal(lookupIso2768LinearTolerance(120, 'f'), 0.15);
  assert.equal(lookupIso2768LinearTolerance(400, 'c'), 1.2);
  assert.equal(lookupIso2768LinearTolerance(1000, 'v'), 4.0);
  assert.equal(lookupIso2768LinearTolerance(2000, 'f'), 0.5);
  assert.equal(lookupIso2768LinearTolerance(4000, 'm'), 2.0);
});

test('formatIso2768Callout formats symmetric deviation and class label', () => {
  assert.equal(formatIso2768Callout(25, 'm'), '25 ±0.2 (ISO 2768-m)');
  assert.equal(formatIso2768Callout(50, 'f'), '50 ±0.15 (ISO 2768-f)');
});

test('lookupIso2768LinearTolerance rejects out-of-range and undefined class/band pairs', () => {
  assert.throws(() => lookupIso2768LinearTolerance(0.4, 'm'), RangeError);
  assert.throws(() => lookupIso2768LinearTolerance(4001, 'm'), RangeError);
  assert.throws(() => lookupIso2768LinearTolerance(Number.NaN, 'f'), RangeError);
  assert.throws(() => lookupIso2768LinearTolerance(2, 'v'), RangeError);
  assert.throws(() => lookupIso2768LinearTolerance(2500, 'f'), RangeError);
});
