import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BrepError,
  brepFromPrismatic,
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  faceGeometry,
  imprintContactFootprint,
  imprintCurvesOnFace,
  imprintCurvesOnFaces,
  loftSolid,
  prismaticFromProfile,
  transformBrep,
} from '../dist/index.js';
import {
  makeHalfCellShift,
  makeLShapePolygon2D,
  makeNonFiniteValues,
  makeSlenderRect2D,
  makeThroughHolePlate,
  makeUShapePolygon2D,
} from './helpers/adversarial-fixtures.mjs';

function line(p0, p1, id = 'line') {
  return {
    kind: 'curve',
    id,
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [p0, p1],
    weights: [1, 1],
  };
}

function circle(center, _normal, radius, id = 'circle') {
  const [cx, cy, cz] = center;
  const r = radius;
  const w = Math.SQRT1_2;
  return {
    kind: 'curve',
    id,
    degree: 2,
    knots: [0, 0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1, 1],
    controlPoints: [
      [cx + r, cy, cz],
      [cx + r, cy + r, cz],
      [cx, cy + r, cz],
      [cx - r, cy + r, cz],
      [cx - r, cy, cz],
      [cx - r, cy - r, cz],
      [cx, cy - r, cz],
      [cx + r, cy - r, cz],
      [cx + r, cy, cz],
    ],
    weights: [1, w, 1, w, 1, w, 1, w, 1],
  };
}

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

function makeCylinder(id, radius, height) {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: `${id}_sk`, kind: 'sketch', profile: 'circle', center: [0, 0], radius },
      { id: `${id}_ext`, kind: 'extrude', sketch: `${id}_sk`, height },
    ],
  });
  return res.outputs[0].brep;
}

function findTopFaceId(brep) {
  const byName = brep.faces.find((f) => (f.name ?? f.id).includes('top'));
  if (byName) return byName.id;
  return brep.faces[0].id;
}

function findCylindricalLateralFaceId(brep) {
  const cyl = brep.faces.find((f) => f.analytic && f.analytic.kind === 'cylinder');
  assert.ok(cyl, 'expected cylindrical lateral face');
  return cyl.id;
}

test('#3473: planar open-curve imprint preserves volume, persistent IDs, lineage, and strict B-Rep', () => {
  const box = makeBox('plate', 0, 0, 0, 40, 20, 10);
  const topId = findTopFaceId(box);
  const cut = line([20, -2, 10], [20, 22, 10]);

  const res = imprintCurvesOnFace(box, topId, [cut], {
    id: 'fea_split',
    purpose: 'fea-load',
    imprintTag: 'fea_zone',
  });

  assert.equal(res.subFaces.length, 2, 'expected 2 partitioned sub-faces');
  assert.equal(res.strictCheck.valid, true, `strict check failed: ${res.strictCheck.issues.join('; ')}`);
  assert.ok(res.volumeDelta < 1e-4, `expected zero volume drift, got ${res.volumeDelta}`);
  assert.equal(res.lineageAttached, true, 'expected operation lineage attached');
  assert.equal(res.persistentIds.length, 2);
  assert.ok(res.persistentIds.every((pid) => pid.includes('#fea_zone_')));
  for (const sf of res.subFaces) {
    assert.equal(sf.purpose, 'fea-load');
    assert.equal(sf.role, 'partition');
    assert.ok(sf.area > 395 && sf.area < 405, `expected ~400 mm^2 half-plate area, got ${sf.area}`);
    assert.ok(sf.qualifiedId.length > 0);
  }
});

