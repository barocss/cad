import test from 'node:test';
import assert from 'node:assert/strict';
import { formatHudNumberValue } from '../src/ui/hudNumberFormat';

test('formatHudNumberValue cleans IEEE-754 drift while preserving precision and drafts', () => {
  assert.equal(formatHudNumberValue(-38.400000000000006), '-38.4');
  assert.equal(formatHudNumberValue(0.1 + 0.2), '0.3');
  assert.equal(formatHudNumberValue(-0), '0');
  assert.equal(formatHudNumberValue(12.345678), '12.345678');
  assert.equal(formatHudNumberValue('10.'), '10.');
  assert.equal(formatHudNumberValue(undefined), '');
  assert.equal(formatHudNumberValue(Number.NaN), '');
});
