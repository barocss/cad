// Regression tests for fitCurvesToMeshSection input discrimination and analytic/tessellated B-rep slicing (#1321).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepFromTriangles,
  brepMassProperties,
  checkBrep,
  convertMeshToCad,
  evaluateCadPart,
  exportStep,
  facetBrepFromTriangles,
  fitCurvesToMeshSection,
  importStep,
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

function makeRegularPrismMesh(sides, radius, height) {
  const positions = [];
  const indices = [];
  for (let ring = 0; ring < 2; ring++) {
    const z = ring === 0 ? 0 : height;
    for (let i = 0; i < sides; i++) {
      const a = (2 * Math.PI * i) / sides;
      positions.push(radius * Math.cos(a), radius * Math.sin(a), z);
    }
  }
  const bottomCenter = 2 * sides;
  const topCenter = 2 * sides + 1;
  positions.push(0, 0, 0, 0, 0, height);
  for (let i = 0; i < sides; i++) {
    const next = (i + 1) % sides;
    const b0 = i, b1 = next;
    const t0 = sides + i, t1 = sides + next;
    indices.push(b0, b1, t1, b0, t1, t0);
    indices.push(bottomCenter, b1, b0);
    indices.push(topCenter, t0, t1);
  }
  return { positions: Float64Array.from(positions), indices: Uint32Array.from(indices) };
}

function makeExtrudedLoopPrismMesh(ringPts, height) {
  // Build watertight prism for a convex/star-shaped loop around origin via centroid fan caps
  const n = ringPts.length;
  let cx = 0, cy = 0;
  for (const [x, y] of ringPts) { cx += x; cy += y; }
  cx /= n; cy /= n;
  const positions = [];
  const indices = [];
  for (let ring = 0; ring < 2; ring++) {
    const z = ring === 0 ? 0 : height;
    for (const [x, y] of ringPts) positions.push(x, y, z);
  }
  const bottomCenter = 2 * n;
  const topCenter = 2 * n + 1;
  positions.push(cx, cy, 0, cx, cy, height);
  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    indices.push(i, next, n + next, i, n + next, n + i);
    indices.push(bottomCenter, next, i);
    indices.push(topCenter, n + i, n + next);
  }
  return { positions: Float64Array.from(positions), indices: Uint32Array.from(indices) };
}

function makePlateWithQuadrantHoleMesh(halfX, halfY, holeQuadrants, height) {
  // holeQuadrants: 4 arrays of [x, y] vertices spanning [0..90], [90..180], [180..270], [270..360]
  // where quadrant q's last point equals quadrant (q+1)%4's first point (4 shared axis boundary vertices).
  const holePts = [
    ...holeQuadrants[0].slice(0, -1),
    ...holeQuadrants[1].slice(0, -1),
    ...holeQuadrants[2].slice(0, -1),
    ...holeQuadrants[3].slice(0, -1),
  ];
  const m = holePts.length;
  const qOffsets = [
    0,
    holeQuadrants[0].length - 1,
    holeQuadrants[0].length + holeQuadrants[1].length - 2,
    holeQuadrants[0].length + holeQuadrants[1].length + holeQuadrants[2].length - 3,
  ];
  const outerCorners = [[halfX, halfY], [-halfX, halfY], [-halfX, -halfY], [halfX, -halfY]];
  const positions = [];
  const indices = [];
  for (const z of [0, height]) {
    for (const [x, y] of outerCorners) positions.push(x, y, z);
    for (const [x, y] of holePts) positions.push(x, y, z);
  }
  const stride = 4 + m;
  // Outer and inner walls
  for (let q = 0; q < 4; q++) {
    const qNext = (q + 1) % 4;
    indices.push(q, qNext, stride + qNext, q, stride + qNext, stride + q);
  }
  for (let i = 0; i < m; i++) {
    const next = (i + 1) % m;
    indices.push(4 + next, 4 + i, stride + 4 + i, 4 + next, stride + 4 + i, stride + 4 + next);
  }
  // Caps: connect each quadrant corner to its hole vertices + bridge triangles across quadrant boundaries
  for (let q = 0; q < 4; q++) {
    const qPrev = (q + 3) % 4;
    const c = q;
    const cPrev = qPrev;
    const hStart = qOffsets[q];
    const hCount = holeQuadrants[q].length - 1;
    // Bridge triangle between previous corner, this corner, and shared hole boundary vertex hStart
    indices.push(cPrev, hStart + 4, c);
    indices.push(stride + cPrev, stride + c, stride + hStart + 4);
    for (let k = 0; k < hCount; k++) {
      const i0 = 4 + ((hStart + k) % m);
      const i1 = 4 + ((hStart + k + 1) % m);
      indices.push(c, i0, i1);
      indices.push(stride + c, stride + i1, stride + i0);
    }
  }
  return { positions: Float64Array.from(positions), indices: Uint32Array.from(indices) };
}

