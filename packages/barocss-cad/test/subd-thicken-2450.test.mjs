import test from 'node:test';
import assert from 'node:assert/strict';
import {
  subdBrep,
  brepMassProperties,
  deleteFaces,
  mirrorCage,
  thickenCage,
  validateCage,
} from '../dist/index.js';

function openBoxCage(size = 20) {
  const h = size / 2;
  const positions = [
    -h, -h, 0,
     h, -h, 0,
     h,  h, 0,
    -h,  h, 0,
    -h, -h, size,
     h, -h, size,
     h,  h, size,
    -h,  h, size,
  ];
  // 6 faces of a box, then remove top face (index 1) -> 5-face open tray
  const box = {
    positions,
    faces: [
      [0, 3, 2, 1], // bottom (-Z)
      [4, 5, 6, 7], // top (+Z) -> deleted
      [0, 1, 5, 4], // front (-Y)
      [1, 2, 6, 5], // right (+X)
      [2, 3, 7, 6], // back (+Y)
      [3, 0, 4, 7], // left (-X)
    ],
  };
  return deleteFaces(box, [1]);
}

test('thickenCage turns an open 5-face SubD tray into a closed watertight solid (outward, inward, symmetric)', () => {
  const open = openBoxCage(20);
  const openVal = validateCage(open);
  assert.equal(openVal.valid, true);
  assert.equal(openVal.boundaryEdges.length, 4);

  for (const direction of ['outward', 'inward', 'symmetric']) {
    const res = thickenCage(open, 2, { direction, creaseRim: direction === 'outward' });
    assert.equal(res.outerFaceCount, 5);
    assert.equal(res.innerFaceCount, 5);
    assert.equal(res.rimFaceCount, 4);
    assert.equal(res.cage.faces.length, 14);
    if (direction === 'outward') {
      assert.equal((res.cage.creases ?? []).length, 8);
    }

    const val = validateCage(res.cage);
    assert.equal(val.valid, true, `${direction}: expected valid manifold cage`);
    assert.equal(val.boundaryEdges.length, 0, `${direction}: expected 0 open boundary edges`);
    assert.equal(val.nonManifoldEdges.length, 0);
    assert.equal(val.nonManifoldVertices.length, 0);

    const built = subdBrep(res.cage, { id: `thicken_${direction}` });
    assert.ok(built.bodies.some(b => b.kind === 'solid'), `${direction}: expected closed solid B-rep`);
    const mp = brepMassProperties(built, 1);
    assert.ok(mp.volume > 100, `${direction}: expected substantial positive volume, got ${mp.volume}`);
  }
});

test('thickenCage preserves existing creases on both shells and works with mirror pinAxis', () => {
  const open = openBoxCage(20);
  const creased = { ...open, creases: [[0, 1]] };
  const res = thickenCage(creased, 1.5, { direction: 'inward', creaseRim: false });
  assert.equal((res.cage.creases ?? []).length, 2);

  // Open half-quad sheet on X >= 0 with mirror seam on X = 0
  const halfSheet = {
    positions: [
      0, -10, 0,
      10, -10, 0,
      10, 10, 0,
      0, 10, 0,
    ],
    faces: [[0, 1, 2, 3]],
  };
  const tol = 1e-6;
  const onX = (v) => Math.abs(halfSheet.positions[3 * v]) <= tol;
  const halfThick = thickenCage(halfSheet, 2, {
    direction: 'symmetric',
    pinAxis: { axis: 0, tolerance: tol },
    noWall: (a, b) => onX(a) && onX(b),
  });
  assert.equal(halfThick.rimFaceCount, 3);
  const full = mirrorCage(halfThick.cage, 'x');
  const fullVal = validateCage(full);
  assert.equal(fullVal.valid, true);
  assert.equal(fullVal.boundaryEdges.length, 0);
});

test('thickenCage refuses closed cages and invalid thicknesses cleanly', () => {
  const closedBox = {
    positions: [
      0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0,
      0, 0, 10, 10, 0, 10, 10, 10, 10, 0, 10, 10,
    ],
    faces: [
      [0, 3, 2, 1], [4, 5, 6, 7],
      [0, 1, 5, 4], [1, 2, 6, 5],
      [2, 3, 7, 6], [3, 0, 4, 7],
    ],
  };
  assert.throws(() => thickenCage(closedBox, 2), /open SubD shell/i);
  const open = openBoxCage(20);
  assert.throws(() => thickenCage(open, 0), /thickness/i);
  assert.throws(() => thickenCage(open, -3), /thickness/i);
});
