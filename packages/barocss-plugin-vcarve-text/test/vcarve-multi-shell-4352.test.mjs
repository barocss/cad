import test from 'node:test';
import assert from 'node:assert/strict';
import { brepFromTriangles, brepMassProperties, checkBrep, facetBrepFromTriangles, facetBrepsFromTriangles } from '@barocss/cad';
import { buildEquationSurface3D, buildMedialAxisVCarve } from '../src/index.ts';

test('#4352: buildMedialAxisVCarve partitions disconnected multi-letter contours into connected shells passing strict checkBrep', () => {
  const vc = buildMedialAxisVCarve({
    contours: [
      [[-18, -6], [-6, -6], [-6, 6], [-18, 6]],
      [[-15, -3], [-15, 3], [-9, 3], [-9, -3]],
      [[4, -6], [10, -6], [10, 6], [4, 6]],
    ],
    vBitAngleDeg: 60,
    maxDepthMM: 3,
  });

  const brep = vc.troughBrep ?? vc.brep;
  assert.ok(brep, 'expected v-carve B-rep');
  assert.ok(brep.shells.length >= 2, `expected >= 2 disconnected shells, got ${brep.shells.length}`);
  const chk = checkBrep(brep, { strict: true });
  assert.equal(chk.valid, true, `strict check failed: ${chk.issues.map(i => i.message).join('; ')}`);
});

test('#5321: buildMedialAxisVCarve produces watertight closed manifold troughMesh (0 open edges) passing meshToBrep and positive volume', () => {
  // Multi-letter CAD-style contours: non-convex C, holed A-like box, and holed D-like ring (14 mm tall, 90°, maxDepth 3 mm)
  const letterC = [
    [-22, -7], [-10, -7], [-10, -4], [-19, -4], [-19, 4], [-10, 4], [-10, 7], [-22, 7],
  ];
  const letterAOuter = [
    [-6, -7], [6, -7], [6, 7], [-6, 7],
  ];
  const letterAHole = [
    [-3, -2], [-3, 4], [3, 4], [3, -2],
  ];
  const letterDOuter = [
    [10, -7], [22, -7], [22, 7], [10, 7],
  ];
  const letterDHole = [
    [13, -4], [13, 4], [19, 4], [19, -4],
  ];

  const vc = buildMedialAxisVCarve({
    id: 'vcarve_cad_5321',
    contours: [letterC, letterAOuter, letterAHole, letterDOuter, letterDHole],
    vBitAngleDeg: 90,
    maxDepthMM: 3,
    targetSurface: { kind: 'planar', zOffsetMM: 10 },
  });

  assert.equal(vc.valid, true, `strict check failed: ${vc.checkReport.issues.map(i => i.message).join('; ')}`);
  assert.equal(vc.brep.bodies[0].kind, 'solid', 'closed V-carve B-Rep must be a solid body');
  assert.ok(vc.brep.shells.length === 3, `expected 3 connected closed shells (C, A, D), got ${vc.brep.shells.length}`);
  assert.ok(vc.brep.shells.every(s => s.closed), 'every V-carve shell must be closed');

  // Verify directed half-edge manifold closure on troughMesh: 0 open edges, 0 non-manifold edges
  const { positions, indices } = vc.troughMesh;
  const directed = new Map();
  for (let t = 0; t < indices.length; t += 3) {
    const tri = [indices[t], indices[t + 1], indices[t + 2]];
    for (let k = 0; k < 3; k++) {
      const a = tri[k];
      const b = tri[(k + 1) % 3];
      const key = `${a}->${b}`;
      directed.set(key, (directed.get(key) ?? 0) + 1);
    }
  }
  let openEdges = 0;
  let nonManifold = 0;
  for (const [key, count] of directed) {
    if (count !== 1) nonManifold++;
    const [a, b] = key.split('->');
    if (directed.get(`${b}->${a}`) !== 1) openEdges++;
  }
  assert.equal(openEdges, 0, `expected 0 open edges on troughMesh, got ${openEdges}`);
  assert.equal(nonManifold, 0, `expected 0 non-manifold edges on troughMesh, got ${nonManifold}`);

  // Verify kernel add-to-scene path (`facetBrepsFromTriangles`) accepts the 3-letter closed mesh cleanly (0 open edges)
  const pieceBreps = facetBrepsFromTriangles(positions, indices, { id: 'vcarve_scene_facet' });
  assert.equal(pieceBreps.length, 3, `expected 3 closed solid pieces (C, A, D), got ${pieceBreps.length}`);
  let totalVol = 0;
  for (const pb of pieceBreps) {
    const chk = checkBrep(pb, { strict: true });
    assert.equal(chk.valid, true, `piece strict check failed: ${chk.issues.map(i => i.message).join('; ')}`);
    const v = brepMassProperties(pb, 1).volume;
    assert.ok(v > 0, `expected positive piece volume, got ${v}`);
    totalVol += v;
  }
  const relVolErr = Math.abs(totalVol - vc.removedVolumeEstimateMM3) / vc.removedVolumeEstimateMM3;
  assert.ok(relVolErr < 0.02, `mesh volume ${totalVol.toFixed(2)} must match removedVolumeEstimateMM3 ${vc.removedVolumeEstimateMM3.toFixed(2)}`);

  // Single-letter holed contour also passes single-piece `facetBrepFromTriangles` and `brepFromTriangles`
  const singleD = buildMedialAxisVCarve({
    id: 'vcarve_single_d',
    contours: [letterDOuter, letterDHole],
    vBitAngleDeg: 90,
    maxDepthMM: 3,
    targetSurface: { kind: 'planar', zOffsetMM: 10 },
  });
  const singleFacet = facetBrepFromTriangles(singleD.troughMesh.positions, singleD.troughMesh.indices, { id: 'single_d_facet' });
  const singleMesh = brepFromTriangles(singleD.troughMesh.positions, singleD.troughMesh.indices, { id: 'single_d_mesh' });
  assert.equal(checkBrep(singleFacet, { strict: true }).valid, true);
  assert.equal(checkBrep(singleMesh, { strict: true }).valid, true);
  assert.ok(brepMassProperties(singleMesh, 1).volume > 0);

  // Also verify curved NURBS target (both flipNormal: false and flipNormal: true) closes cleanly
  const dome = buildEquationSurface3D({
    id: 'vcarve_dome_5321',
    coordSystem: 'explicit',
    zExpr: '0.02 * (u * u + v * v)',
    uRange: [-10, 10],
    vRange: [-10, 10],
    toleranceMM: 0.05,
  });
  for (const flipNormal of [false, true]) {
    const curved = buildMedialAxisVCarve({
      id: `vcarve_curved_${flipNormal}`,
      contours: [[[-6, -4], [6, -4], [6, 4], [-6, 4]]],
      vBitAngleDeg: 90,
      maxDepthMM: 2,
      targetSurface: { kind: 'nurbs', surface: dome.surface, flipNormal },
    });
    assert.equal(curved.valid, true);
    assert.equal(curved.brep.shells[0].closed, true);
    const curvedMeshBrep = brepFromTriangles(
      curved.troughMesh.positions,
      curved.troughMesh.indices,
      { id: `curved_mesh_${flipNormal}` },
    );
    assert.ok(brepMassProperties(curvedMeshBrep, 1).volume > 0, `curved flipNormal=${flipNormal} must have positive volume`);
  }
});
