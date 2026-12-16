import assert from 'node:assert/strict';
import test from 'node:test';
import { internalGearDimensions, isGearError } from '../src/index.ts';

test('#4226: internalGearDimensions rejects NaN, missing, negative, or non-finite module with INVALID_INPUT', () => {
  for (const badModule of [Number.NaN, Number.POSITIVE_INFINITY, 0, -2, undefined]) {
    assert.throws(
      () => internalGearDimensions({ module: badModule, teeth: 40, faceWidth: 10, rimDiameter: 100 }),
      err => isGearError(err) && err.code === 'INVALID_INPUT' && /module/i.test(err.message),
      `expected INVALID_INPUT for module=${String(badModule)}`,
    );
  }
  assert.throws(
    () => internalGearDimensions({ normalModule: Number.NaN, helixAngle: 15, hand: 'right', teeth: 40, faceWidth: 10, rimDiameter: 100 }),
    err => isGearError(err) && err.code === 'INVALID_INPUT' && /normalModule/i.test(err.message),
  );
});
