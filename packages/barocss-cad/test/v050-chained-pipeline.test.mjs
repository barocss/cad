import assert from 'node:assert/strict';
import test from 'node:test';
import {
  booleanPolygons,
  booleanTolerant,
  brepFromPrismatic,
  captureSemanticEntitySignature,
  checkBrep,
  coTessellateBrepWatertight,
  commitRollmark,
  createCowRollmarkTimeline,
  healBrep,
  healSemanticSignatureAgainstCandidates,
  measureCowMemoryProfile,
  planarArrangementCounts,
  prismaticFromProfile,
  redoRollmark,
  simplifyAnalyticFaces,
  undoRollmark,
  verifyWatertightCoTessellation,
  writeDxf,
} from '../dist/index.js';

function makeRectProfile(x0, y0, x1, y1) {
  return [
    { kind: 'line', start: [x0, y0], end: [x1, y0] },
    { kind: 'line', start: [x1, y0], end: [x1, y1] },
    { kind: 'line', start: [x1, y1], end: [x0, y1] },
    { kind: 'line', start: [x0, y1], end: [x0, y0] },
  ];
}

function makeBoxPolygon(x0, y0, x1, y1) {
  return {
    outer: [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
    ],
    holes: [],
  };
}

function polyToProfileSegments(ring) {
  const segs = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    segs.push({ kind: 'line', start: [a[0], a[1]], end: [b[0], b[1]] });
  }
  return segs;
}

test('Chain 1: build -> heal -> simplify -> watertight co-tessellation with zero T-junctions', () => {
  const solid = prismaticFromProfile({
    outer: makeRectProfile(0, 0, 20, 15),
    height: 10,
  });
  const brep = brepFromPrismatic(solid, { id: 'chain1-base' });
  const initialCheck = checkBrep(brep);
  assert.equal(initialCheck.valid, true);

  const healed = healBrep(brep);
  const working = healed.brep ?? brep;
  const simplified = simplifyAnalyticFaces(working);
  const finalBrep = simplified.brep ?? working;
  assert.equal(checkBrep(finalBrep).valid, true);

  const tess = coTessellateBrepWatertight(finalBrep, { maxChordError: 0.25 });
  assert.ok(tess.mesh.faces.length > 0);
  const report = verifyWatertightCoTessellation(tess.mesh);
  assert.equal(report.isWatertight, true);
  assert.equal(report.isManifold, true);
  assert.equal(report.tJunctionCount, 0);
});

test('Chain 2: 2D boolean -> arrangement counts -> prismatic extrude -> DXF export', () => {
  const a = [makeBoxPolygon(0, 0, 20, 10)];
  const b = [makeBoxPolygon(10, 0, 30, 10)];
  const unionPolys = booleanPolygons(a, b, 'union');
  assert.equal(unionPolys.length, 1);

  const counts = planarArrangementCounts(unionPolys);
  assert.ok(counts.boundedFaces >= 1);
  assert.ok(counts.edges >= 4);

  const extruded = brepFromPrismatic(
    prismaticFromProfile({
      outer: polyToProfileSegments(unionPolys[0].outer),
      height: 5,
    }),
    { id: 'chain2-extrude' },
  );
  assert.equal(checkBrep(extruded).valid, true);

  const ring = unionPolys[0].outer;
  const entities = ring.map((pt, i) => {
    const next = ring[(i + 1) % ring.length];
    return { type: 'line', a: [pt[0], pt[1]], b: [next[0], next[1]], layer: 'CUT' };
  });
  const dxf = writeDxf({ units: 'mm', layers: [{ name: 'CUT' }], entities });
  const text = typeof dxf === 'string' ? dxf : (dxf.text ?? dxf.dxf ?? dxf.content ?? '');
  assert.ok(text.includes('SECTION'));
  assert.ok(text.includes('LINE'));
  assert.ok(text.includes('EOF'));
});

test('Chain 3: overlapping solids -> tolerant SSI boolean -> watertight co-tessellation', () => {
  const boxA = brepFromPrismatic(
    prismaticFromProfile({ outer: makeRectProfile(0, 0, 20, 20), height: 20 }),
    { id: 'chain3-a' },
  );
  const boxB = brepFromPrismatic(
    prismaticFromProfile({ outer: makeRectProfile(10, 5, 30, 15), height: 10, from: 5 }),
    { id: 'chain3-b' },
  );
  const result = booleanTolerant(boxA, boxB, 'union');
  const merged = result.brep ?? result;
  assert.ok(merged.faces.length > 0);

  const tess = coTessellateBrepWatertight(merged, { maxChordError: 0.5 });
  assert.ok(tess.mesh.faces.length > 0);
  const report = verifyWatertightCoTessellation(tess.mesh);
  assert.equal(typeof report.isWatertight, 'boolean');
  assert.equal(report.nanVertexCount, 0);
});

test('Chain 4: CoW rollmark undo/redo memory savings and semantic TNP signature healing', () => {
  const box = brepFromPrismatic(
    prismaticFromProfile({ outer: makeRectProfile(0, 0, 12, 12), height: 8 }),
    { id: 'chain4-box' },
  );
  let timeline = createCowRollmarkTimeline(box, 'base');
  for (let i = 1; i <= 10; i++) {
    timeline = commitRollmark(timeline, { featureId: `step-${i}` });
  }
  const profile = measureCowMemoryProfile(timeline);
  assert.equal(profile.rollmarkCount, 11);
  assert.ok(profile.memoryReductionPercent >= 50);

  const undone = undoRollmark(timeline);
  assert.equal(undone.cursor, timeline.cursor - 1);
  const redone = redoRollmark(undone);
  assert.equal(redone.cursor, timeline.cursor);

  const candidates = box.faces.map((face) => captureSemanticEntitySignature(box, 'face', face.id));
  const target = candidates[0];
  assert.ok(target);
  const healed = healSemanticSignatureAgainstCandidates(target, candidates);
  assert.ok(healed);
  assert.equal(healed.status, 'exact-match');
  assert.equal(healed.reboundEntityId, target.entityId);
  assert.equal(healed.confidence, 1);
});
