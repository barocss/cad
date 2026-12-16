import test from 'node:test';
import assert from 'node:assert/strict';
import { buildEquationSurface3D } from '../src/index.ts';

test('#4205: equation-surface-vcarve throws BarocssError with code INVALID_INPUT (not swapped message/code)', () => {
  assert.throws(
    () => buildEquationSurface3D({
      zExpr: '',
      uRange: [0, 10],
      vRange: [0, 10],
    }),
    err => err?.code === 'INVALID_INPUT' && /Unsupported coordSystem|Missing required expression/.test(err.message),
  );
});
