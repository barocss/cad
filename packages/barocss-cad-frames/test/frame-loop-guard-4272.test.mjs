import test from 'node:test';
import assert from 'node:assert/strict';
import { loopArea, loopPerimeter } from '../src/index.ts';

test('#4272: loopArea and loopPerimeter reject NaN/Infinity coordinates', () => {
  const badLineLoop = [
    { kind: 'line', start: [0, 0] },
    { kind: 'line', start: [NaN, 0] },
    { kind: 'line', start: [10, 10] },
  ];
  assert.throws(() => loopArea(badLineLoop), RangeError);
  assert.throws(() => loopPerimeter(badLineLoop), RangeError);

  const badArcLoop = [
    { kind: 'arc', start: [10, 0], center: [Infinity, 0], direction: 'ccw' },
    { kind: 'arc', start: [-10, 0], center: [0, 0], direction: 'ccw' },
  ];
  assert.throws(() => loopArea(badArcLoop), RangeError);
  assert.throws(() => loopPerimeter(badArcLoop), RangeError);
});
