import test from 'node:test';
import assert from 'node:assert/strict';
import { formatInstanceScalar } from '../src/ui/InstancePanel';

test('#2169 formatInstanceScalar trims 15-digit trigonometric float noise while preserving clean integers and text', () => {
  assert.equal(formatInstanceScalar(5.705771365940051), '5.706');
  assert.equal(formatInstanceScalar(5.705771365940052), '5.706');
  assert.equal(formatInstanceScalar(-0), '0');
  assert.equal(formatInstanceScalar(17), '17');
  assert.equal(formatInstanceScalar(30), '30');
  assert.equal(formatInstanceScalar(-12.25), '-12.25');
  assert.equal(formatInstanceScalar('Angle bracket 20', true), 'Angle bracket 20');
});
