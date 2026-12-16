import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeAmManifoldAndSupports, analyzeAmPrintability } from '../src/index.ts';

test('#4220: analyzeAmPrintability and analyzeAmManifoldAndSupports reject NaN vertices and OOB indices', () => {
  const badVert = {
    positions: new Float32Array([0, 0, 0, Number.NaN, 10, 0, 0, 10, 0]),
    indices: new Uint32Array([0, 1, 2]),
    vertexCount: 3,
    triangleCount: 1,
  };
  assert.throws(() => analyzeAmPrintability(badVert), RangeError);
  assert.throws(() => analyzeAmManifoldAndSupports(badVert), RangeError);

  const badIdx = {
    positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
    indices: new Uint32Array([0, 1, 9]),
    vertexCount: 3,
    triangleCount: 1,
  };
  assert.throws(() => analyzeAmPrintability(badIdx), RangeError);
});
