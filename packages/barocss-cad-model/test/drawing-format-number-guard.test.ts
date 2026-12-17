import test from 'node:test';
import assert from 'node:assert/strict';
import { formatNumber, presetOf } from '../src/drawing/standard';

test('formatNumber formats finite values per standard preset and refuses non-finite inputs (#4273)', () => {
  assert.equal(formatNumber(0.5, presetOf('iso').number), '0.5');
  assert.equal(formatNumber(12, { leadingZero: true, trailingZeros: 'keep' }), '12.00');
  assert.equal(formatNumber(-0.25, { leadingZero: false, trailingZeros: 'trim' }), '-.25');

  for (const bad of [NaN, Infinity, -Infinity]) {
    assert.throws(
      () => formatNumber(bad),
      (err: unknown) => (err as { code?: string })?.code === 'VALUE',
      `expected coded VALUE refusal for ${String(bad)}`,
    );
  }
});