test('#3473: planar closed-loop island imprint creates thermal pad / decal island with two-tone colors', () => {
  const box = makeBox('board', 0, 0, 0, 40, 40, 8);
  const topId = findTopFaceId(box);
  const padCircle = circle([20, 20, 8], [0, 0, 1], 8);

  const res = imprintCurvesOnFace(box, topId, [padCircle], {
    id: 'thermal_pad_imprint',
    purpose: 'thermal-pad',
    imprintTag: 'pad',
    regionColors: {
      'interior-island': '#e63946',
      'outer-complement': '#457b9d',
    },
  });

  assert.equal(res.subFaces.length, 2, 'expected outer holed face + inner island disc');
  assert.equal(res.strictCheck.valid, true);
  assert.ok(res.volumeDelta < 1e-4);

  const island = res.subFaces.find((sf) => sf.role === 'interior-island');
  const outer = res.subFaces.find((sf) => sf.role === 'outer-complement');
  assert.ok(island, 'expected interior-island sub-face');
  assert.ok(outer, 'expected outer-complement sub-face');
  assert.equal(outer.hasInnerLoop, true, 'outer complement must carry an inner loop');
  assert.equal(island.color, '#e63946');
  assert.equal(outer.color, '#457b9d');

  const expectedIslandArea = Math.PI * 8 * 8;
  assert.ok(Math.abs(island.area - expectedIslandArea) < 10, `island area=${island.area}`);
  assert.ok(Math.abs(island.area + outer.area - 1600) < 15, `total area=${island.area + outer.area}`);

  const coloredIslandFace = res.brep.faces.find((f) => f.id === island.faceId);
  assert.equal(coloredIslandFace?.color, '#e63946');
});

test('#3473: multi-curve cellular co-refinement partitions planar face into 4 quadrants', () => {
  const box = makeBox('grid_plate', 0, 0, 0, 40, 40, 10);
  const topId = findTopFaceId(box);
  const cutX = line([20, -2, 10], [20, 42, 10]);
  const cutY = line([-2, 20, 10], [42, 20, 10]);

  const res = imprintCurvesOnFace(box, topId, [cutX, cutY], {
    id: 'quad_grid',
    purpose: 'appearance',
    imprintTag: 'quad',
  });

  assert.equal(res.subFaces.length, 4, 'expected 4 cellular quadrant sub-faces');
  assert.equal(res.strictCheck.valid, true);
  assert.ok(res.volumeDelta < 1e-4);
  const totalArea = res.subFaces.reduce((acc, sf) => acc + sf.area, 0);
  assert.ok(Math.abs(totalArea - 1600) < 5, `expected total area ~1600, got ${totalArea}`);
});

test('#3473: projected off-surface curve imprint (along-direction & autoProject) preserves volume', () => {
  const box = makeBox('proj_plate', 0, 0, 0, 40, 20, 10);
  const topId = findTopFaceId(box);
  const elevatedLine = line([15, -5, 30], [25, 25, 30]);

  const resDir = imprintCurvesOnFace(box, topId, [elevatedLine], {
    id: 'proj_dir',
    projection: 'along-direction',
    direction: [0, 0, -1],
    purpose: 'decal',
  });

  assert.equal(resDir.subFaces.length, 2);
  assert.equal(resDir.strictCheck.valid, true);
  assert.ok(resDir.volumeDelta < 1e-4);
  assert.ok(resDir.projectedCurvesCount >= 1);

  const resAuto = imprintCurvesOnFace(box, topId, [elevatedLine], {
    id: 'proj_auto',
    projection: 'on-surface',
    autoProject: true,
    purpose: 'decal',
  });

  assert.equal(resAuto.subFaces.length, 2);
  assert.equal(resAuto.strictCheck.valid, true);
  assert.ok(resAuto.volumeDelta < 1e-4);
  assert.ok(resAuto.projectedCurvesCount >= 1);
});

test('#3473: curved cylindrical face imprint partitions cylinder wall non-destructively', () => {
  const cyl = makeCylinder('shaft', 10, 30);
  const wallId = findCylindricalLateralFaceId(cyl);
  const midRing = circle([0, 0, 15], [0, 0, 1], 10);

  const res = imprintCurvesOnFace(cyl, wallId, [midRing], {
    id: 'cyl_band',
    purpose: 'appearance',
    imprintTag: 'band',
    regionColors: ['#264653', '#2a9d8f'],
  });

  assert.equal(res.subFaces.length, 2, 'expected upper and lower cylindrical bands');
  assert.equal(res.strictCheck.valid, true, `strict check failed: ${res.strictCheck.issues.join('; ')}`);
  assert.ok(res.volumeDelta < 1e-2, `expected cylinder volume preserved, got ΔV=${res.volumeDelta}`);
  assert.equal(res.lineageAttached, true);
});

