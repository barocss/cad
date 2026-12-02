import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import {
  checkBrep,
  evaluateCadPart,
  facetBrepFromTriangles,
  outputOf,
  readObj,
} from '../dist/index.js';
import {
  beginStrictLensKey,
  brepSurfaceDigest,
  clearBrepCheckCache,
  curveDigest,
  endStrictLensKey,
  feedStrictLensNeighbor,
  getCachedStrictFace,
  strictFaceKey,
} from '../dist/brep/brep-check-cache.js';

const BOX_OBJ = `v 0 0 0
v 20 0 0
v 20 10 0
v 0 10 0
v 0 0 5
v 20 0 5
v 20 10 5
v 0 10 5
f 1 4 3 2
f 5 6 7 8
f 1 2 6 5
f 2 3 7 6
f 3 4 8 7
f 4 1 5 8
`;

function sphere(r, n, m) {
  const P = [0, 0, -r], I = [];
  for (let j = 1; j < m; j++) {
    const phi = -Math.PI / 2 + Math.PI * j / m;
    for (let i = 0; i < n; i++) {
      const th = 2 * Math.PI * i / n;
      P.push(r * Math.cos(phi) * Math.cos(th), r * Math.cos(phi) * Math.sin(th), r * Math.sin(phi));
    }
  }
  P.push(0, 0, r);
  const top = P.length / 3 - 1, at = (j, i) => 1 + (j - 1) * n + (i % n);
  for (let i = 0; i < n; i++) I.push(0, at(1, i + 1), at(1, i));
  for (let j = 1; j < m - 1; j++) {
    for (let i = 0; i < n; i++) I.push(at(j, i), at(j, i + 1), at(j + 1, i + 1), at(j, i), at(j + 1, i + 1), at(j + 1, i));
  }
  for (let i = 0; i < n; i++) I.push(at(m - 1, i), at(m - 1, i + 1), top);
  return { positions: P, indices: I };
}

function findTopFacetFace(brep) {
  const face = brep.faces.find(f => f.surface.kind === 'facets' && f.surface.bounds[2] === 5 && f.surface.bounds[5] === 5);
  assert.ok(face, 'expected Z=5 facet face');
  return face;
}

function strictKeyForFace(brep, face) {
  const loops = new Map(brep.loops.map(l => [l.id, l]));
  const coedges = new Map(brep.coedges.map(c => [c.id, c]));
  const edges = new Map(brep.edges.map(e => [e.id, e]));
  const vertices = new Map(brep.vertices.map(v => [v.id, v]));
  return strictFaceKey(face, brepSurfaceDigest(face.surface), loops, coedges, edges, vertices, curveDigest);
}

test('warm strict checkBrep immediately rejects shifted Z=5 facet face + bounds on first call (#1264)', () => {
  const { positions, indices } = readObj(BOX_OBJ);

  clearBrepCheckCache();
  const coldValidSource = facetBrepFromTriangles(positions, indices, { id: 'box' });
  const coldValid = checkBrep(coldValidSource, { strict: true });
  assert.equal(coldValid.valid, true, coldValid.issues.join('; '));
  assert.deepEqual(coldValid.issues, []);

  clearBrepCheckCache();
  const warm = facetBrepFromTriangles(positions, indices, { id: 'box' });
  const warmReport = checkBrep(warm, { strict: true });
  assert.deepStrictEqual(warmReport, coldValid);

  // Fresh structuredClone of an unchanged valid box hits cache and stays valid.
  const validClone = structuredClone(warm);
  assert.ok(getCachedStrictFace(strictKeyForFace(validClone, findTopFacetFace(validClone))) !== undefined);
  assert.deepStrictEqual(checkBrep(validClone, { strict: true }), coldValid);

  // Fresh structuredClone with Z=5 facet patch vertices and bounds shifted +0.25 mm in X.
  const bad = structuredClone(warm);
  const top = findTopFacetFace(bad);
  for (let i = 0; i < top.surface.positions.length; i += 3) top.surface.positions[i] += 0.25;
  top.surface.bounds[0] += 0.25;
  top.surface.bounds[3] += 0.25;

  const firstCall = checkBrep(bad, { strict: true });
  const secondCall = checkBrep(bad, { strict: true });

  clearBrepCheckCache();
  const coldBad = checkBrep(structuredClone(bad), { strict: true });

  assert.equal(firstCall.valid, false);
  assert.ok(firstCall.issues.some(i => i.includes('leaves the facets')), `unexpected issues: ${firstCall.issues.join('; ')}`);
  assert.deepStrictEqual(firstCall, secondCall);
  assert.deepStrictEqual(firstCall, coldBad);
});

