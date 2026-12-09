import assert from 'node:assert/strict';
import test from 'node:test';
import { boxCage } from '../src/app/primitives';
import { runOp, startSession, undoSession, validationOf } from '../src/subd/cageEdit';

test('runOp relax and planarize fair & flatten SubD cage vertices with undo support (#2404)', () => {
  const box = boxCage(30, 20, 16, 3, [0, 0, 0]);
  assert.equal(box.faces.length, 54);

  // Spike one interior top vertex (+Z) to simulate an uneven bump
  let maxZ = -Infinity;
  for (let v = 0; v < box.positions.length / 3; v++) maxZ = Math.max(maxZ, box.positions[3 * v + 2]);
  const topVerts: number[] = [];
  for (let v = 0; v < box.positions.length / 3; v++) {
    if (Math.abs(box.positions[3 * v + 2] - maxZ) < 1e-6) topVerts.push(v);
  }
  assert.ok(topVerts.length >= 16);
  const xs = topVerts.map(v => box.positions[3 * v]);
  const ys = topVerts.map(v => box.positions[3 * v + 1]);
  const midX = (Math.min(...xs) + Math.max(...xs)) / 2;
  const midY = (Math.min(...ys) + Math.max(...ys)) / 2;
  const centerTop = topVerts.find(v => Math.abs(box.positions[3 * v] - midX) < 6 && Math.abs(box.positions[3 * v + 1] - midY) < 4)!;
  assert.ok(centerTop !== undefined);

  const bumped = { ...box, positions: [...box.positions] };
  bumped.positions[3 * centerTop + 2] = maxZ + 8;

  // 1. Relax on selected spiked vertex pulls it back toward the surface
  let s = startSession(0, bumped);
  s = { ...s, mode: 'vertex', sel: { vertices: [centerTop], edges: [], faces: [] } };
  const sRelax = runOp(s, 'relax');
  assert.equal(validationOf(sRelax).valid, true);
  assert.ok(sRelax.cage.positions[3 * centerTop + 2] < maxZ + 5, `spiked vertex Z should decrease (got ${sRelax.cage.positions[3 * centerTop + 2]})`);
  const sUndone = undoSession(sRelax);
  assert.equal(sUndone.cage.positions[3 * centerTop + 2], maxZ + 8);

  // 2. Whole-cage Relax when nothing is selected works cleanly
  const sEmpty = startSession(0, bumped);
  const sWhole = runOp(sEmpty, 'relax');
  assert.equal(validationOf(sWhole).valid, true);
  assert.ok(sWhole.cage.positions[3 * centerTop + 2] < maxZ + 7);

  // 3. Planarize on all top vertices flattens the bump back to a flat plane
  const sTop = { ...sEmpty, mode: 'vertex' as const, sel: { vertices: topVerts, edges: [], faces: [] } };
  const sFlat = runOp(sTop, 'planarize');
  assert.equal(validationOf(sFlat).valid, true);
  const zs = topVerts.map(v => sFlat.cage.positions[3 * v + 2]);
  const span = Math.max(...zs) - Math.min(...zs);
  assert.ok(span < 1.5, `planarize should dramatically flatten the spiked top cap (z span ${span})`);

  // 4. Planarize refuses fewer than 4 vertices
  const sFew = { ...sEmpty, mode: 'vertex' as const, sel: { vertices: topVerts.slice(0, 3), edges: [], faces: [] } };
  assert.throws(() => runOp(sFew, 'planarize'), /at least 4 vertices/i);
});
