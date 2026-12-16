import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeAsciiStl, encodeBinaryStl } from '../dist/io/index.js';

test('#4269: encodeAsciiStl and encodeBinaryStl reject non-finite coordinates and non-array inputs', () => {
  const nanPos = new Float32Array([NaN, 0, 0, 1, 0, 0, 0, 1, 0]);
  const infPos = new Float32Array([Infinity, 0, 0, 1, 0, 0, 0, 1, 0]);
  const idx = new Uint32Array([0, 1, 2]);

  assert.throws(() => encodeAsciiStl(nanPos, idx, 't'));
  assert.throws(() => encodeBinaryStl(nanPos, idx, 't'));
  assert.throws(() => encodeAsciiStl(infPos, idx, 't'));
  assert.throws(() => encodeBinaryStl(infPos, idx, 't'));

  // Reject object-passed-as-positions / string-passed-as-indices instead of emitting silent empty STL
  const badObj = { positions: nanPos, indices: idx };
  assert.throws(() => encodeAsciiStl(badObj, 't'));
  assert.throws(() => encodeBinaryStl(badObj, 't'));
});