test('warm strict checkBrep rejects shifted facet positions without changing bounds', () => {
  const { positions, indices } = readObj(BOX_OBJ);

  clearBrepCheckCache();
  const warm = facetBrepFromTriangles(positions, indices, { id: 'box' });
  assert.equal(checkBrep(warm, { strict: true }).valid, true);

  // Case 1: shift all Z=5 vertices in X without touching bounds.
  const shiftedAll = structuredClone(warm);
  const topAll = findTopFacetFace(shiftedAll);
  for (let i = 0; i < topAll.surface.positions.length; i += 3) topAll.surface.positions[i] += 0.25;

  const firstAll = checkBrep(shiftedAll, { strict: true });
  const secondAll = checkBrep(shiftedAll, { strict: true });
  clearBrepCheckCache();
  const coldAll = checkBrep(structuredClone(shiftedAll), { strict: true });

  assert.equal(firstAll.valid, false);
  assert.ok(firstAll.issues.some(i => i.includes('leaves the facets')));
  assert.deepStrictEqual(firstAll, secondAll);
  assert.deepStrictEqual(firstAll, coldAll);

  // Case 2: shift only one corner vertex inward so the true bounding box is naturally unchanged.
  clearBrepCheckCache();
  assert.equal(checkBrep(warm, { strict: true }).valid, true);
  const shiftedCorner = structuredClone(warm);
  const topCorner = findTopFacetFace(shiftedCorner);
  const pos = topCorner.surface.positions;
  let moved = false;
  for (let i = 0; i < pos.length; i += 3) {
    if (pos[i] === 20 && pos[i + 1] === 10 && pos[i + 2] === 5) {
      pos[i] -= 0.25;
      moved = true;
    }
  }
  assert.ok(moved, 'expected corner (20, 10, 5) in Z=5 patch');

  const firstCorner = checkBrep(shiftedCorner, { strict: true });
  const secondCorner = checkBrep(shiftedCorner, { strict: true });
  clearBrepCheckCache();
  const coldCorner = checkBrep(structuredClone(shiftedCorner), { strict: true });

  assert.equal(firstCorner.valid, false);
  assert.ok(firstCorner.issues.some(i => i.includes('leaves the facets')));
  assert.deepStrictEqual(firstCorner, secondCorner);
  assert.deepStrictEqual(firstCorner, coldCorner);
});

