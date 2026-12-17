import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extrudeProfileWithHoles,
  healBrep,
  offsetShell,
  projectBrepHiddenLines,
} from '../dist/index.js';

const unitBox = extrudeProfileWithHoles({
  id: 'guard_box',
  outer: [
    { kind: 'line', start: [0, 0] },
    { kind: 'line', start: [10, 0] },
    { kind: 'line', start: [10, 10] },
    { kind: 'line', start: [0, 10] },
  ],
  holes: [],
  height: 10,
});

const isCodedBrepInput = err => err && err.code === 'INPUT' && err.name === 'BrepError';

test('healBrep throws coded BrepError(INPUT) for null/malformed B-rep or null options (#4273)', () => {
  for (const bad of [null, undefined, {}, { bodies: [] }]) {
    assert.throws(() => healBrep(bad), isCodedBrepInput);
  }
  assert.throws(() => healBrep(unitBox, null), isCodedBrepInput);
});

test('offsetShell throws coded BrepError for null B-rep, missing open set, or non-positive wall (#4273)', () => {
  assert.throws(() => offsetShell(null, 1, new Set(['top']), 'sh'), isCodedBrepInput);
  for (const badOpen of [undefined, null, 'top', []]) {
    assert.throws(() => offsetShell(unitBox, 1, badOpen, 'sh'), isCodedBrepInput);
  }
  for (const badT of [0, -1, NaN, Infinity]) {
    assert.throws(
      () => offsetShell(unitBox, badT, new Set(['guard_box.top']), 'sh'),
      err => err && err.name === 'BrepError' && typeof err.code === 'string',
    );
  }
});

test('projectBrepHiddenLines throws coded BrepError(INPUT) for invalid breps, view, or options (#4273)', () => {
  const validView = { toward: [0, 0, 1], up: [0, 1, 0] };
  assert.throws(() => projectBrepHiddenLines(null, validView), isCodedBrepInput);
  assert.throws(() => projectBrepHiddenLines([null], validView), isCodedBrepInput);
  for (const badView of [
    null,
    undefined,
    'top',
    { toward: [0, 0, 0], up: [0, 1, 0] },
    { toward: [0, 0, 1], up: [0, 0, 1] },
  ]) {
    assert.throws(() => projectBrepHiddenLines([unitBox], badView), isCodedBrepInput);
  }
  assert.throws(() => projectBrepHiddenLines([unitBox], validView, null), isCodedBrepInput);
  assert.throws(() => projectBrepHiddenLines([unitBox], validView, { faceGuides: 'true' }), isCodedBrepInput);
});
