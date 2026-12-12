import test from 'node:test';
import assert from 'node:assert/strict';

import {
  booleanAnalytic,
  brepFromPrismatic,
  evaluateCadPart,
  prismaticFromProfile,
  revolveProfile,
  transformBrep,
  discretizeBrepEdgesFirst,
  constrainedDelaunayUVTriangulation,
  coTessellateBrepWatertight,
  verifyWatertightCoTessellation,
} from '../dist/index.js';

function makeBox(id, x0, y0, z0, x1, y1, z1) {
  const prism = prismaticFromProfile({
    outer: [
      { kind: 'line', start: [x0, y0] },
      { kind: 'line', start: [x1, y0] },
      { kind: 'line', start: [x1, y1] },
      { kind: 'line', start: [x0, y1] },
    ],
    from: z0,
    height: z1 - z0,
    tag: id,
  });
  return brepFromPrismatic(prism, { id });
}

function makeCylinder(id, radius, height, from = 0) {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: `${id}_sk`, kind: 'sketch', profile: 'circle', center: [0, 0], radius },
      { id, kind: 'extrude', sketch: `${id}_sk`, height, from },
    ],
  }).outputs[0].brep;
}

function makeSphere(id, radius) {
  const raw = revolveProfile({
    id,
    profile: [
      { kind: 'line', start: [0, 0], end: [0, radius * 2] },
      { kind: 'arc', start: [0, radius * 2], end: [0, 0], center: [0, radius], direction: 'cw' },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const xs = raw.vertices.map((v) => v.point[0]);
  const ys = raw.vertices.map((v) => v.point[1]);
  const zs = raw.vertices.map((v) => v.point[2]);
  const cx = 0.5 * (Math.min(...xs) + Math.max(...xs));
  const cy = 0.5 * (Math.min(...ys) + Math.max(...ys));
  const cz = 0.5 * (Math.min(...zs) + Math.max(...zs));
  return transformBrep(raw, {
    matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    offset: [-cx, -cy, -cz],
  });
}

function makeTorus(id, majorR, minorR) {
  return revolveProfile({
    id,
    profile: [
      { kind: 'arc', start: [majorR + minorR, 0], end: [majorR - minorR, 0], center: [majorR, 0], direction: 'ccw' },
      { kind: 'arc', start: [majorR - minorR, 0], end: [majorR + minorR, 0], center: [majorR, 0], direction: 'ccw' },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
}

function makeFrustum(id, rInner, rOuterBot, rOuterTop, height) {
  return revolveProfile({
    id,
    profile: [
      { kind: 'line', start: [rInner, 0], end: [rOuterBot, 0] },
      { kind: 'line', start: [rOuterBot, 0], end: [rOuterTop, height] },
      { kind: 'line', start: [rOuterTop, height], end: [rInner, height] },
      { kind: 'line', start: [rInner, height], end: [rInner, 0] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
}

test('discretizeBrepEdgesFirst: discretizes every B-Rep edge once under chordal/angular bounds with shared vertices', () => {
  const cyl = makeCylinder('disc_cyl', 12, 30);
  const disc = discretizeBrepEdgesFirst(cyl, {
    maxChordErrorMM: 0.05,
    maxAngleRad: Math.PI / 16,
  });

  assert.equal(disc.edges.length, cyl.edges.length);
  assert.ok(disc.uniqueVertexCount >= cyl.vertices.length);
  assert.ok(disc.maxChordErrorMM <= 0.05 + 1e-9, `chord error ${disc.maxChordErrorMM} exceeded 0.05 mm`);

  const vMap = new Map(cyl.vertices.map((v) => [v.id, v.point]));
  for (const edge of disc.edges) {
    assert.ok(edge.points.length >= 2);
    assert.equal(edge.points.length, edge.globalVertexIds.length);
    const pStart = vMap.get(edge.startVertexId);
    const pEnd = vMap.get(edge.endVertexId);
    if (pStart) assert.deepEqual(edge.points[0], pStart);
    if (pEnd) assert.deepEqual(edge.points[edge.points.length - 1], pEnd);
  }
});

test('constrainedDelaunayUVTriangulation: preserves all boundary constraints on holed polygon and legalizes Steiner points', () => {
  const outer = [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
  ];
  const hole = [
    [3, 3],
    [3, 7],
    [7, 7],
    [7, 3],
  ];
  const steinerPoints = [
    [1.5, 5],
    [8.5, 5],
    [5, 1.5],
    [5, 8.5],
  ];

  const cdt = constrainedDelaunayUVTriangulation(outer, [hole], { steinerPoints });
  assert.equal(cdt.boundaryPreserved, true);
  assert.equal(cdt.constrainedEdgeCount, 8);
  assert.equal(cdt.steinerPointCount, 4);
  assert.ok(cdt.triangles.length >= 16);
  assert.ok(cdt.minAngleRad > 0.1, `expected well-shaped triangles, got minAngleRad=${cdt.minAngleRad}`);

  for (const [a, b, c] of cdt.triangles) {
    const pa = cdt.points[a];
    const pb = cdt.points[b];
    const pc = cdt.points[c];
    const area2 = (pb[0] - pa[0]) * (pc[1] - pa[1]) - (pb[1] - pa[1]) * (pc[0] - pa[0]);
    assert.ok(area2 > 1e-12, `non-positive triangle area ${area2}`);
  }
});

test('coTessellateBrepWatertight: planar box uses edge-first CDT with 0 open edges, 0 T-junctions, Euler=2', () => {
  const box = makeBox('wt_box', 0, 0, 0, 20, 15, 10);
  const res = coTessellateBrepWatertight(box);

  assert.equal(res.verification.isWatertight, true);
  assert.equal(res.verification.isManifold, true);
  assert.equal(res.verification.openBoundaryEdgeCount, 0);
  assert.equal(res.verification.nonManifoldEdgeCount, 0);
  assert.equal(res.verification.orientationMismatchEdgeCount, 0);
  assert.equal(res.verification.tJunctionCount, 0);
  assert.equal(res.verification.nanVertexCount, 0);
  assert.equal(res.verification.eulerCharacteristic, 2);

  assert.equal(res.mesh.faces.length, box.faces.length);
  assert.ok(res.mesh.faces.every((f) => f.kind === 'cdt-planar'));
  assert.equal(res.mesh.triangleFaceIds.length, res.mesh.indices.length / 3);
  assert.equal(res.mesh.edges.length, box.edges.length);
});

test('coTessellateBrepWatertight: curved analytic solids (cylinder, sphere, torus, frustum) are watertight with 0 T-junctions', () => {
  const solids = [
    { name: 'cylinder', brep: makeCylinder('wt_cyl', 10, 25), expectedEuler: 2 },
    { name: 'sphere', brep: makeSphere('wt_sph', 12), expectedEuler: 2 },
    { name: 'torus', brep: makeTorus('wt_tor', 18, 5), expectedEuler: 0 },
    { name: 'frustum', brep: makeFrustum('wt_fru', 3, 10, 6, 18), expectedEuler: 0 },
  ];

  for (const s of solids) {
    const res = coTessellateBrepWatertight(s.brep, { segmentsPerQuarter: 8 });
    assert.equal(res.verification.isWatertight, true, `${s.name} not watertight: ${JSON.stringify(res.verification)}`);
    assert.equal(res.verification.openBoundaryEdgeCount, 0, `${s.name} open edges`);
    assert.equal(res.verification.nonManifoldEdgeCount, 0, `${s.name} non-manifold edges`);
    assert.equal(res.verification.orientationMismatchEdgeCount, 0, `${s.name} orientation mismatch`);
    assert.equal(res.verification.tJunctionCount, 0, `${s.name} T-junctions`);
    assert.equal(res.verification.nanVertexCount, 0, `${s.name} NaN vertices`);
    assert.equal(res.verification.eulerCharacteristic, s.expectedEuler, `${s.name} Euler characteristic`);

    for (let i = 0; i < res.mesh.normals.length; i += 3) {
      const m = Math.hypot(res.mesh.normals[i], res.mesh.normals[i + 1], res.mesh.normals[i + 2]);
      assert.ok(Number.isFinite(m) && Math.abs(m - 1) < 1e-3, `${s.name} non-unit normal ${m}`);
    }
  }
});

test('coTessellateBrepWatertight: boolean box-minus-cylinder through-hole (genus 1) has 0 open edges & 0 T-junctions', () => {
  const plate = makeBox('wt_plate', -15, -15, 0, 15, 15, 10);
  const hole = makeCylinder('wt_hole', 6, 20, -5);
  const drilled = booleanAnalytic(plate, hole, 'difference', { id: 'wt_drilled' });

  const res = coTessellateBrepWatertight(drilled, { segmentsPerQuarter: 8 });
  assert.equal(res.verification.isWatertight, true, `drilled plate failed: ${JSON.stringify(res.verification)}`);
  assert.equal(res.verification.openBoundaryEdgeCount, 0);
  assert.equal(res.verification.tJunctionCount, 0);
  assert.equal(res.verification.eulerCharacteristic, 0);

  const faceIds = new Set(res.mesh.faces.map((f) => f.faceId));
  for (const f of drilled.faces) {
    assert.ok(faceIds.has(f.id), `missing faceId ${f.id}`);
  }
  const edgeIds = new Set(res.mesh.edges.map((e) => e.edgeId));
  for (const e of drilled.edges) {
    assert.ok(edgeIds.has(e.id), `missing edgeId ${e.id}`);
  }
});

test('verifyWatertightCoTessellation: detects open boundary edges and T-junctions on defective meshes', () => {
  const openTet = {
    positions: new Float64Array([
      0, 0, 0,
      1, 0, 0,
      0, 1, 0,
      0, 0, 1,
    ]),
    normals: new Float64Array(12),
    indices: new Uint32Array([
      0, 2, 1,
      0, 1, 3,
      1, 2, 3,
    ]),
    triangleFaceIds: ['f0', 'f1', 'f2'],
    faces: [],
    edges: [],
  };
  const openRep = verifyWatertightCoTessellation(openTet);
  assert.equal(openRep.isWatertight, false);
  assert.equal(openRep.openBoundaryEdgeCount, 3);
  assert.equal(openRep.tJunctionCount, 0);

  const tJuncMesh = {
    positions: new Float64Array([
      0, 0, 0,
      1, 0, 0,
      0.5, 1, 0,
      0.5, -1, 0,
      0.5, 0, 0,
    ]),
    normals: new Float64Array(15),
    indices: new Uint32Array([
      0, 4, 2,
      4, 1, 2,
      1, 0, 3,
    ]),
    triangleFaceIds: ['f0', 'f0', 'f1'],
    faces: [],
    edges: [],
  };
  const tjRep = verifyWatertightCoTessellation(tJuncMesh);
  assert.equal(tjRep.isWatertight, false);
  assert.ok(tjRep.tJunctionCount >= 1, `expected T-junction detection, got ${tjRep.tJunctionCount}`);
  assert.equal(tjRep.tJunctionSamples[0].vertexIndex, 4);
  assert.ok(Math.abs(tjRep.tJunctionSamples[0].paramT - 0.5) < 1e-6);
});

test('watertight co-tessellation: structured [INVALID_INPUT] refusals on invalid inputs', () => {
  assert.throws(() => discretizeBrepEdgesFirst(null), /\[INVALID_INPUT\]/);
  assert.throws(() => constrainedDelaunayUVTriangulation([[0, 0], [1, 0]]), /\[INVALID_INPUT\]/);
  assert.throws(() => coTessellateBrepWatertight({}), /\[INVALID_INPUT\]/);
  assert.throws(() => verifyWatertightCoTessellation(null), /\[INVALID_INPUT\]/);
});
