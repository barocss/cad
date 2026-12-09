import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fullCage,
  runOp,
  startSession,
  thickenCageSession,
  undoSession,
  validationOf,
} from '../src/subd/cageEdit.js';

function makeBoxCage(size = 20) {
  const h = size / 2;
  return {
    positions: [
      -h, -h, 0,  h, -h, 0,  h, h, 0,  -h, h, 0,
      -h, -h, size,  h, -h, size,  h, h, size,  -h, h, size,
    ],
    faces: [
      [0, 3, 2, 1],
      [4, 5, 6, 7],
      [0, 1, 5, 4],
      [1, 2, 6, 5],
      [2, 3, 7, 6],
      [3, 0, 4, 7],
    ],
  };
}

test('thickenCageSession thickens an open SubD session into a closed watertight cage with undo', () => {
  const base = startSession(0, makeBoxCage(20));
  const picked = { ...base, mode: 'face' as const, sel: { vertices: [], edges: [], faces: [1] } };
  const open = runOp(picked, 'delete');
  assert.equal(validationOf(open).boundaryEdges.length, 4);

  const thickened = thickenCageSession(open, 2.5, 'outward', true);
  const v = validationOf(thickened);
  assert.equal(v.valid, true);
  assert.equal(v.boundaryEdges.length, 0);
  assert.equal(fullCage(thickened).faces.length, 14);
  assert.equal(thickened.undo.length, open.undo.length + 1);

  const undone = undoSession(thickened);
  assert.equal(validationOf(undone).boundaryEdges.length, 4);
});