function makeSlotLoopPoints(halfLen, radius, chordsPerSemi) {
  const pts = [];
  for (let i = 0; i <= chordsPerSemi; i++) {
    const a = -Math.PI / 2 + (Math.PI * i) / chordsPerSemi;
    pts.push([halfLen + radius * Math.cos(a), radius * Math.sin(a)]);
  }
  for (let i = 0; i <= chordsPerSemi; i++) {
    const a = Math.PI / 2 + (Math.PI * i) / chordsPerSemi;
    pts.push([-halfLen + radius * Math.cos(a), radius * Math.sin(a)]);
  }
  return pts;
}

function makeSlotQuadrants(halfLen, radius, chordsPerQuarter) {
  const q0 = [];
  for (let i = 0; i <= chordsPerQuarter; i++) {
    const a = (Math.PI / 2) * (i / chordsPerQuarter);
    q0.push([halfLen + radius * Math.cos(a), radius * Math.sin(a)]);
  }
  q0.push([0, radius]);
  const q1 = [[0, radius]];
  for (let i = 0; i <= chordsPerQuarter; i++) {
    const a = Math.PI / 2 + (Math.PI / 2) * (i / chordsPerQuarter);
    q1.push([-halfLen + radius * Math.cos(a), radius * Math.sin(a)]);
  }
  const q2 = [];
  for (let i = 0; i <= chordsPerQuarter; i++) {
    const a = Math.PI + (Math.PI / 2) * (i / chordsPerQuarter);
    q2.push([-halfLen + radius * Math.cos(a), radius * Math.sin(a)]);
  }
  q2.push([0, -radius]);
  const q3 = [[0, -radius]];
  for (let i = 0; i <= chordsPerQuarter; i++) {
    const a = 1.5 * Math.PI + (Math.PI / 2) * (i / chordsPerQuarter);
    q3.push([halfLen + radius * Math.cos(a), radius * Math.sin(a)]);
  }
  return [q0, q1, q2, q3];
}

