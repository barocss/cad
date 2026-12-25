import assert from 'node:assert/strict';
import test from 'node:test';
import { edgeLoop } from '@barocss/cad';
import { boxCage } from '../src/app/primitives';
import { bevelCageSelection, startSession, undoSession, validationOf } from '../src/subd/cageEdit';

test('bevelCageSelection bevels a single edge and a full edge loop with undo support (#2338)', () => {
  const box = boxCage(40, 30, 20, 2, [0, 0, 0]);
  const s0 = startSession(0, box);

  // 1. Single edge bevel (corner m=3 at one end, valence-4 m=4 quad+tri cap at the other end, #5484)
  const firstFace = box.faces[0];
  const singleEdge: [number, number] = [firstFace[0], firstFace[1]];
  const sSingleSel = { ...s0, mode: 'edge' as const, sel: { vertices: [], edges: [singleEdge], faces: [] } };
  const sSingle = bevelCageSelection(sSingleSel, 0.25);
  assert.equal(validationOf(sSingle).valid, true);
  assert.equal(sSingle.cage.faces.length, box.faces.length + 4);
  assert.equal(undoSession(sSingle).cage.faces.length, box.faces.length);

  // 2. Closed valence-4 edge loop around the 2x2x2 subdivided box
  let loop: [number, number][] = [];
  for (const f of box.faces) {
    for (let i = 0; i < f.length; i++) {
      const candidate = edgeLoop(box, f[i], f[(i + 1) % f.length]);
      if (candidate.length >= 8) {
        loop = candidate;
        break;
      }
    }
    if (loop.length >= 8) break;
  }
  assert.ok(loop.length >= 8, `expected closed edge loop, got ${loop.length}`);
  const sSel = { ...s0, mode: 'edge' as const, sel: { vertices: [], edges: loop, faces: [] } };

  const sBeveled = bevelCageSelection(sSel, 0.25);
  assert.equal(validationOf(sBeveled).valid, true);
  assert.equal(sBeveled.cage.faces.length, box.faces.length + loop.length);
  assert.equal(sBeveled.undo.length, 1);

  // Undo restores exact original cage
  const sUndone = undoSession(sBeveled);
  assert.equal(sUndone.cage.faces.length, box.faces.length);

  // Invalid ratio refuses cleanly
  assert.throws(() => bevelCageSelection(sSel, 0), /ratio/);
  assert.throws(() => bevelCageSelection(sSel, 0.5), /ratio/);
});
