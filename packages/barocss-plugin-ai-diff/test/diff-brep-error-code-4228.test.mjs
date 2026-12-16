import assert from 'node:assert/strict';
import test from 'node:test';
import { BarocssError } from '@barocss/cad/plugin';
import { evaluateWithGradients } from '../src/index.ts';

test('#4228: differentiable-brep throws BarocssError with code INVALID_INPUT (not swapped message)', () => {
  assert.throws(
    () => evaluateWithGradients({ parameters: [], features: [] }),
    err => err instanceof BarocssError && err.code === 'INVALID_INPUT' && /\[INVALID_INPUT\]/.test(err.message),
  );
});
