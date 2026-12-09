import assert from 'node:assert/strict';
import test from 'node:test';
import { boxCage } from '../src/app/primitives';
import { runOp, setCreaseWeight, startSession, undoSession, validationOf } from '../src/subd/cageEdit';

test('runOp subdivide refines SubD cage 4x, preserves creases & weighted creases, supports undo, and enforces 2048-face cap (#2374)', () => {
  const box = boxCage(30, 20, 16, 1, [0, 0, 0]);
  assert.equal(box.faces.length, 6);
  let s = startSession(0, box);

  // Add a sharp crease on edge 0-1 and a 75% semi-sharp crease on another edge
  const f0 = box.faces[0];
  s = { ...s, mode: 'edge', sel: { vertices: [], edges: [[f0[0], f0[1]]], faces: [] } };
  s = runOp(s, 'crease');
  s = { ...s, mode: 'edge', sel: { vertices: [], edges: [[f0[2], f0[3]]], faces: [] } };
  s = setCreaseWeight(s, 75);

  // 1st Subdivide: 6 -> 24 quads
  const s1 = runOp(s, 'subdivide');
  assert.equal(validationOf(s1).valid, true);
  assert.equal(s1.cage.faces.length, 24);
  assert.ok((s1.cage.creases?.length ?? 0) >= 2, 'sharp crease edge should split into 2 sharp child edges');
  assert.ok((s1.cage.weightedCreases?.length ?? 0) >= 2, '75% semi-sharp crease should survive 1 subdivision step');

  // Undo restores exact 6-face cage
  const undone = undoSession(s1);
  assert.equal(undone.cage.faces.length, 6);

  // Subdivide repeatedly up to cap: 24 -> 96 -> 384 -> 1536 -> next (6144 > 2048) refuses cleanly
  const s2 = runOp(s1, 'subdivide');
  assert.equal(s2.cage.faces.length, 96);
  const s3 = runOp(s2, 'subdivide');
  assert.equal(s3.cage.faces.length, 384);
  const s4 = runOp(s3, 'subdivide');
  assert.equal(s4.cage.faces.length, 1536);
  assert.throws(() => runOp(s4, 'subdivide'), /exceed 2048 faces/);
});
