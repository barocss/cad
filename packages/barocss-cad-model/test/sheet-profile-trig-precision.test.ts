import test from 'node:test';
import assert from 'node:assert/strict';
import { profilePath } from '../src/app/sheetCommands';

test('profilePath cleans trig near-zero noise for 90° and 180° L-brackets', () => {
  const rightAngle = profilePath('l', 40, 30, 15, 90);
  assert.ok(Object.is(rightAngle.path[0][0], 0), `expected exact 0 for cos(90°), got ${rightAngle.path[0][0]}`);
  assert.equal(rightAngle.path[0][1], 30);

  const straight = profilePath('l', 40, 30, 15, 180);
  assert.equal(straight.path[0][0], 30);
  assert.ok(Object.is(straight.path[0][1], 0), `expected exact 0 for sin(180°), got ${straight.path[0][1]}`);
});
