// Regression tests for fitCurvesToMeshSection input discrimination and analytic/tessellated B-rep slicing (#1321).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepFromTriangles,
  checkBrep,
  convertMeshToCad,
  evaluateCadPart,
  facetBrepFromTriangles,
  fitCurvesToMeshSection,
  isMeshBrepError,
  massPropertiesOf,
  outputOf,
  tessellateBrep,
} from '../dist/index.js';

function polygonArea2D(pts) {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(area) * 0.5;
}

function makeBoxSnap(w = 20, d = 20, h = 10) {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [w, d] },
      { id: 'box', kind: 'extrude', sketch: 'sk', height: h },
    ],
  });
}

function makeBoxSoup(w = 20, d = 20, h = 10) {
  const positions = [
    0, 0, 0,
    w, 0, 0,
    w, d, 0,
    0, d, 0,
    0, 0, h,
    w, 0, h,
    w, d, h,
    0, d, h,
  ];
  const quadFaces = [
    [0, 3, 2, 1], // z = 0
    [4, 5, 6, 7], // z = h
    [0, 1, 5, 4], // y = 0
    [2, 3, 7, 6], // y = d
    [1, 2, 6, 5], // x = w
    [3, 0, 4, 7], // x = 0
  ];
  const triFaces = [
    [0, 3, 2], [0, 2, 1],
    [4, 5, 6], [4, 6, 7],
    [0, 1, 5], [0, 5, 4],
    [2, 3, 7], [2, 7, 6],
    [1, 2, 6], [1, 6, 5],
    [3, 0, 4], [3, 4, 7],
  ];
  return { positions, quadFaces, triFaces };
}

test('fitCurvesToMeshSection: slices tessellated BrepMesh and display-style mesh objects with non-Brep faces arrays', () => {
  const boxBrep = outputOf(makeBoxSnap(20, 20, 10), 'box').brep;
  const brepMesh = tessellateBrep(boxBrep);
  assert.ok(Array.isArray(brepMesh.faces) && brepMesh.faces.length === 6);

  // 1) BrepMesh directly (faces are BrepMeshFace metadata objects without `.surface`)
  const xySec = fitCurvesToMeshSection(brepMesh, { plane: 'xy', offset: 5 });
  assert.equal(xySec.sketch.profile, 'loop');
  assert.equal(xySec.sketch.segments.length, 4);
  assert.ok(xySec.sketch.segments.every(s => s.kind === 'line'));
  assert.deepEqual([...xySec.plane.origin], [0, 0, 5]);
  assert.deepEqual([...xySec.plane.normal], [0, 0, 1]);
  assert.ok(Math.abs(xySec.loops[0].area - 400) < 1e-6, `area ${xySec.loops[0].area}`);
  assert.ok(Math.abs(polygonArea2D(xySec.sketch.segments.map(s => s.start)) - 400) < 1e-6);
  assert.deepEqual([...xySec.loops[0].bounds.min], [0, 0]);
  assert.deepEqual([...xySec.loops[0].bounds.max], [20, 20]);

  // 2) DisplayMesh-like object with Float32Array positions and DisplayFace[] metadata
  const displayMesh = {
    positions: Float32Array.from(brepMesh.positions),
    indices: Uint32Array.from(brepMesh.indices),
    faces: brepMesh.faces.map((f, index) => ({ index, id: f.faceId, name: f.faceId, kind: 'plane' })),
  };
  const displaySec = fitCurvesToMeshSection(displayMesh, { plane: 'yz', offset: 10 });
  assert.equal(displaySec.sketch.profile, 'loop');
  assert.equal(displaySec.sketch.segments.length, 4);
  assert.ok(Math.abs(displaySec.loops[0].area - 200) < 1e-6, `yz area ${displaySec.loops[0].area}`);

  // 3) Triangle and quad mesh objects with `faces` index tuples and no `indices`
  const { positions, quadFaces, triFaces } = makeBoxSoup(20, 20, 10);
  const triTupleSec = fitCurvesToMeshSection({ positions, faces: triFaces }, { plane: 'xy', offset: 5 });
  assert.ok(Math.abs(triTupleSec.loops[0].area - 400) < 1e-6);

  const quadTupleSec = fitCurvesToMeshSection({ positions, faces: quadFaces }, { plane: 'xy', offset: 5 });
  assert.ok(Math.abs(quadTupleSec.loops[0].area - 400) < 1e-6);

  const faceObjSec = fitCurvesToMeshSection(
    { positions, faces: triFaces.map(f => ({ indices: f })) },
    { plane: 'xz', offset: -10 },
  );
  assert.ok(Math.abs(faceObjSec.loops[0].area - 200) < 1e-6);

  // 4) Mesh object with empty faces and no indices fails cleanly with MeshBrepError rather than TypeError
  assert.throws(
    () => fitCurvesToMeshSection({ positions, faces: [] }, { plane: 'xy', offset: 5 }),
    err => isMeshBrepError(err),
  );
});

