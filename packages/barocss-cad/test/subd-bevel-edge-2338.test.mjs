import assert from 'node:assert/strict';
import test from 'node:test';
import {
  bevelEdges,
  brepMassProperties,
  cageTopology,
  checkBrep,
  edgeLoop,
  insertEdgeLoop,
  subdBrep,
  validateCage,
} from '../dist/index.js';
import { buildSubd } from '../dist/features/subd.js';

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

test('bevelEdges refuses invalid or non-finite ratios', () => {
  const cube = unitCubeCage(20);
  for (const bad of [0, 0.5, -0.1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(() => bevelEdges(cube, [[4, 5]], bad), /ratio/);
  }
});

function boxCageGrid(w, d, h, n) {
  const at = new Map(), positions = [], faces = [];
  const vertex = (p) => {
    const key = p.join(',');
    let i = at.get(key);
    if (i === undefined) {
      i = positions.length / 3;
      at.set(key, i);
      positions.push(-w / 2 + (p[0] * w) / n, -d / 2 + (p[1] * d) / n, (p[2] * h) / n);
    }
    return i;
  };
  for (const a of [0, 1, 2]) for (const s of [0, n]) {
    const [b, c] = s ? [(a + 1) % 3, (a + 2) % 3] : [(a + 2) % 3, (a + 1) % 3];
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const p = (u, v) => { const q = [0, 0, 0]; q[a] = s; q[b] = u; q[c] = v; return vertex(q); };
      faces.push([p(i, j), p(i + 1, j), p(i + 1, j + 1), p(i, j + 1)]);
    }
  }
  return { positions, faces };
}

test('bevelEdges on 54-quad SubD box single top-front ridge edge produces pure quad bevel strip, 0 n-gons (>=5), 0 self-intersections, and strict-valid B-Rep (#5484)', () => {
  const box = boxCageGrid(30, 20, 16, 3);
  assert.equal(box.faces.length, 54);
  const topo = cageTopology(box);
  const topFrontEdges = [...topo.edges.values()].filter(e =>
    Math.abs(box.positions[3 * e.a + 2] - 16) < 1e-6 &&
    Math.abs(box.positions[3 * e.b + 2] - 16) < 1e-6 &&
    Math.abs(box.positions[3 * e.a + 1] + 10) < 1e-6 &&
    Math.abs(box.positions[3 * e.b + 1] + 10) < 1e-6,
  );
  assert.equal(topFrontEdges.length, 3);

  // Middle top-front ridge edge (valence-4 at both endpoints): 0 faces of degree >= 5, pure quad bevel strip
  const midEdge = topFrontEdges.find(e => topo.neighbours[e.a].length === 4 && topo.neighbours[e.b].length === 4);
  assert.ok(midEdge, 'expected middle valence-4 top-front edge');
  const { cage, bevelFaces, cornerFaces } = bevelEdges(box, [[midEdge.a, midEdge.b]], 0.25);
  const val = validateCage(cage);
  assert.equal(val.valid, true, `expected valid manifold cage, got ${JSON.stringify(val)}`);
  assert.equal(bevelFaces.length, 1);
  assert.equal(cage.faces[bevelFaces[0]].length, 4, 'bevel strip must be a pure quad (4 vertices)');
  assert.equal(cornerFaces.length, 2, 'two valence-4 open ends must close with clean triangle caps');
  const highDegreeNgons = cage.faces.filter(f => f.length >= 5);
  assert.equal(highDegreeNgons.length, 0, `expected 0 faces with >= 5 vertices, got ${highDegreeNgons.map(f => f.length)}`);

  const build = buildSubd(cage, { rejectSelfIntersection: true });
  assert.equal(build.selfIntersections, 0);
  assert.equal(build.warnings.length, 0);
  const chk = checkBrep(build.brep, { strict: true });
  assert.equal(chk.valid, true, `strict B-Rep check failed: ${chk.issues.join('; ')}`);
  const vol = brepMassProperties(build.brep, 1).volume;
  assert.ok(vol > 8400 && vol < 8750, `expected beveled SubD box volume near 8600 mm^3, got ${vol}`);
});