test('fitCurvesToMeshSection (#1359): refuses coarse 16-sided R10 prism circle at 0.01 mm tolerance while admitting loose, fine, and analytic controls', () => {
  const R = 10, H = 10;
  const expectedSagitta16 = R * (1 - Math.cos(Math.PI / 16));
  const expectedSagitta128 = R * (1 - Math.cos(Math.PI / 128));
  const expectedPrism16Vol = 16 * 0.5 * R * R * Math.sin((2 * Math.PI) / 16) * H;
  const expectedCylVol = Math.PI * R * R * H;

  // 1) Issue #1359 reproduction: 16-sided R10 prism at 0.01 mm tolerance must NOT become a circle
  const prism16 = makeRegularPrismMesh(16, R, H);
  const tight16 = fitCurvesToMeshSection(prism16, { plane: 'xy', offset: 5, arcToleranceMM: 0.01 });
  assert.equal(tight16.loops.length, 1);
  assert.equal(tight16.loops[0].isCircle, false);
  assert.equal(tight16.sketch.profile, 'loop');
  assert.equal(tight16.report.circleCount, 0);
  assert.equal(tight16.report.arcCount, 0);
  assert.equal(tight16.report.lineCount, 16);
  assert.equal(tight16.sketch.segments.length, 16);
  assert.ok(tight16.sketch.segments.every(s => s.kind === 'line'));
  assert.ok(tight16.report.maxDeviationMM <= 1e-12, `tight16 dev ${tight16.report.maxDeviationMM}`);
  assert.ok(tight16.loops[0].maxDeviationMM <= 1e-12);

  // Downstream extrusion + JSON reopen + STEP export/import preserve exact 16-prism volume
  const prism16Doc = JSON.parse(JSON.stringify({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'm0', kind: 'mesh', positions: Array.from(prism16.positions), indices: Array.from(prism16.indices), representation: 'facets' },
      { id: 'sec0', kind: 'fit-mesh-section', target: 'm0', plane: 'xy', offset: 5, arcTolerance: 0.01 },
      { id: 'ext0', kind: 'extrude', sketch: 'sec0', height: H },
    ],
  }));
  const prism16Snap = evaluateCadPart(prism16Doc);
  const prism16Out = outputOf(prism16Snap, 'ext0');
  assert.equal(checkBrep(prism16Out.brep, { strict: true }).valid, true);
  assert.ok(Math.abs(massPropertiesOf(prism16Out).volume - expectedPrism16Vol) < 1e-3, `prism16 vol ${massPropertiesOf(prism16Out).volume}`);
  const reopened16 = importStep(exportStep(prism16Out.brep, { name: 'prism16_sec' }));
  assert.ok(Math.abs(brepMassProperties(reopened16, 1).volume - expectedPrism16Vol) < 1e-2);

  // 2) Loose tolerance control: same 16-sided R10 prism at 0.25 mm (> 0.192147 mm) admits circle and reports true chord sagitta
  const loose16 = fitCurvesToMeshSection(prism16, { plane: 'xy', offset: 5, arcToleranceMM: 0.25 });
  assert.equal(loose16.loops[0].isCircle, true);
  assert.equal(loose16.sketch.profile, 'circle');
  assert.equal(loose16.report.circleCount, 1);
  assert.ok(Math.abs(loose16.sketch.radius - R) < 1e-6, `loose radius ${loose16.sketch.radius}`);
  assert.ok(Math.abs(loose16.report.maxDeviationMM - expectedSagitta16) < 1e-6, `loose dev ${loose16.report.maxDeviationMM}`);
  assert.ok(Math.abs(loose16.loops[0].maxDeviationMM - expectedSagitta16) < 1e-6);

  // 3) High-resolution mesh control: 128-sided R10 prism at 0.01 mm admits circle with ~0.003012 mm sagitta
  const prism128 = makeRegularPrismMesh(128, R, H);
  const fine128 = fitCurvesToMeshSection(prism128, { plane: 'xy', offset: 5, arcToleranceMM: 0.01 });
  assert.equal(fine128.loops[0].isCircle, true);
  assert.equal(fine128.sketch.profile, 'circle');
  assert.equal(fine128.report.circleCount, 1);
  assert.ok(Math.abs(fine128.sketch.radius - R) < 1e-6);
  assert.ok(fine128.report.maxDeviationMM <= 0.01);
  assert.ok(Math.abs(fine128.report.maxDeviationMM - expectedSagitta128) < 1e-6, `fine128 dev ${fine128.report.maxDeviationMM}`);

  const fine128Snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'm0', kind: 'mesh', positions: Array.from(prism128.positions), indices: Array.from(prism128.indices), representation: 'facets' },
      { id: 'sec0', kind: 'fit-mesh-section', target: 'm0', plane: 'xy', offset: 5, arcTolerance: 0.01 },
      { id: 'ext0', kind: 'extrude', sketch: 'sec0', height: H },
    ],
  });
  assert.ok(Math.abs(massPropertiesOf(outputOf(fine128Snap, 'ext0')).volume - expectedCylVol) < 1e-2);

  // 4) Analytic Cylinder B-rep control at 0.01 mm tolerance still resolves R10 circle via direct API and CadPart feature
  const cylPartSnap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'c0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: R },
      { id: 'cyl', kind: 'extrude', sketch: 'c0', height: 20 },
      { id: 'sec', kind: 'fit-mesh-section', target: 'cyl', plane: 'xy', offset: 10, arcTolerance: 0.01 },
      { id: 'ext', kind: 'extrude', sketch: 'sec', height: H },
    ],
  });
  const cylBrep = outputOf(cylPartSnap, 'cyl').brep;
  const analyticSec = fitCurvesToMeshSection(cylBrep, { plane: 'xy', offset: 10, arcToleranceMM: 0.01 });
  assert.equal(analyticSec.sketch.profile, 'circle');
  assert.ok(Math.abs(analyticSec.sketch.radius - R) < 1e-4);
  assert.ok(analyticSec.report.maxDeviationMM <= 0.01);
  assert.ok(Math.abs(massPropertiesOf(outputOf(cylPartSnap, 'ext')).volume - expectedCylVol) < 1e-2);
});

