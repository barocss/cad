import assert from 'node:assert/strict';
import test from 'node:test';
import {
  bevelEdges,
  cageTopology,
  checkBrep,
  edgeLoop,
  insertEdgeLoop,
  subdBrep,
  validateCage,
} from '../dist/index.js';

function unitCubeCage(size = 20) {
  const s = size / 2;
  return {
    positions: [
      -s, -s, -s, s, -s, -s, s, s, -s, -s, s, -s,
      -s, -s, s, s, -s, s, s, s, s, -s, s, s,
    ],
    faces: [
      [0, 3, 2, 1], // -Z
      [4, 5, 6, 7], // +Z
      [0, 1, 5, 4], // -Y
      [2, 3, 7, 6], // +Y
      [0, 4, 7, 3], // -X
      [1, 2, 6, 5], // +X
    ],
  };
}

test('bevelEdges bevels a single edge on a cube (k=1, m=3) cleanly into a manifold cage', () => {
  const cube = unitCubeCage(20);
  const { cage, bevelFaces, cornerFaces } = bevelEdges(cube, [[4, 5]], 0.25);
  assert.equal(validateCage(cage).valid, true);
  assert.equal(bevelFaces.length, 1);
  assert.equal(cornerFaces.length, 0);
  assert.equal(cage.faces.length, 7);
  // Confirm Catmull-Clark B-rep builds cleanly
  const brep = subdBrep(cage);
  assert.ok(brep.faces.length > 0);
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
});

test('bevelEdges bevels a full closed edge loop (k=2) into a 100% pure-quad manifold cage', () => {
  // Insert a loop around the cube so we have valence-4 vertices along a closed ring
  const sub1 = insertEdgeLoop(unitCubeCage(20), 0, 4, 0.5).cage;
  const loop = edgeLoop(sub1, 8, 9);
  assert.equal(loop.length, 4, 'expected 4-edge closed equatorial loop');
  const { cage, bevelFaces, cornerFaces } = bevelEdges(sub1, loop, 0.25);
  const val = validateCage(cage);
  assert.equal(val.valid, true);
  assert.equal(val.ngons.length, 0, 'beveling a closed valence-4 edge loop must stay 100% pure quads');
  assert.equal(bevelFaces.length, 4);
  assert.equal(cornerFaces.length, 0);
});

test('bevelEdges bevels a single interior edge touching valence-4 vertices (k=1, m=4) cleanly', () => {
  const sub1 = insertEdgeLoop(unitCubeCage(20), 0, 4, 0.5).cage;
  const { cage, bevelFaces } = bevelEdges(sub1, [[8, 9]], 0.25);
  const val = validateCage(cage);
  assert.equal(val.valid, true, `expected valid manifold cage, got ${JSON.stringify(val)}`);
  assert.equal(bevelFaces.length, 1);
});

test('bevelEdges bevels all 12 cube edges (k=3 at all 8 corners) into exact 26-face chamfered polyhedron', () => {
  const cube = unitCubeCage(20);
  const allEdges = [...cageTopology(cube).edges.values()].map(e => [e.a, e.b]);
  assert.equal(allEdges.length, 12);
  const { cage, bevelFaces, cornerFaces } = bevelEdges(cube, allEdges, 0.2);
  const val = validateCage(cage);
  assert.equal(val.valid, true, `expected valid manifold cage, got ${JSON.stringify(val)}`);
  assert.equal(bevelFaces.length, 12);
  assert.equal(cornerFaces.length, 8);
  assert.equal(cage.faces.length, 26); // 6 original + 12 bevel quads + 8 corner tris
  assert.equal(cage.positions.length / 3, 24);
  const brep = subdBrep(cage);
  assert.ok(brep.faces.length > 0);
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
});

test('bevelEdges refuses invalid ratio', () => {
  const cube = unitCubeCage(20);
  assert.throws(() => bevelEdges(cube, [[4, 5]], 0), /ratio/);
  assert.throws(() => bevelEdges(cube, [[4, 5]], 0.5), /ratio/);
});