test('#3473: curved NURBS lofted face imprint passes strict B-Rep validation', () => {
  const loft = loftSolid({
    id: 'nurbs_barrel',
    sections: [
      { z: 0, profile: { kind: 'ellipse', center: [0, 0], radii: [12, 10] } },
      { z: 30, profile: { kind: 'ellipse', center: [0, 0], radii: [8, 12] } },
    ],
  });

  const nurbsWall = loft.brep.faces.find((f) => !f.analytic || f.analytic.kind !== 'plane');
  assert.ok(nurbsWall, 'expected curved NURBS wall face on lofted solid');

  const equator = circle([0, 0, 15], [0, 0, 1], 11);
  const res = imprintCurvesOnFace(loft.brep, nurbsWall.id, [equator], {
    id: 'nurbs_imprint',
    purpose: 'fea-load',
    imprintTag: 'nurbs_zone',
    projection: 'closest-point',
  });

  assert.ok(res.subFaces.length >= 2, 'expected NURBS wall partitioned into >= 2 sub-faces');
  assert.equal(res.strictCheck.valid, true, `strict check failed: ${res.strictCheck.issues.join('; ')}`);
  assert.ok(res.volumeDelta < 1e-1, `expected NURBS loft volume preserved, got ΔV=${res.volumeDelta}`);
});

test('#3473: imprintCurvesOnFaces partitions multiple faces sequentially', () => {
  const box = makeBox('multi_plate', 0, 0, 0, 40, 20, 10);
  const topFace = box.faces.find((f) => (f.name ?? f.id).includes('top'));
  const bottomFace = box.faces.find((f) => (f.name ?? f.id).includes('bottom'));
  assert.ok(topFace && bottomFace);

  const cut = line([20, -2, 20], [20, 22, 20]);
  const res = imprintCurvesOnFaces(box, [topFace.id, bottomFace.id], [cut], {
    id: 'multi_imprint',
    projection: 'closest-point',
    purpose: 'fea-load',
    imprintTag: 'load',
  });

  assert.equal(res.imprintedFaces.length, 2, 'expected both top and bottom faces imprinted');
  assert.equal(res.subFaces.length, 4, 'expected 4 total sub-faces');
  assert.equal(res.strictCheck.valid, true);
  assert.ok(res.volumeDelta < 1e-4);
});

test('#3473: imprintContactFootprint imprints mating resting block footprint onto base plate', () => {
  const basePlate = makeBox('base_plate', 0, 0, 0, 60, 60, 10);
  const restingBlock = makeBox('heatsink', 20, 20, 10, 40, 40, 25);

  const volBaseBefore = brepMassProperties(basePlate, 1).volume;
  const res = imprintContactFootprint(basePlate, restingBlock, {
    id: 'heatsink_contact',
    purpose: 'thermal-pad',
    imprintTag: 'contact_pad',
    regionColors: {
      'interior-island': '#f4a261',
      'outer-complement': '#2a9d8f',
    },
  });

  assert.ok(res.contactPairs.length >= 1, 'expected at least 1 mating contact pair');
  assert.equal(res.contactPairs[0].contactMode, 'coplanar-footprint');
  assert.equal(res.subFaces.length, 2, 'expected outer base face + inner 20x20 contact island');
  assert.equal(res.strictCheck.valid, true, `strict check failed: ${res.strictCheck.issues.join('; ')}`);
  assert.ok(Math.abs(res.volumeAfter - volBaseBefore) < 1e-3, `volume must be unchanged: ΔV=${res.volumeDelta}`);

  const island = res.subFaces.find((sf) => sf.role === 'interior-island');
  assert.ok(island, 'expected interior-island contact footprint');
  assert.ok(Math.abs(island.area - 400) < 5, `expected 20x20=400 mm^2 contact area, got ${island.area}`);
  assert.equal(island.purpose, 'thermal-pad');
});

test('#3473: structured [INVALID_INPUT] refusals on bad inputs', () => {
  const box = makeBox('err_box', 0, 0, 0, 20, 20, 10);
  const topId = findTopFaceId(box);
  const cut = line([10, -2, 10], [10, 22, 10]);

  assert.throws(
    () => imprintCurvesOnFace(box, 'nonexistent_face', [cut]),
    (err) => err instanceof BrepError && err.message.includes('[INVALID_INPUT]'),
  );
  assert.throws(
    () => imprintCurvesOnFace(box, topId, []),
    (err) => err instanceof BrepError && err.message.includes('[INVALID_INPUT]'),
  );
  assert.throws(
    () => imprintCurvesOnFace(box, topId, [cut], { projection: 'along-direction' }),
    (err) => err instanceof BrepError && err.message.includes('[INVALID_INPUT]'),
  );
});

