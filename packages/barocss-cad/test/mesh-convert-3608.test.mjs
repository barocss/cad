import test from 'node:test';
import assert from 'node:assert/strict';

import {
  booleanAnalytic,
  brepFromPrismatic,
  brepMassProperties,
  brepSurfaceArea,
  captureSemanticEntitySignature,
  checkBrep,
  convertMeshToCad,
  encodeBinaryStl,
  finishBrepEdges,
  healBrokenSemanticReference,
  isMeshBrepError,
  kernelDiagnosticOf,
  mesh,
  meshConvert,
  prismaticFromProfile,
  revolveProfile,
  tessellateBrep,
} from '../dist/index.js';
import { mesh as meshSubpath, meshConvert as meshConvertSubpath } from '../dist/mesh/index.js';

function makeBox(x0, y0, z0, x1, y1, z1, tag = 'box') {
  return brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'line', start: [x0, y0] },
        { kind: 'line', start: [x1, y0] },
        { kind: 'line', start: [x1, y1] },
        { kind: 'line', start: [x0, y1] },
      ],
      from: z0,
      height: z1 - z0,
      tag,
    }),
    { id: tag },
  );
}

function makeCylinderZ(cx, cy, r, z0, z1, tag = 'cyl') {
  return brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: 'ccw' },
      ],
      from: z0,
      height: z1 - z0,
      tag,
    }),
    { id: tag },
  );
}

function makeRawBoxMesh(L = 20, W = 15, H = 10) {
  const positions = Float64Array.from([
    0, 0, 0,  L, 0, 0,  L, W, 0,  0, W, 0,
    0, 0, H,  L, 0, H,  L, W, H,  0, W, H,
  ]);
  const indices = Uint32Array.from([
    0, 2, 1, 0, 3, 2, // bottom (-Z)
    4, 5, 6, 4, 6, 7, // top (+Z)
    0, 1, 5, 0, 5, 4, // front (-Y)
    1, 2, 6, 1, 6, 5, // right (+X)
    2, 3, 7, 2, 7, 6, // back (+Y)
    3, 0, 4, 3, 4, 7, // left (-X)
  ]);
  return { positions, indices };
}

function makeWavyTopBoxMesh(L = 30, W = 30, H = 12, nx = 10, ny = 10, amp = 2.2) {
  const pos = [];
  const idx = [];
  const topIdx = (i, j) => i * (ny + 1) + j;
  for (let i = 0; i <= nx; i++) {
    for (let j = 0; j <= ny; j++) {
      const u = i / nx, v = j / ny;
      const x = u * L, y = v * W;
      const z = H + amp * Math.sin(Math.PI * u) * Math.sin(Math.PI * v) * Math.cos(Math.PI * (u - v));
      pos.push(x, y, z);
    }
  }
  const botStart = pos.length / 3;
  const botIdx = (i, j) => botStart + i * (ny + 1) + j;
  for (let i = 0; i <= nx; i++) {
    for (let j = 0; j <= ny; j++) {
      pos.push((i / nx) * L, (j / ny) * W, 0);
    }
  }
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < ny; j++) {
      const t00 = topIdx(i, j), t10 = topIdx(i + 1, j), t11 = topIdx(i + 1, j + 1), t01 = topIdx(i, j + 1);
      idx.push(t00, t10, t11, t00, t11, t01);
      const b00 = botIdx(i, j), b10 = botIdx(i + 1, j), b11 = botIdx(i + 1, j + 1), b01 = botIdx(i, j + 1);
      idx.push(b00, b11, b10, b00, b01, b11);
    }
  }
  for (let i = 0; i < nx; i++) {
    // y = 0 front (-Y)
    idx.push(botIdx(i, 0), botIdx(i + 1, 0), topIdx(i + 1, 0), botIdx(i, 0), topIdx(i + 1, 0), topIdx(i, 0));
    // y = W back (+Y)
    idx.push(botIdx(i + 1, ny), botIdx(i, ny), topIdx(i, ny), botIdx(i + 1, ny), topIdx(i, ny), topIdx(i + 1, ny));
  }
  for (let j = 0; j < ny; j++) {
    // x = 0 left (-X)
    idx.push(botIdx(0, j + 1), botIdx(0, j), topIdx(0, j), botIdx(0, j + 1), topIdx(0, j), topIdx(0, j + 1));
    // x = L right (+X)
    idx.push(botIdx(nx, j), botIdx(nx, j + 1), topIdx(nx, j + 1), botIdx(nx, j), topIdx(nx, j + 1), topIdx(nx, j));
  }
  return { positions: Float64Array.from(pos), indices: Uint32Array.from(idx) };
}

