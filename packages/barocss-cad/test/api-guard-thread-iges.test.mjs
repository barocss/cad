import test from 'node:test';
import assert from 'node:assert/strict';
import {
  exportIGES,
  isoThreadRadius,
  threadFundamentalHeight,
} from '../dist/index.js';

test('isoThreadRadius and threadFundamentalHeight reject invalid inputs with coded INPUT errors (#4273)', () => {
  // Valid control: M10 x 1.5 root radius = 5 - (5/8) * (sqrt(3)/2 * 1.5) ≈ 4.1881
  const r = isoThreadRadius(10, 1.5, 0.5);
  assert.ok(Math.abs(r - 4.1881) < 1e-3, `expected ~4.1881, got ${r}`);

  assert.throws(() => threadFundamentalHeight(NaN), err => err?.code === 'INPUT');
  assert.throws(() => threadFundamentalHeight(0), err => err?.code === 'INPUT');
  assert.throws(() => threadFundamentalHeight(-1.5), err => err?.code === 'INPUT');

  assert.throws(() => isoThreadRadius(NaN, 1.5, 0), err => err?.code === 'INPUT');
  assert.throws(() => isoThreadRadius(-10, 1.5, 0), err => err?.code === 'INPUT');
  assert.throws(() => isoThreadRadius(10, NaN, 0), err => err?.code === 'INPUT');
  assert.throws(() => isoThreadRadius(10, 1.5, NaN), err => err?.code === 'INPUT');
  assert.throws(() => isoThreadRadius(1, 2, 0), err => err?.code === 'INPUT');
});

test('exportIGES rejects null and non-Model objects with coded INPUT errors (#4273)', () => {
  assert.throws(() => exportIGES(null, ['a']), err => err?.code === 'INPUT' && /version 0/.test(err.message));
  assert.throws(() => exportIGES(undefined, ['a']), err => err?.code === 'INPUT');
  assert.throws(() => exportIGES({ faces: [], edges: [] }, ['a']), err => err?.code === 'INPUT');
  assert.throws(
    () => exportIGES({ version: 0, lengthUnit: 'mm', name: 'bad', objects: [null] }, ['a']),
    err => err?.code === 'INPUT',
  );
});