function makePolygonPrism(pts2d, z0, height, tag) {
  const b = brepFromPrismatic(
    prismaticFromProfile({
      outer: pts2d.map(([x, y]) => ({ kind: 'line', start: [x, y] })),
      from: z0,
      height,
      tag,
    }),
    { id: tag },
  );
  b.faces.forEach((f, i) => {
    if (!f.name) f.name = `${tag}_F${i}`;
  });
  return b;
}

function makeCenteredBox(cx, cy, cz, w, d, h, tag) {
  const x0 = cx - w / 2;
  const x1 = cx + w / 2;
  const y0 = cy - d / 2;
  const y1 = cy + d / 2;
  return makePolygonPrism([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], cz - h / 2, h, tag);
}

function assertOutwardPlaneNormals(brep, faceIds, expectedNormal) {
  for (const fid of faceIds) {
    const face = brep.faces.find((f) => f.id === fid);
    assert.ok(face, `expected face ${fid} in imprinted B-Rep`);
    const g = faceGeometry(face);
    assert.equal(g.kind, 'plane');
    const signedDot = g.n[0] * expectedNormal[0] + g.n[1] * expectedNormal[1] + g.n[2] * expectedNormal[2];
    assert.ok(signedDot >= 1 - 1e-6, `expected signed outward normal dot >= 1 - 1e-6, got ${signedDot}`);
  }
}

