import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BrepError,
  brepFromPrismatic,
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  imprintContactFootprint,
  imprintCurvesOnFace,
  imprintCurvesOnFaces,
  loftSolid,
  prismaticFromProfile,
} from '../dist/index.js';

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