test('1. Subpath exports expose mesh.convert and meshConvert identically', () => {
  assert.equal(mesh.convert, meshConvert);
  assert.equal(meshSubpath.convert, meshConvertSubpath);
  assert.equal(meshConvertSubpath, meshConvert);
  assert.equal(Object.isFrozen(mesh), true);
});

test('2. mesh.convert reconstructs Box, Cylinder, Sphere, and Cone Frustum with exact accuracy report', () => {
  // 2a. Box 30x20x10
  const boxMesh = makeRawBoxMesh(30, 20, 10);
  const boxRes = mesh.convert(boxMesh, { id: 'mc3608_box' });
  assert.equal(boxRes.ok, true);
  assert.ok(boxRes.body);
  assert.equal(boxRes.diagnostic, null);
  assert.deepEqual(boxRes.recognizedFaces, { plane: 6, cylinder: 0, sphere: 0, cone: 0 });
  assert.equal(boxRes.unrecognizedTriangleCount, 0);
  assert.equal(boxRes.unrecognizedClusters.length, 0);
  assert.ok(Math.abs(boxRes.volumeMeshMm3 - 6000) < 1e-6);
  assert.ok(Math.abs(boxRes.volumeBrepMm3 - 6000) < 1e-6);
  assert.ok(boxRes.volumeRelError < 1e-9);
  assert.ok(Math.abs(boxRes.areaMeshMm2 - 2200) < 1e-6);
  assert.ok(Math.abs(boxRes.areaBrepMm2 - 2200) < 1e-6);
  assert.ok(boxRes.areaRelError < 1e-9);
  assert.equal(checkBrep(boxRes.body, { strict: true }).valid, true);
  assert.ok(boxRes.body.lineage, 'converted B-Rep must carry operation lineage');

  // 2b. Cylinder R=10, H=25 via Binary STL bytes
  const cylSrc = makeCylinderZ(0, 0, 10, 0, 25, 'cy');
  const cylTri = tessellateBrep(cylSrc, { linearDeflection: 0.05, angularDeflection: 0.15 });
  const cylStl = encodeBinaryStl(cylTri.positions, cylTri.indices, 'cyl');
  const cylRes = mesh.convert(cylStl, { id: 'mc3608_cyl' });
  assert.equal(cylRes.ok, true);
  assert.deepEqual(cylRes.recognizedFaces, { plane: 2, cylinder: 2, sphere: 0, cone: 0 });
  assert.equal(cylRes.unrecognizedTriangleCount, 0);
  assert.ok(cylRes.maxFitResidualMm < 1e-6);
  assert.ok(Math.abs(cylRes.volumeBrepMm3 - Math.PI * 100 * 25) / (Math.PI * 100 * 25) < 1e-6);
  assert.ok(cylRes.volumeRelError < 0.02, 'mesh vs analytic B-Rep volume diff should reflect chordal discretization');

  // 2c. Sphere R=12
  const sphSrc = revolveProfile({
    id: 'sp',
    profile: [
      { kind: 'arc', start: [0, -12], center: [0, 0], direction: 'ccw' },
      { kind: 'line', start: [0, 12] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const sphTri = tessellateBrep(sphSrc, { linearDeflection: 0.05, angularDeflection: 0.15 });
  const sphRes = mesh.convert({ positions: sphTri.positions, indices: sphTri.indices }, { id: 'mc3608_sph' });
  assert.equal(sphRes.ok, true);
  assert.deepEqual(sphRes.recognizedFaces, { plane: 0, cylinder: 0, sphere: 2, cone: 0 });
  assert.equal(sphRes.unrecognizedTriangleCount, 0);
  assert.ok(Math.abs(sphRes.volumeBrepMm3 - (4 / 3) * Math.PI * 12 ** 3) / ((4 / 3) * Math.PI * 12 ** 3) < 1e-6);

  // 2d. Conical Frustum (R_bottom=12, R_top=6, H=16)
  const coneSrc = revolveProfile({
    id: 'cn',
    profile: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [12, 0] },
      { kind: 'line', start: [6, 16] },
      { kind: 'line', start: [0, 16] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const coneTri = tessellateBrep(coneSrc, { linearDeflection: 0.05, angularDeflection: 0.15 });
  const coneRes = mesh.convert({ positions: coneTri.positions, indices: coneTri.indices }, { id: 'mc3608_cone' });
  assert.equal(coneRes.ok, true);
  assert.equal(coneRes.recognizedFaces.plane, 2);
  assert.equal(coneRes.recognizedFaces.cone, 2);
  assert.equal(coneRes.unrecognizedTriangleCount, 0);
  const expectedConeVol = (Math.PI * 16 / 3) * (12 * 12 + 12 * 6 + 6 * 6);
  assert.ok(Math.abs(coneRes.volumeBrepMm3 - expectedConeVol) / expectedConeVol < 1e-6);
});

test('3. Box+Cylinder union & Box-with-Hole meshes convert to editable B-Rep supporting fillet, boolean hole & TopoKey v2', () => {
  // 3a. Box + Cylinder boss union
  const base = makeBox(-20, -15, 0, 20, 15, 10, 'bs');
  const boss = makeCylinderZ(0, 0, 8, 10, 25, 'bo');
  const unionSrc = booleanAnalytic(base, boss, 'union', { id: 'u' });
  const uMesh = tessellateBrep(unionSrc, { linearDeflection: 0.05, angularDeflection: 0.15 });
  const conv = mesh.convert({ positions: uMesh.positions, indices: uMesh.indices }, { id: 'mc_union' });

  assert.equal(conv.ok, true);
  assert.ok(conv.body);
  assert.equal(conv.recognizedFaces.plane, 7);
  assert.equal(conv.recognizedFaces.cylinder, 2);
  assert.equal(conv.unrecognizedTriangleCount, 0);

  // Downstream edit 1: Fillet a sharp box edge on the converted solid!
  const sharpBoxEdge = conv.body.edges.find(e => {
    const parts = (e.name ?? '').split('|');
    return parts.length === 2 && parts[0].startsWith('plane') && parts[1].startsWith('plane');
  });
  assert.ok(sharpBoxEdge?.name, 'expected sharp planar-planar edge on converted Box+Cylinder solid');
  const filleted = finishBrepEdges(conv.body, [sharpBoxEdge.name], 1.5, 'fillet', 'f_after_mc');
  assert.equal(checkBrep(filleted, { strict: true }).valid, true);
  assert.ok(brepMassProperties(filleted, 1).volume < conv.volumeBrepMm3, 'convex edge fillet removes material');

  // Downstream edit 2: Cut a new cylindrical through-hole via booleanAnalytic!
  const newHole = makeCylinderZ(12, 0, 3, -2, 14, 'new_hole');
  const drilled = booleanAnalytic(conv.body, newHole, 'difference', { id: 'drill_after_mc' });
  assert.equal(checkBrep(drilled, { strict: true }).valid, true);
  const expectedDrilledVol = conv.volumeBrepMm3 - Math.PI * 9 * 10;
  assert.ok(Math.abs(brepMassProperties(drilled, 1).volume - expectedDrilledVol) < 1e-3);

  // Downstream TopoKey v2: Capture semantic signature of cylinder face on converted solid and heal after drilling!
  const cylFace = conv.body.faces.find(f => f.analytic?.kind === 'cylinder');
  assert.ok(cylFace?.name);
  const sig = captureSemanticEntitySignature(conv.body, 'face', cylFace.name);
  const exactHeal = healBrokenSemanticReference(drilled, sig);
  assert.equal(exactHeal.status, 'exact-match');
  assert.ok(exactHeal.confidence >= 0.99);
  // Also verify semantic auto-heal when the original face ID/name is renamed!
  const renamedSig = { ...sig, entityId: 'renamed_cyl_id', entityName: 'renamed_cyl' };
  const semanticHeal = healBrokenSemanticReference(drilled, renamedSig);
  assert.equal(semanticHeal.status, 'auto-healed');
  assert.ok(semanticHeal.confidence >= 0.95);
  assert.ok(semanticHeal.reboundEntityId);
  assert.equal(semanticHeal.reboundEntityName, cylFace.name);
});

test('4. Preflight rejects open-boundary, non-manifold, self-intersecting, and degenerate meshes with KernelDiagnostic', () => {
  // 4a. Open boundary mesh: box missing the top face (last 2 triangles removed -> 4 open boundary edges)
  const fullBox = makeRawBoxMesh(20, 15, 10);
  const openIndices = fullBox.indices.slice(0, fullBox.indices.length - 6); // removes left face (2 tris -> 4 open edges)
  const openRes = mesh.convert({ positions: fullBox.positions, indices: openIndices });
  assert.equal(openRes.ok, false);
  assert.equal(openRes.body, null);
  assert.equal(openRes.diagnostic?.diagnosticCode, 'OPEN_MESH_BOUNDARY');
  assert.equal(openRes.diagnostic?.measured, 4);
  assert.equal(openRes.diagnostic?.limit, 0);
  assert.ok(Array.isArray(openRes.diagnostic?.location) && openRes.diagnostic.location.length === 3);
  assert.equal(openRes.diagnostic?.context?.openEdgeCount, 4);

  // Throwing convertMeshToCad also preserves isMeshBrepError + KernelDiagnostic!
  assert.throws(
    () => convertMeshToCad({ positions: fullBox.positions, indices: openIndices }),
    err => isMeshBrepError(err) && kernelDiagnosticOf(err)?.diagnosticCode === 'OPEN_MESH_BOUNDARY',
  );

  // 4b. Non-manifold mesh: add an internal diagonal fin triangle sharing edge (0, 1) with 3 triangles
  const nmPos = Float64Array.from([...fullBox.positions, 10, 7.5, 5]);
  const nmIdx = Uint32Array.from([...fullBox.indices, 0, 1, 8]);
  const nmRes = mesh.convert({ positions: nmPos, indices: nmIdx });
  assert.equal(nmRes.ok, false);
  assert.ok(
    nmRes.diagnostic?.diagnosticCode === 'NON_MANIFOLD_MESH' || nmRes.diagnostic?.diagnosticCode === 'OPEN_MESH_BOUNDARY',
    `expected NON_MANIFOLD_MESH or OPEN_MESH_BOUNDARY, got ${nmRes.diagnostic?.diagnosticCode}`,
  );

  // Pure closed non-manifold (two closed boxes fused along a single shared edge -> 4 triangles on 1 edge, 0 open edges!)
  const b2Pos = Float64Array.from([
    // Box A: [0..10, 0..10, 0..10]
    0, 0, 0,  10, 0, 0,  10, 10, 0,  0, 10, 0,
    0, 0, 10, 10, 0, 10, 10, 10, 10, 0, 10, 10,
    // Box B: [10..20, 10..20, 0..10] sharing vertical edge (10,10,0)-(10,10,10) = vertices 2 & 6!
    20, 10, 0, 20, 20, 0, 10, 20, 0,
    20, 10, 10, 20, 20, 10, 10, 20, 10,
  ]);
  const b2Idx = Uint32Array.from([
    // Box A
    0, 2, 1, 0, 3, 2,  4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,  1, 2, 6, 1, 6, 5,
    2, 3, 7, 2, 7, 6,  3, 0, 4, 3, 4, 7,
    // Box B (vertices 2,8,9,10 bottom; 6,11,12,13 top)
    2, 9, 8, 2, 10, 9,   6, 11, 12, 6, 12, 13,
    2, 8, 11, 2, 11, 6,  8, 9, 12, 8, 12, 11,
    9, 10, 13, 9, 13, 12, 10, 2, 6, 10, 6, 13,
  ]);
  const pureNmRes = mesh.convert({ positions: b2Pos, indices: b2Idx });
  assert.equal(pureNmRes.ok, false);
  assert.equal(pureNmRes.diagnostic?.diagnosticCode, 'NON_MANIFOLD_MESH');
  assert.equal(pureNmRes.diagnostic?.measured, 1);

  // 4c. Self-intersecting closed mesh: watertight box whose top center vertex pokes through bottom face z=0 to z=-5!
  const pokePos = Float64Array.from([
    0, 0, 0,   20, 0, 0,   20, 20, 0,   0, 20, 0,
    0, 0, 10,  20, 0, 10,  20, 20, 10,  0, 20, 10,
    10, 10, -5,
  ]);
  const pokeIdx = Uint32Array.from([
    0, 2, 1, 0, 3, 2,
    4, 5, 8, 5, 6, 8, 6, 7, 8, 7, 4, 8,
    0, 1, 5, 0, 5, 4,
    1, 2, 6, 1, 6, 5,
    2, 3, 7, 2, 7, 6,
    3, 0, 4, 3, 4, 7,
  ]);
  const pokeRes = mesh.convert({ positions: pokePos, indices: pokeIdx });
  assert.equal(pokeRes.ok, false);
  assert.equal(pokeRes.diagnostic?.diagnosticCode, 'SELF_INTERSECTING_MESH');
  assert.ok((pokeRes.diagnostic?.measured ?? 0) >= 4, 'must report intersecting triangle pair count');
  assert.ok(Array.isArray(pokeRes.diagnostic?.location) && pokeRes.diagnostic.location.length === 3);

  // 4d. Degenerate non-finite mesh
  const badPos = Float64Array.from(fullBox.positions);
  badPos[0] = Number.NaN;
  const degRes = mesh.convert({ positions: badPos, indices: fullBox.indices });
  assert.equal(degRes.ok, false);
  assert.equal(degRes.diagnostic?.diagnosticCode, 'DEGENERATE_MESH');
});

test('5. Unrecognized freeform regions are explicitly reported (never silently hidden as analytic)', () => {
  const wavy = makeWavyTopBoxMesh(30, 30, 12, 10, 10, 2.5);
  const res = mesh.convert(wavy, { id: 'mc3608_wavy' });

  assert.equal(res.ok, true);
  assert.ok(res.body);
  assert.equal(checkBrep(res.body, { strict: true }).valid, true);
  assert.ok(res.recognizedFaces.plane >= 5, `expected 5 flat box sides recognized, got ${res.recognizedFaces.plane}`);
  assert.ok(res.unrecognizedClusters.length >= 1, 'wavy top cluster must be explicitly reported as unrecognized');
  assert.ok(res.unrecognizedTriangleCount > 0, 'unrecognized triangle count must be positive');
  assert.ok(res.warnings.length >= 1, 'explicit warning must accompany unrecognized freeform regions');
  assert.ok(res.volumeRelError < 1e-3, `volume rel err: ${res.volumeRelError}`);
  assert.ok(Math.abs(brepSurfaceArea(res.body) - res.areaBrepMm2) < 1e-6);
});
