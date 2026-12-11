import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  startSession,
  select,
  setCreaseWeight,
  selectedCageEdges,
  runOp,
  previewTriangles,
  mirrorStudioCage,
  creasePercentToSharpness,
  sharpnessToCreasePercent,
} from '../src/subd/cageEdit';
import { emptyDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import type { StudioDoc } from '../src/doc/types';

function makeBoxCage(w: number, d: number, h: number) {
  return {
    positions: [
      0, 0, 0, w, 0, 0, w, d, 0, 0, d, 0,
      0, 0, h, w, 0, h, w, d, h, 0, d, h,
    ],
    faces: [
      [0, 3, 2, 1], [4, 5, 6, 7],
      [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7],
    ],
  };
}

test('SubD weighted semi-sharp creases round-trip percent, edit session, undo/redo, mirror, and exact B-rep evaluation (#2299)', () => {
  assert.equal(creasePercentToSharpness(0), 0);
  assert.equal(creasePercentToSharpness(50), 1);
  assert.equal(creasePercentToSharpness(100), Infinity);
  assert.equal(sharpnessToCreasePercent(0), 0);
  assert.equal(sharpnessToCreasePercent(1), 50);
  assert.equal(sharpnessToCreasePercent(Infinity), 100);

  const cage = makeBoxCage(20, 20, 20);
  let s = startSession(0, cage);
  s = { ...s, mode: 'edge' };
  // Select top ring edges of the box cage (vertices 4,5,6,7)
  s = select(s, { kind: 'edge', a: 4, b: 5 }, false);
  s = select(s, { kind: 'edge', a: 5, b: 6 }, true);
  s = select(s, { kind: 'edge', a: 6, b: 7 }, true);
  s = select(s, { kind: 'edge', a: 7, b: 4 }, true);

  // Set 50% semi-sharp crease weight
  const semi = setCreaseWeight(s, 50);
  assert.equal(semi.undo.length, 1);
  assert.equal(semi.cage.creases, undefined);
  assert.equal(semi.cage.weightedCreases?.length, 4);
  const edges50 = selectedCageEdges(semi);
  assert.equal(edges50.length, 4);
  assert.ok(edges50.every(e => !e.sharp && e.weight === 50));

  // No-op when setting same weight again
  assert.equal(setCreaseWeight(semi, 50), semi);

  // Smooth preview triangles work with weightedCreases
  const preview = previewTriangles(semi.cage, true);
  assert.ok(preview.positions.length > 0 && preview.indices.length > 0);

  // Evaluate in StudioDoc and verify progressive volume: smooth < 50% semi-sharp < 100% sharp
  const evalCage = (c: typeof semi.cage) => {
    const doc: StudioDoc = {
      ...emptyDoc(),
      nodes: [{ kind: 'subd', name: 'Box', cage: c }],
    };
    const ev = evaluateDoc(doc, 0);
    assert.equal(ev.ok, true);
    assert.equal(ev.bodies.length, 1);
    return ev.bodies[0].volume!;
  };

  const volSmooth = evalCage(s.cage);
  const volSemi = evalCage(semi.cage);
  const fullSharp = setCreaseWeight(semi, 100);
  assert.equal(fullSharp.cage.weightedCreases, undefined);
  assert.equal(fullSharp.cage.creases?.length, 4);
  const volSharp = evalCage(fullSharp.cage);

  assert.ok(volSemi > volSmooth + 50, `Expected semi (${volSemi}) > smooth (${volSmooth})`);
  assert.ok(volSharp > volSemi + 20, `Expected sharp (${volSharp}) > semi (${volSemi})`);

  // Setting 0% (or uncrease) clears both binary and weighted creases
  const cleared = setCreaseWeight(semi, 0);
  assert.equal(cleared.cage.creases, undefined);
  assert.equal(cleared.cage.weightedCreases, undefined);

  const clearedByOp = runOp(semi, 'uncrease');
  assert.equal(clearedByOp.cage.weightedCreases, undefined);

  // Mirroring preserves weighted creases across symmetry plane
  const half = {
    positions: [0, -10, -10, 10, -10, -10, 10, 10, -10, 0, 10, -10, 0, -10, 10, 10, -10, 10, 10, 10, 10, 0, 10, 10],
    faces: [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6]],
    weightedCreases: [{ edge: [5, 6] as [number, number], sharpness: 1.0 }],
  };
  const mirrored = mirrorStudioCage(half, 'x');
  assert.equal(mirrored.weightedCreases?.length, 2);
});
