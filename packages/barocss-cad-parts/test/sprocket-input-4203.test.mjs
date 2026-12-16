import test from 'node:test';
import assert from 'node:assert/strict';
import { sprocket } from '../src/index.ts';

test('#4203: sprocket rejects missing or non-numeric tipDiameter with INVALID_INPUT instead of TOOTH_FORM', () => {
  const ansi40 = { id: 'ansi-40', kind: 'chain', pitch: 12.7, rollerDiameter: 7.95, estimate: true };
  for (const badTip of [undefined, Number.NaN, -5, 0, '75']) {
    assert.throws(
      () => sprocket({ chain: ansi40, teeth: 17, width: 6.97, tipDiameter: badTip }),
      err => err?.code === 'INVALID_INPUT' && !/undefined/.test(err.message),
      `expected INVALID_INPUT without "undefined" for tipDiameter=${String(badTip)}`,
    );
  }
});
