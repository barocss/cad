import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeGlbUvQuality } from '../dist/glb-uv-pbr.js';

test('#4240: analyzeGlbUvQuality rejects NaN/Infinity UVs and out-of-bounds indices', () => {
  const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  assert.throws(
    () => analyzeGlbUvQuality(pos, new Float32Array([Number.NaN, 0, 1, 0, 0, 1]), new Uint32Array([0, 1, 2])),
    RangeError,
  );
  assert.throws(
    () => analyzeGlbUvQuality(pos, new Float32Array([0, 0, 1, 0, 0, 1]), new Uint32Array([0, 1, 9])),
    RangeError,
  );
});