test('#5204: imprintContactFootprint clips overhanging planar tool faces (1-edge, 2-edge corner, and 10:1 CW full-span bridge)', () => {
  // 1. Exact #5204 minimal repro: 1-edge +X overhang ([13, 23] x [-4, 4] on [-20, 20] x [-15, 15] -> 56 mm^2)
  const target = makeCenteredBox(0, 0, 10, 40, 30, 20, 'tgt');
  const toolOverhang1 = makeCenteredBox(18, 0, 25, 10, 8, 10, 'tl1');
  const res1 = imprintContactFootprint(target, toolOverhang1, { id: 'fp1' });

  assert.equal(res1.strictCheck.valid, true, res1.strictCheck.issues.join('; '));
  assert.equal(checkBrep(res1.brep, { strict: true }).valid, true);
  assert.ok(res1.volumeDelta < 1e-6, `expected zero volume drift, got ${res1.volumeDelta}`);
  assert.equal(res1.contactPairs.length, 1);
  assert.equal(res1.contactPairs[0].contactMode, 'coplanar-footprint');
  assert.equal(res1.subFaces.length, 2);

  const sorted1 = [...res1.subFaces].sort((a, b) => a.area - b.area);
  assert.ok(Math.abs(sorted1[0].area - 56) < 1e-6, `expected 56 mm^2 footprint, got ${sorted1[0].area}`);
  assert.ok(Math.abs(sorted1[0].centroid[0] - 16.5) < 1e-6);
  assert.ok(Math.abs(sorted1[0].centroid[1] - 0) < 1e-6);
  assert.ok(Math.abs(sorted1[0].centroid[2] - 20) < 1e-6);
  // Non-convex U-shaped complement must have exact area 1144 mm^2 and signed area-weighted centroid [-924/1144, 0, 20]
  assert.ok(Math.abs(sorted1[1].area - 1144) < 1e-6, `expected 1144 mm^2 complement, got ${sorted1[1].area}`);
  assert.ok(Math.abs(sorted1[1].centroid[0] - (-56 * 16.5) / 1144) < 1e-5, `got U-centroid x=${sorted1[1].centroid[0]}`);
  assert.ok(Math.abs(sorted1[1].centroid[1] - 0) < 1e-6);
  assertOutwardPlaneNormals(res1.brep, res1.subFaces.map((s) => s.faceId), [0, 0, 1]);

  // 2. Corner 2-edge overhang (+X and +Y): [13, 25] x [10, 22] on [-20, 20] x [-15, 15] -> [13, 20] x [10, 15] = 35 mm^2
  const toolCorner = makeCenteredBox(19, 16, 25, 12, 12, 10, 'tl_corner');
  const resCorner = imprintContactFootprint(target, toolCorner, { id: 'fp_corner' });
  assert.equal(resCorner.strictCheck.valid, true);
  assert.ok(resCorner.volumeDelta < 1e-6);
  assert.equal(resCorner.subFaces.length, 2);
  const sortedCorner = [...resCorner.subFaces].sort((a, b) => a.area - b.area);
  assert.ok(Math.abs(sortedCorner[0].area - 35) < 1e-6, `expected 35 mm^2 corner footprint, got ${sortedCorner[0].area}`);
  assert.ok(Math.abs(sortedCorner[0].centroid[0] - 16.5) < 1e-6);
  assert.ok(Math.abs(sortedCorner[0].centroid[1] - 12.5) < 1e-6);
  assert.ok(Math.abs(sortedCorner[1].area - 1165) < 1e-6);
  assertOutwardPlaneNormals(resCorner.brep, resCorner.subFaces.map((s) => s.faceId), [0, 0, 1]);

  // 3. Slender 10:1 CW-wound bridge overhanging both -X and +X edges -> 3 strips of 40 x 10 = 400 mm^2 each
  const cwSlenderPts = makeSlenderRect2D(100, 10, { origin: [-50, -5], winding: 'cw' });
  const slenderBridge = makePolygonPrism(cwSlenderPts, 20, 8, 'tl_slender');
  const resBridge = imprintContactFootprint(target, slenderBridge, { id: 'fp_bridge' });
  assert.equal(resBridge.strictCheck.valid, true);
  assert.ok(resBridge.volumeDelta < 1e-6);
  assert.equal(resBridge.subFaces.length, 3);
  for (const sf of resBridge.subFaces) {
    assert.ok(Math.abs(sf.area - 400) < 1e-6, `expected 400 mm^2 strip, got ${sf.area}`);
  }
  assertOutwardPlaneNormals(resBridge.brep, resBridge.subFaces.map((s) => s.faceId), [0, 0, 1]);

  // 4. Complete 4-edge enclosure: 40x40x10 tool enclosing 20x20x10 target at z=10 -> full 400 mm^2 unsplit face classified
  const smallTarget = makeCenteredBox(0, 0, 5, 20, 20, 10, 'encl_tgt');
  const enclosingTool = makeCenteredBox(0, 0, 15, 40, 40, 10, 'encl_tl');
  const resEncl = imprintContactFootprint(smallTarget, enclosingTool, {
    id: 'fp_encl',
    purpose: 'thermal-pad',
    imprintTag: 'full_pad',
    regionColors: ['#e76f51'],
  });
  assert.equal(resEncl.strictCheck.valid, true, resEncl.strictCheck.issues.join('; '));
  assert.equal(checkBrep(resEncl.brep, { strict: true }).valid, true);
  assert.equal(resEncl.volumeDelta, 0);
  assert.equal(resEncl.contactPairs.length, 1);
  assert.equal(resEncl.contactPairs[0].contactMode, 'coplanar-footprint');
  assert.equal(resEncl.subFaces.length, 1);
  assert.ok(Math.abs(resEncl.subFaces[0].area - 400) < 1e-6, `expected 400 mm^2 full cover, got ${resEncl.subFaces[0].area}`);
  assert.equal(resEncl.subFaces[0].color, '#e76f51');
  assert.equal(resEncl.lineageAttached, true);
  assertOutwardPlaneNormals(resEncl.brep, [resEncl.subFaces[0].faceId], [0, 0, 1]);

  // 5. Exact 1:1 flush stack: 20x20x10 tool flush on 20x20x10 target at z=10 -> full 400 mm^2 unsplit face classified
  const flushTool = makeCenteredBox(0, 0, 15, 20, 20, 10, 'flush_tl');
  const resFlush = imprintContactFootprint(smallTarget, flushTool, {
    id: 'fp_flush',
    regionColors: { partition: '#2a9d8f' },
  });
  assert.equal(resFlush.strictCheck.valid, true, resFlush.strictCheck.issues.join('; '));
  assert.equal(checkBrep(resFlush.brep, { strict: true }).valid, true);
  assert.equal(resFlush.volumeDelta, 0);
  assert.equal(resFlush.contactPairs.length, 1);
  assert.equal(resFlush.subFaces.length, 1);
  assert.ok(Math.abs(resFlush.subFaces[0].area - 400) < 1e-6, `expected 400 mm^2 flush contact, got ${resFlush.subFaces[0].area}`);
  assert.equal(resFlush.subFaces[0].color, '#2a9d8f');
  assert.equal(resFlush.lineageAttached, true);
  assertOutwardPlaneNormals(resFlush.brep, [resFlush.subFaces[0].faceId], [0, 0, 1]);
});

