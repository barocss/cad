// Option A Wave 1: Shared 27-Neighbor Spatial Vertex Welder Sweep Regression Tests.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  brepFacesToSubdCage,
  brepFromTriangles,
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  transformBrep,
} from '../dist/index.js';
import {
  SpatialVertexIndex27,
  weldPoints27,
  weldPositions27,
} from '../dist/core/spatial-vertex-welder.js';

test('SpatialVertexIndex27 / weldPositions27 / weldPoints27 weld vertices across half-integer quantization boundaries', () => {
  const tol = 1e-4;
  // Exact half-integer boundary (100000 + 0.5) * 1e-4 = 10.00005
  const b = 10.00005;
  const idx = new SpatialVertexIndex27(tol);
  const v0 = idx.getOrInsert(b - 1e-9, b - 1e-9, b - 1e-9);
  const v1 = idx.getOrInsert(b + 1e-9, b + 1e-9, b + 1e-9);
  assert.equal(v0, v1, 'points 2e-9 mm apart straddling half-integer boundary must weld to same vertex');
  assert.equal(idx.size, 1);

  // Point strictly outside tolerance (> tol) must NOT weld
  const vFar = idx.getOrInsert(b + tol * 2, b, b);
  assert.notEqual(vFar, v0);
  assert.equal(idx.size, 2);

  // Batch flat buffer welder
  const flat = new Float64Array([
    b - 1e-9, 0, 0,
    b + 1e-9, 0, 0,
    20, 0, 0,
  ]);
  const wPos = weldPositions27(flat, tol);
  assert.equal(wPos.points.length, 2);
  assert.equal(wPos.remap[0], wPos.remap[1]);
  assert.notEqual(wPos.remap[0], wPos.remap[2]);

  // Batch Point[] welder
  const wPts = weldPoints27([[b - 1e-9, b + 1e-9, 0], [b + 1e-9, b - 1e-9, 0], [5, 5, 5]], tol);
  assert.equal(wPts.points.length, 2);
  assert.equal(wPts.remap[0], wPts.remap[1]);
});

test('brepFromTriangles welds closed mesh whose shared vertices straddle (k + 0.5)*weldDistance', () => {
  const tol = 1e-4;
  const x0 = 100000.5 * tol; // 10.00005 exact half-integer boundary
  const L = 12;
  const rawPos = [];
  const pushQuad = (a, b, c, d) => {
    rawPos.push(...a, ...b, ...c, ...a, ...c, ...d);
  };
  const pt = (ix, iy, iz, eps) => [x0 + ix * L + eps, x0 + iy * L + eps, x0 + iz * L + eps];

  // Unshared per-face vertices with +-1e-9 mm jitter straddling the quantization boundary on every shared corner!
  pushQuad(pt(0, 0, 0, -1e-9), pt(0, 1, 0, -1e-9), pt(1, 1, 0, -1e-9), pt(1, 0, 0, -1e-9));
  pushQuad(pt(0, 0, 1, +1e-9), pt(1, 0, 1, +1e-9), pt(1, 1, 1, +1e-9), pt(0, 1, 1, +1e-9));
  pushQuad(pt(0, 0, 0, +1e-9), pt(1, 0, 0, +1e-9), pt(1, 0, 1, -1e-9), pt(0, 0, 1, -1e-9));
  pushQuad(pt(1, 0, 0, -1e-9), pt(1, 1, 0, -1e-9), pt(1, 1, 1, +1e-9), pt(1, 0, 1, +1e-9));
  pushQuad(pt(1, 1, 0, +1e-9), pt(0, 1, 0, +1e-9), pt(0, 1, 1, -1e-9), pt(1, 1, 1, -1e-9));
  pushQuad(pt(0, 1, 0, -1e-9), pt(0, 0, 0, -1e-9), pt(0, 0, 1, +1e-9), pt(0, 1, 1, +1e-9));

  const brep = brepFromTriangles(rawPos, null, { id: 'halfcell_box', weldDistance: tol });
  const chk = checkBrep(brep, { strict: true });
  assert.equal(chk.valid, true, `half-cell mesh box failed strict checkBrep: ${chk.issues.join('; ')}`);
  assert.equal(brep.vertices.length, 8, `expected 8 welded corners, got ${brep.vertices.length}`);
  assert.equal(brep.faces.length, 6, `expected 6 merged planar faces, got ${brep.faces.length}`);
  const vol = brepMassProperties(brep, 1).volume;
  assert.ok(Math.abs(vol - L * L * L) < 1e-4, `expected volume ${L * L * L}, got ${vol}`);
});

test('brepFacesToSubdCage welds adjacent face seams cleanly across half-integer mergeTolerance boundaries', () => {
  const base = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
      { id: 'b', kind: 'extrude', sketch: 'sk', height: 10 },
    ],
  }).outputs[0].brep;

  // Shift box onto exact half-integer boundary of default mergeToleranceMM = 1e-3 (0.0005 mm)
  const shifted = transformBrep(base, {
    matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    offset: [0.0005, 0.0005, 0.0005],
  });
  const res = brepFacesToSubdCage({ brep: shifted, subdivisionsU: 2, subdivisionsV: 2, mergeToleranceMM: 1e-3 });
  assert.equal(res.boundaryEdgeCount, 0, 'closed shifted box extracted to SubD cage must have 0 open boundary edges');
  assert.equal(res.quadCount, 6 * 4, '6 box faces x 2x2 quads = 24 quads');
  assert.equal(res.cage.positions.length, 26, '2x2 subdivided cube must weld to exact 26 vertices');
});
