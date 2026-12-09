import { test } from 'node:test';
import assert from 'node:assert/strict';
import { snapHandleValue } from '../src/viewport/useCommandGizmos.ts';

test('snapHandleValue strips IEEE-754 step multiplication drift and preserves clamping', () => {
  // Cell grid bump height regression: 48 * 0.2 === 9.600000000000001 in IEEE-754
  assert.equal(snapHandleValue(1.2, 8.4, 0.2, 1, 0.1, 100), 9.6);
  assert.equal(String(snapHandleValue(1.2, 8.4, 0.2, 1, 0.1, 100)), '9.6');

  // 0.1 step drift: 3 * 0.1 === 0.30000000000000004
  assert.equal(snapHandleValue(0, 0.3, 0.1), 0.3);
  assert.equal(String(snapHandleValue(0, 0.3, 0.1)), '0.3');

  // Avoid -0
  assert.ok(Object.is(snapHandleValue(0, -0.0001, 0.1), 0));

  // Respect min / max bounds and scale
  assert.equal(snapHandleValue(5, -20, 0.5, 1, 0.2, 50), 0.2);
  assert.equal(snapHandleValue(40, 20, 0.5, 2, 0.2, 50), 50);
});