test('facet indices changes invalidate brepSurfaceDigest and strict checkBrep on first call', () => {
  const { positions, indices } = readObj(BOX_OBJ);

  clearBrepCheckCache();
  const warm = facetBrepFromTriangles(positions, indices, { id: 'box' });
  assert.equal(checkBrep(warm, { strict: true }).valid, true);
  const warmTop = findTopFacetFace(warm);
  const warmDigest = brepSurfaceDigest(warmTop.surface);

  // Valid alternate diagonal triangulation of the same Z=5 quad: same positions and bounds, different indices.
  const altTri = structuredClone(warm);
  const altTop = findTopFacetFace(altTri);
  altTop.surface.indices.set([0, 1, 3, 1, 2, 3]);
  assert.notEqual(brepSurfaceDigest(altTop.surface), warmDigest);
  assert.equal(getCachedStrictFace(strictKeyForFace(altTri, altTop)), undefined);
  const altFirst = checkBrep(altTri, { strict: true });
  assert.equal(altFirst.valid, true, altFirst.issues.join('; '));
  clearBrepCheckCache();
  assert.deepStrictEqual(altFirst, checkBrep(structuredClone(altTri), { strict: true }));

  // Re-warm with original box, then change Z=5 indices to flipped winding without touching positions or bounds.
  clearBrepCheckCache();
  assert.equal(checkBrep(warm, { strict: true }).valid, true);
  const flipped = structuredClone(warm);
  const flippedTop = findTopFacetFace(flipped);
  flippedTop.surface.indices.set([0, 2, 1, 0, 3, 2]);
  assert.notEqual(brepSurfaceDigest(flippedTop.surface), warmDigest);

  const flippedFirst = checkBrep(flipped, { strict: true });
  const flippedSecond = checkBrep(flipped, { strict: true });
  clearBrepCheckCache();
  const flippedCold = checkBrep(structuredClone(flipped), { strict: true });

  assert.equal(flippedFirst.valid, false);
  assert.ok(flippedFirst.issues.some(i => i.includes('boundary does not run round its facets')));
  assert.deepStrictEqual(flippedFirst, flippedSecond);
  assert.deepStrictEqual(flippedFirst, flippedCold);

  // Duplicate/degenerate index change also produces a distinct digest & strict key on fresh arrays,
  // and mismatched area/out-of-range indices fail on the very first call.
  const dup = structuredClone(warm);
  const dupTop = findTopFacetFace(dup);
  dupTop.surface.indices.set([0, 1, 2, 0, 1, 2]);
  assert.notEqual(brepSurfaceDigest(dupTop.surface), warmDigest);
  assert.equal(getCachedStrictFace(strictKeyForFace(dup, dupTop)), undefined);

  const mismatchedArea = structuredClone(warm);
  const mismatchedTop = findTopFacetFace(mismatchedArea);
  mismatchedTop.surface.indices.set([0, 1, 2, 0, 3, 2]);
  assert.notEqual(brepSurfaceDigest(mismatchedTop.surface), warmDigest);
  const mismatchedFirst = checkBrep(mismatchedArea, { strict: true });
  const mismatchedSecond = checkBrep(mismatchedArea, { strict: true });
  clearBrepCheckCache();
  const mismatchedCold = checkBrep(structuredClone(mismatchedArea), { strict: true });
  assert.equal(mismatchedFirst.valid, false);
  assert.ok(mismatchedFirst.issues.some(i => i.includes('boundary does not run round its facets')));
  assert.deepStrictEqual(mismatchedFirst, mismatchedSecond);
  assert.deepStrictEqual(mismatchedFirst, mismatchedCold);
});