test('fitCurvesToMeshSection: slices native analytic and mixed B-rep solids directly', () => {
  // 1) Analytic Box B-rep directly + { kind: 'brep', brep } wrapper
  const boxBrep = outputOf(makeBoxSnap(20, 20, 10), 'box').brep;
  for (const input of [boxBrep, { kind: 'brep', brep: boxBrep }]) {
    const sec = fitCurvesToMeshSection(input, { plane: 'xy', offset: 5 });
    assert.equal(sec.sketch.profile, 'loop');
    assert.equal(sec.sketch.segments.length, 4);
    assert.ok(Math.abs(sec.loops[0].area - 400) < 1e-6);
    const reExt = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: 'sk0', ...sec.sketch },
        { id: 'ex0', kind: 'extrude', sketch: 'sk0', height: 10 },
      ],
    });
    assert.ok(Math.abs(massPropertiesOf(outputOf(reExt, 'ex0')).volume - 4000) < 1e-3);
  }

  // 2) Analytic Cylinder B-rep directly -> circle sketch
  const cylSnap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'c0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 },
      { id: 'cyl', kind: 'extrude', sketch: 'c0', height: 20 },
    ],
  });
  const cylBrep = outputOf(cylSnap, 'cyl').brep;
  const cylSec = fitCurvesToMeshSection(cylBrep, { plane: 'xy', offset: 10 });
  assert.equal(cylSec.sketch.profile, 'circle');
  assert.ok(Math.abs(cylSec.sketch.radius - 10) < 1e-4, `radius ${cylSec.sketch.radius}`);
  assert.ok(Math.hypot(cylSec.sketch.center[0], cylSec.sketch.center[1]) < 1e-4);

  // 3) Analytic extruded solid with through-hole
  const holedSnap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 25] },
      { id: 'b0', kind: 'extrude', sketch: 's0', height: 10 },
      { id: 'h0', kind: 'hole', target: 'b0', center: [20, 12.5], radius: 5 },
    ],
  });
  const holedBrep = outputOf(holedSnap, 'h0').brep;
  const holedSec = fitCurvesToMeshSection(holedBrep, { plane: 'xy', offset: 5 });
  assert.equal(holedSec.sketch.profile, 'loop');
  assert.equal(holedSec.holes.length, 1);
  assert.ok(Math.abs(holedSec.loops.find(l => l.kind === 'outer').area - 1000) < 1e-4);
  const reHoled = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk0', ...holedSec.sketch },
      { id: 'ex0', kind: 'extrude', sketch: 'sk0', height: 8 },
    ],
  });
  const expectedVol = (40 * 25 - Math.PI * 25) * 8;
  assert.ok(Math.abs(massPropertiesOf(outputOf(reHoled, 'ex0')).volume - expectedVol) / expectedVol < 2e-3);

  // 4) Genuine mixed analytic + facet B-rep (5 analytic planes + 1 preserved facet bump wall)
  const grid = 8, mxPos = [], mxIdx = [];
  const w = 20, d = 20, h = 10;
  // Grid on x=0 (left), x=w+bump (right), y=0, y=d, z=0, z=h using a clean box grid with bumped +X face
  const idOf = (i, j, k) => (i * (grid + 1) + j) * (grid + 1) + k;
  const onShell = (i, j, k) => i === 0 || i === grid || j === 0 || j === grid || k === 0 || k === grid;
  const mapVert = new Map();
  for (let i = 0; i <= grid; i++) {
    for (let j = 0; j <= grid; j++) {
      for (let k = 0; k <= grid; k++) {
        if (!onShell(i, j, k)) continue;
        const x0 = (w * i) / grid, y = (d * j) / grid, z = (h * k) / grid;
        const bump = i === grid ? 1.5 * Math.sin((Math.PI * j) / grid) * Math.sin((Math.PI * k) / grid) : 0;
        mapVert.set(idOf(i, j, k), mxPos.length / 3);
        mxPos.push(x0 + bump, y, z);
      }
    }
  }
  const pushQuad = (a, b, c, dIdx) => {
    const va = mapVert.get(a), vb = mapVert.get(b), vc = mapVert.get(c), vd = mapVert.get(dIdx);
    mxIdx.push(va, vb, vc, va, vc, vd);
  };
  for (let u = 0; u < grid; u++) {
    for (let v = 0; v < grid; v++) {
      pushQuad(idOf(0, u, v), idOf(0, u, v + 1), idOf(0, u + 1, v + 1), idOf(0, u + 1, v)); // -X
      pushQuad(idOf(grid, u, v), idOf(grid, u + 1, v), idOf(grid, u + 1, v + 1), idOf(grid, u, v + 1)); // +X bump
      pushQuad(idOf(u, 0, v), idOf(u + 1, 0, v), idOf(u + 1, 0, v + 1), idOf(u, 0, v + 1)); // -Y
      pushQuad(idOf(u, grid, v), idOf(u, grid, v + 1), idOf(u + 1, grid, v + 1), idOf(u + 1, grid, v)); // +Y
      pushQuad(idOf(u, v, 0), idOf(u, v + 1, 0), idOf(u + 1, v + 1, 0), idOf(u + 1, v, 0)); // -Z
      pushQuad(idOf(u, v, grid), idOf(u + 1, v, grid), idOf(u + 1, v + 1, grid), idOf(u, v + 1, grid)); // +Z
    }
  }
  const { brep: mixedBrep, report: mixedReport } = convertMeshToCad(
    { positions: Float64Array.from(mxPos), indices: Uint32Array.from(mxIdx) },
    { id: 'mixed_side', keepUnrecognizedFacets: true },
  );
  assert.ok(mixedReport.analyticFaces >= 5 && mixedReport.facetFaces >= 1, `expected mixed faces, got ${JSON.stringify(mixedReport.primitives)}`);
  const mixedSec = fitCurvesToMeshSection(mixedBrep, { plane: 'xy', offset: 5 });
  assert.equal(mixedSec.loops.length, 1);
  assert.ok(mixedSec.loops[0].area > 410 && mixedSec.loops[0].area < 425, `mixed area ${mixedSec.loops[0].area}`);

  // 5) Pure facet B-rep (`facetBrepFromTriangles`) positive control
  const { positions, triFaces } = makeBoxSoup(20, 20, 10);
  const triIdx = triFaces.flat();
  const facetBrep = facetBrepFromTriangles(Float64Array.from(positions), Uint32Array.from(triIdx), { id: 'facet_box' });
  const facetSec = fitCurvesToMeshSection(facetBrep, { plane: 'xy', offset: 5 });
  assert.ok(Math.abs(facetSec.loops[0].area - 400) < 1e-6);

  // 6) Planar faceted B-rep positive control (brepFromTriangles + convertMeshToCad on BrepMesh)
  const planarFacetBrep = brepFromTriangles(Float64Array.from(positions), Uint32Array.from(triIdx), { id: 'planar_facet' });
  const planarSec = fitCurvesToMeshSection(planarFacetBrep, { plane: 'xy', offset: 5 });
  assert.ok(Math.abs(planarSec.loops[0].area - 400) < 1e-6);

  const recFromBrepMesh = convertMeshToCad(tessellateBrep(boxBrep), { id: 'rec_box' });
  assert.equal(checkBrep(recFromBrepMesh.brep, { strict: true }).valid, true);
  assert.equal(recFromBrepMesh.report.primitives.plane, 6);
});