test('fitCurvesToMeshSection (#1359): enforces whole-chord deviation for circular arcs and inner hole loops', () => {
  const R = 10, H = 10;
  const expectedSagitta16 = R * (1 - Math.cos(Math.PI / 16));
  const expectedSagitta128 = R * (1 - Math.cos(Math.PI / 128));

  // 1) Outer circular arcs (rounded slot with R10 semicircles: 8 coarse chords vs 64 fine chords per 180 deg)
  const coarseSlot = makeExtrudedLoopPrismMesh(makeSlotLoopPoints(15, R, 8), H);
  const coarseSlotTight = fitCurvesToMeshSection(coarseSlot, { plane: 'xy', offset: 5, arcToleranceMM: 0.01 });
  assert.equal(coarseSlotTight.loops[0].isCircle, false);
  assert.equal(coarseSlotTight.report.arcCount, 0);
  assert.equal(coarseSlotTight.report.lineCount, 18);
  assert.ok(coarseSlotTight.report.maxDeviationMM <= 1e-12, `coarse slot tight dev ${coarseSlotTight.report.maxDeviationMM}`);

  const coarseSlotLoose = fitCurvesToMeshSection(coarseSlot, { plane: 'xy', offset: 5, arcToleranceMM: 0.25 });
  assert.equal(coarseSlotLoose.loops[0].isCircle, false);
  assert.equal(coarseSlotLoose.report.lineCount, 2);
  assert.ok(coarseSlotLoose.report.arcCount >= 2);
  assert.ok(Math.abs(coarseSlotLoose.report.maxDeviationMM - expectedSagitta16) < 1e-6, `coarse slot loose dev ${coarseSlotLoose.report.maxDeviationMM}`);

  const fineSlot = makeExtrudedLoopPrismMesh(makeSlotLoopPoints(15, R, 64), H);
  const fineSlotTight = fitCurvesToMeshSection(fineSlot, { plane: 'xy', offset: 5, arcToleranceMM: 0.01 });
  assert.equal(fineSlotTight.loops[0].isCircle, false);
  assert.equal(fineSlotTight.report.lineCount, 2);
  assert.ok(fineSlotTight.report.arcCount >= 2);
  assert.ok(fineSlotTight.report.maxDeviationMM <= 0.01);
  assert.ok(Math.abs(fineSlotTight.report.maxDeviationMM - expectedSagitta128) < 1e-6);

  // 2) Hole loops: circular hole (16-sided R10 hole vs 128-sided R10 hole in 40x40 plate)
  const makeCircleHoleQuads = sides => {
    const qCount = sides / 4;
    const quads = [[], [], [], []];
    for (let q = 0; q < 4; q++) {
      for (let k = 0; k <= qCount; k++) {
        const a = (2 * Math.PI * (q * qCount + k)) / sides;
        quads[q].push([R * Math.cos(a), R * Math.sin(a)]);
      }
    }
    return makePlateWithQuadrantHoleMesh(20, 20, quads, H);
  };

  const hole16Mesh = makeCircleHoleQuads(16);
  const hole16Tight = fitCurvesToMeshSection(hole16Mesh, { plane: 'xy', offset: 5, arcToleranceMM: 0.01 });
  assert.equal(hole16Tight.loops.length, 2);
  const holeLoop16Tight = hole16Tight.loops.find(l => l.kind === 'hole');
  assert.equal(holeLoop16Tight.isCircle, false);
  assert.equal(hole16Tight.report.circleCount, 0);
  assert.equal(hole16Tight.report.arcCount, 0);
  assert.equal(hole16Tight.holes[0].length, 16);
  assert.ok(hole16Tight.report.maxDeviationMM <= 1e-12, `hole16 tight dev ${hole16Tight.report.maxDeviationMM}`);

  const reExtrudeHole16 = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk0', ...hole16Tight.sketch },
      { id: 'ex0', kind: 'extrude', sketch: 'sk0', height: H },
    ],
  });
  const expectedHole16Vol = (40 * 40 - 16 * 0.5 * R * R * Math.sin((2 * Math.PI) / 16)) * H;
  assert.ok(Math.abs(massPropertiesOf(outputOf(reExtrudeHole16, 'ex0')).volume - expectedHole16Vol) < 1e-2);

  const hole16Loose = fitCurvesToMeshSection(hole16Mesh, { plane: 'xy', offset: 5, arcToleranceMM: 0.25 });
  const holeLoop16Loose = hole16Loose.loops.find(l => l.kind === 'hole');
  assert.equal(holeLoop16Loose.isCircle, true);
  assert.equal(hole16Loose.report.circleCount, 1);
  assert.ok(Math.abs(holeLoop16Loose.circle.radius - R) < 1e-6);
  assert.ok(Math.abs(hole16Loose.report.maxDeviationMM - expectedSagitta16) < 1e-6);

  const hole128Mesh = makeCircleHoleQuads(128);
  const hole128Tight = fitCurvesToMeshSection(hole128Mesh, { plane: 'xy', offset: 5, arcToleranceMM: 0.01 });
  const holeLoop128Tight = hole128Tight.loops.find(l => l.kind === 'hole');
  assert.equal(holeLoop128Tight.isCircle, true);
  assert.equal(hole128Tight.report.circleCount, 1);
  assert.ok(hole128Tight.report.maxDeviationMM <= 0.01);
  assert.ok(Math.abs(hole128Tight.report.maxDeviationMM - expectedSagitta128) < 1e-6);

  // 3) Hole loops with circular arcs (R5 slot hole in 60x40 plate: 4 chords/quarter coarse vs 32 chords/quarter fine)
  const rSlotHole = 5;
  const expectedSlotHoleSagitta = rSlotHole * (1 - Math.cos(Math.PI / 16));
  const coarseSlotHole = makePlateWithQuadrantHoleMesh(30, 20, makeSlotQuadrants(10, rSlotHole, 4), H);
  const coarseSlotHoleTight = fitCurvesToMeshSection(coarseSlotHole, { plane: 'xy', offset: 5, arcToleranceMM: 0.01 });
  assert.equal(coarseSlotHoleTight.report.arcCount, 0);
  assert.equal(coarseSlotHoleTight.holes[0].length, 18);
  assert.ok(coarseSlotHoleTight.report.maxDeviationMM <= 1e-12, `coarse slot hole tight dev ${coarseSlotHoleTight.report.maxDeviationMM}`);

  const coarseSlotHoleLoose = fitCurvesToMeshSection(coarseSlotHole, { plane: 'xy', offset: 5, arcToleranceMM: 0.15 });
  assert.ok(coarseSlotHoleLoose.report.arcCount >= 2);
  assert.ok(Math.abs(coarseSlotHoleLoose.report.maxDeviationMM - expectedSlotHoleSagitta) < 1e-6);

  const fineSlotHole = makePlateWithQuadrantHoleMesh(30, 20, makeSlotQuadrants(10, rSlotHole, 32), H);
  const fineSlotHoleTight = fitCurvesToMeshSection(fineSlotHole, { plane: 'xy', offset: 5, arcToleranceMM: 0.01 });
  assert.ok(fineSlotHoleTight.report.arcCount >= 2);
  assert.ok(fineSlotHoleTight.report.maxDeviationMM <= 0.01);
});