test('#5204: imprintContactFootprint handles L-shape reflex step, U-shape dual-leg span, through-hole plate, and curved overhanging bosses', () => {
  // 1. Non-convex L-shape target (700 mm^2, reflex vertex at (10, 10)) with step-aligned overhanging tool [4, 25] x [10, 25]
  const lTarget = makePolygonPrism(makeLShapePolygon2D(), 0, 12, 'l_tgt');
  const lTool = makePolygonPrism([[4, 10], [25, 10], [25, 25], [4, 25]], 12, 8, 'l_tool');
  const resL = imprintContactFootprint(lTarget, lTool, { id: 'fp_l' });
  assert.equal(resL.strictCheck.valid, true);
  assert.ok(Math.abs(resL.volumeBefore - 8400) < 1e-5);
  assert.ok(resL.volumeDelta < 1e-6);
  assert.equal(resL.subFaces.length, 2);
  const sortedL = [...resL.subFaces].sort((a, b) => a.area - b.area);
  assert.ok(Math.abs(sortedL[0].area - 90) < 1e-6, `expected [4,10]x[10,25]=90 mm^2, got ${sortedL[0].area}`);
  assert.ok(Math.abs(sortedL[1].area - 610) < 1e-6);

  // 2. Non-star U-shape target (1400 mm^2) with bar [5, 55] x [30, 40] spanning across the empty slot [10, 50]
  const uTarget = makePolygonPrism(makeUShapePolygon2D(), 0, 10, 'u_tgt');
  const uTool = makePolygonPrism([[5, 30], [55, 30], [55, 40], [5, 40]], 10, 6, 'u_tool');
  const resU = imprintContactFootprint(uTarget, uTool, { id: 'fp_u' });
  assert.equal(resU.strictCheck.valid, true);
  assert.ok(Math.abs(resU.volumeBefore - 14000) < 1e-5);
  assert.ok(resU.volumeDelta < 1e-6);
  assert.equal(resU.subFaces.length, 3, 'expected 2 contact pads on U-legs + 1 U-complement');
  const sortedU = [...resU.subFaces].sort((a, b) => a.area - b.area);
  assert.ok(Math.abs(sortedU[0].area - 50) < 1e-6);
  assert.ok(Math.abs(sortedU[1].area - 50) < 1e-6);
  assert.ok(Math.abs(sortedU[2].area - 1300) < 1e-6);

  // 3. Through-hole plate (60x40x8, hole R=6 at (30, 20)) mated with block overhanging BOTH inner circular bore and outer x=60 edge
  const holedTarget = makeThroughHolePlate(60, 40, 8, 6);
  const holeSpanTool = makePolygonPrism([[30, 17], [65, 17], [65, 23], [30, 23]], 8, 10, 'hole_span_tl');
  const resHole = imprintContactFootprint(holedTarget, holeSpanTool, { id: 'fp_holed' });
  assert.equal(resHole.strictCheck.valid, true);
  assert.ok(resHole.volumeDelta < 1e-4);
  const expectedBoreClippedArea = 180 - (9 * Math.sqrt(3) + 6 * Math.PI);
  const sortedHole = [...resHole.subFaces].sort((a, b) => a.area - b.area);
  assert.ok(
    Math.abs(sortedHole[0].area - expectedBoreClippedArea) < 0.25,
    `expected ~${expectedBoreClippedArea.toFixed(3)} mm^2, got ${sortedHole[0].area.toFixed(3)}`,
  );

  // 4. Overhanging circular annular tube tool (exercises exact circular arc + inner hole loop projection!)
  const targetBase = makeCenteredBox(0, 0, 5, 40, 30, 10, 'arc_tgt'); // top z=10, x in [-20, 20]
  const annularTool = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk_c', kind: 'sketch', profile: 'circle', center: [15, 0], radius: 10 },
      { id: 'cyl', kind: 'extrude', sketch: 'sk_c', height: 10 },
      { id: 'bore', kind: 'hole', target: 'cyl', face: 'cyl.top', center: [15, 0], radius: 3 },
    ],
  }).outputs[0].brep;
  const shiftedAnnularTool = transformBrep(annularTool, {
    matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    offset: [0, 0, 10],
  });
  const resArc = imprintContactFootprint(targetBase, shiftedAnnularTool, { id: 'fp_arc' });
  assert.equal(resArc.strictCheck.valid, true);
  assert.ok(resArc.volumeDelta < 1e-4);
  assert.equal(resArc.subFaces.length, 3, 'expected inner bore disc + clipped annular contact pad + outer complement');
  const sortedArc = [...resArc.subFaces].sort((a, b) => a.area - b.area);
  const expectedInnerDisc = Math.PI * 9;
  const expectedClippedAnnulus = (200 * Math.PI) / 3 + 25 * Math.sqrt(3) - expectedInnerDisc;
  assert.ok(Math.abs(sortedArc[0].area - expectedInnerDisc) < 0.3, `got inner disc ${sortedArc[0].area}`);
  assert.ok(Math.abs(sortedArc[1].area - expectedClippedAnnulus) < 0.8, `got clipped annulus ${sortedArc[1].area}`);

  // 5. Overhanging elliptical NURBS boss (exercises general parametric NURBS Curve3 plane projection)
  const ellipseTool = transformBrep(
    loftSolid({
      id: 'ellipse_boss',
      sections: [
        { z: 0, profile: { kind: 'ellipse', center: [16, 0], radii: [8, 5] } },
        { z: 10, profile: { kind: 'ellipse', center: [16, 0], radii: [8, 5] } },
      ],
    }).brep,
    {
      matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      offset: [0, 0, 10],
    },
  );
  const resEllipse = imprintContactFootprint(targetBase, ellipseTool, { id: 'fp_ellipse' });
  assert.equal(resEllipse.strictCheck.valid, true);
  assert.ok(resEllipse.volumeDelta < 1e-4);
  assert.equal(resEllipse.subFaces.length, 2);
  // Half of x-axis [16-8, 16+8] = [8, 24] clipped at x=20 (d = 4 = a/2) -> (2π/3 + √3/4) * a * b
  const expectedClippedEllipse = ((2 * Math.PI) / 3 + Math.sqrt(3) / 4) * 8 * 5;
  const sortedEllipse = [...resEllipse.subFaces].sort((a, b) => a.area - b.area);
  assert.ok(Math.abs(sortedEllipse[0].area - expectedClippedEllipse) < 0.5, `got ${sortedEllipse[0].area}`);
});