test('mixed facet + NURBS bodies and nested lens/surface digests never clobber outer hashers', () => {
  const { positions, indices } = readObj(BOX_OBJ);
  const mixed = outputOf(evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'm', kind: 'mesh', positions, indices, representation: 'facets' },
      { id: 'h', kind: 'hole', target: 'm', center: [10, 5], radius: 2 },
    ],
  }), 'h').brep;

  clearBrepCheckCache();
  const warmReport = checkBrep(mixed, { strict: true });
  assert.equal(warmReport.valid, true, warmReport.issues.join('; '));

  // Shift a facet face in the mixed body.
  const badFacet = structuredClone(mixed);
  const facetFace = badFacet.faces.find(f => f.surface.kind === 'facets');
  assert.ok(facetFace);
  for (let i = 0; i < facetFace.surface.positions.length; i += 3) facetFace.surface.positions[i] += 0.25;
  facetFace.surface.bounds[0] += 0.25;
  facetFace.surface.bounds[3] += 0.25;
  const badFacet1 = checkBrep(badFacet, { strict: true });
  const badFacet2 = checkBrep(badFacet, { strict: true });
  clearBrepCheckCache();
  const badFacetCold = checkBrep(structuredClone(badFacet), { strict: true });
  assert.equal(badFacet1.valid, false);
  assert.ok(badFacet1.issues.some(i => i.includes('leaves the facets')));
  assert.deepStrictEqual(badFacet1, badFacet2);
  assert.deepStrictEqual(badFacet1, badFacetCold);

  // Re-warm and shift a NURBS surface control point in the mixed body.
  clearBrepCheckCache();
  assert.equal(checkBrep(mixed, { strict: true }).valid, true);
  const badNurbs = structuredClone(mixed);
  const nurbsFace = badNurbs.faces.find(f => f.surface.kind === 'surface');
  assert.ok(nurbsFace);
  nurbsFace.surface.controlPoints[0][0][0] += 0.25;
  const badNurbs1 = checkBrep(badNurbs, { strict: true });
  const badNurbs2 = checkBrep(badNurbs, { strict: true });
  clearBrepCheckCache();
  const badNurbsCold = checkBrep(structuredClone(badNurbs), { strict: true });
  assert.equal(badNurbs1.valid, false);
  assert.deepStrictEqual(badNurbs1, badNurbs2);
  assert.deepStrictEqual(badNurbs1, badNurbsCold);

  // NURBS surface digests distinguish weights/knots/degree and do not clobber nested lens key building.
  const baseSurf = structuredClone(nurbsFace.surface);
  const weightSurf = structuredClone(baseSurf);
  weightSurf.weights[0][0] += 0.5;
  assert.notEqual(brepSurfaceDigest(weightSurf), brepSurfaceDigest(baseSurf));

  clearBrepCheckCache();
  const facetA = structuredClone(facetFace.surface);
  const facetB = structuredClone(facetFace.surface);
  facetB.positions[0] += 0.5;
  beginStrictLensKey(brepSurfaceDigest(baseSurf), 'forward', 'c1', 'c2');
  feedStrictLensNeighbor(brepSurfaceDigest(facetA));
  feedStrictLensNeighbor(null);
  const lensKeyA = endStrictLensKey();

  beginStrictLensKey(brepSurfaceDigest(baseSurf), 'forward', 'c1', 'c2');
  feedStrictLensNeighbor(brepSurfaceDigest(facetB));
  feedStrictLensNeighbor(null);
  const lensKeyB = endStrictLensKey();
  assert.notEqual(lensKeyA, lensKeyB);
});

test('unchanged valid facet bodies preserve cache hits and incremental speedup', () => {
  const { positions, indices } = readObj(BOX_OBJ);
  const box = facetBrepFromTriangles(positions, indices, { id: 'box' });
  clearBrepCheckCache();
  const boxFirst = checkBrep(box, { strict: true });
  assert.equal(boxFirst.valid, true);
  for (const face of box.faces) {
    assert.ok(getCachedStrictFace(strictKeyForFace(box, face)) !== undefined);
  }
  assert.deepStrictEqual(checkBrep(box, { strict: true }), boxFirst);
  assert.deepStrictEqual(checkBrep(structuredClone(box), { strict: true }), boxFirst);

  const s = sphere(10, 64, 32);
  const sb = facetBrepFromTriangles(s.positions, s.indices, { id: 's' });
  for (let i = 0; i < 3; i++) {
    clearBrepCheckCache();
    checkBrep(sb, { strict: true });
  }
  const tCold0 = performance.now();
  for (let i = 0; i < 20; i++) {
    clearBrepCheckCache();
    checkBrep(sb, { strict: true });
  }
  const coldMs = performance.now() - tCold0;

  clearBrepCheckCache();
  const coldReport = checkBrep(sb, { strict: true });
  const tWarm0 = performance.now();
  let warmReport;
  for (let i = 0; i < 20; i++) warmReport = checkBrep(sb, { strict: true });
  const warmMs = performance.now() - tWarm0;

  assert.equal(coldReport.valid, true);
  assert.deepStrictEqual(warmReport, coldReport);
  assert.ok(warmMs < coldMs * 0.65, `Expected warm facet checkBrep (${warmMs.toFixed(1)}ms) < 65% of cold (${coldMs.toFixed(1)}ms)`);
});