test('#5204: tilted off-origin 3-4-5 mating plane with micro-gap and half-cell shift + zero-area & non-finite refusals', () => {
  // 1. Tilted 3-4-5 plane: rotate around Y so local +Z maps to [-0.6, 0, 0.8] and translate to [15, -10, 25]
  const halfShift = makeHalfCellShift(1e-4);
  const tiltAffine = {
    matrix: [
      0.8, 0, -0.6,
      0, 1, 0,
      0.6, 0, 0.8,
    ],
    offset: [15 + halfShift.eps, -10 - halfShift.eps, 25 + halfShift.eps],
  };
  const localTarget = makeCenteredBox(0, 0, 10, 40, 30, 20, 'tilt_tgt');
  // Micro-gap of 0.015 mm along local +Z (within default contactTolerance = 0.05 mm)
  const localTool = makeCenteredBox(18, 0, 25.015, 10, 8, 10, 'tilt_tl');
  const tiltedTarget = transformBrep(localTarget, tiltAffine);
  const tiltedTool = transformBrep(localTool, tiltAffine);

  const resTilted = imprintContactFootprint(tiltedTarget, tiltedTool, { id: 'fp_tilted' });
  assert.equal(resTilted.strictCheck.valid, true);
  assert.ok(resTilted.volumeDelta < 1e-5);
  assert.equal(resTilted.subFaces.length, 2);
  const sortedTilt = [...resTilted.subFaces].sort((a, b) => a.area - b.area);
  assert.ok(Math.abs(sortedTilt[0].area - 56) < 1e-5, `expected 56 mm^2 on tilted plane, got ${sortedTilt[0].area}`);
  assertOutwardPlaneNormals(resTilted.brep, resTilted.subFaces.map((s) => s.faceId), [-0.6, 0, 0.8]);

  // 2. Zero-area / disjoint coplanar & non-coplanar configurations MUST refuse with BrepError('GEOMETRY')
  const base = makeCenteredBox(0, 0, 10, 40, 30, 20, 'ref_tgt'); // top z=20, [-20, 20] x [-15, 15]
  const expectNoFootprint = (toolBrep, label) => {
    assert.throws(
      () => imprintContactFootprint(base, toolBrep, { id: 'fp_refuse' }),
      (err) =>
        err instanceof BrepError &&
        err.code === 'GEOMETRY' &&
        err.message.includes('no mating contact footprint was found'),
      `expected GEOMETRY refusal for ${label}`,
    );
  };

  // Disjoint Z-gap
  expectNoFootprint(makeCenteredBox(0, 0, 50, 10, 8, 10, 'gap_tl'), 'disjoint Z-gap');
  // Edge-only touching along x = 20 ([20, 30] x [-4, 4] at z = 20 -> 0 mm^2 overlap)
  expectNoFootprint(makeCenteredBox(25, 0, 25, 10, 8, 10, 'edge_touch_tl'), 'edge-only touch');
  // Corner-only touching at (20, 15) ([20, 30] x [15, 25] at z = 20 -> 0 mm^2 overlap)
  expectNoFootprint(makeCenteredBox(25, 20, 25, 10, 10, 10, 'corner_touch_tl'), 'corner-only touch');

  // Coplanar tool sitting strictly inside L-shape cutout quadrant (3D AABBs overlap & coplanar, 2D overlap = 0)
  const lTarget = makePolygonPrism(makeLShapePolygon2D(), 0, 10, 'l_ref_tgt');
  const cutoutTool = makePolygonPrism([[15, 15], [35, 15], [35, 35], [15, 35]], 10, 8, 'l_cutout_tl');
  assert.throws(
    () => imprintContactFootprint(lTarget, cutoutTool, { id: 'fp_l_cutout' }),
    (err) => err instanceof BrepError && err.code === 'GEOMETRY' && err.message.includes('no mating contact footprint'),
  );

  // Target post sitting strictly inside hollow frame's through-hole (2D overlap = 0)
  const smallPost = makeCenteredBox(0, 0, 5, 6, 6, 10, 'post_tgt'); // top z=10, [-3, 3]^2
  const hollowFrame = transformBrep(makeThroughHolePlate(40, 40, 8, 10), {
    matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    offset: [-20, -20, 10],
  });
  assert.throws(
    () => imprintContactFootprint(smallPost, hollowFrame, { id: 'fp_in_hole' }),
    (err) => err instanceof BrepError && err.code === 'GEOMETRY' && err.message.includes('no mating contact footprint'),
  );

  // Multiple wholly off-face curves passed to imprintCurvesOnFace still refuse with OFF_FACE
  const topId = findTopFaceId(base);
  assert.throws(
    () => imprintCurvesOnFace(base, topId, [line([30, -5, 20], [30, 5, 20]), line([35, -5, 20], [35, 5, 20])]),
    (err) => err instanceof BrepError && err.code === 'GEOMETRY' && err.message.includes('OFF_FACE'),
  );

  // 3. Non-finite / non-positive tolerance sentinels refused with [INVALID_INPUT]
  const validTool = makeCenteredBox(0, 0, 25, 10, 8, 10, 'valid_tl');
  for (const badVal of makeNonFiniteValues()) {
    assert.throws(
      () => imprintContactFootprint(base, validTool, { contactTolerance: badVal }),
      (err) => err instanceof BrepError && err.code === 'INPUT' && err.message.includes('[INVALID_INPUT]'),
      `expected INPUT refusal for contactTolerance=${String(badVal)}`,
    );
    assert.throws(
      () => imprintContactFootprint(base, validTool, { volumeTolerance: badVal }),
      (err) => err instanceof BrepError && err.code === 'INPUT' && err.message.includes('[INVALID_INPUT]'),
      `expected INPUT refusal for volumeTolerance=${String(badVal)}`,
    );
    assert.throws(
      () => imprintCurvesOnFace(base, topId, [line([-25, 0, 20], [25, 0, 20])], { volumeTolerance: badVal }),
      (err) => err instanceof BrepError && err.code === 'INPUT' && err.message.includes('[INVALID_INPUT]'),
      `expected INPUT refusal for imprintCurvesOnFace volumeTolerance=${String(badVal)}`,
    );
  }
});
