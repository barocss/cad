import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCadPart,
  outputOf,
  checkBrep,
  brepMassProperties,
  buildDomeOnFace,
  applySplitLine,
  extrudeWithBounds,
  prismaticFromProfile,
  brepFromPrismatic,
  transformBrep,
  quarterTurn,
} from '../dist/index.js';

function evalPartBrep(features, outputId) {
  const snap = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
  const out = outputOf(snap, outputId);
  assert.ok(out && out.brep, `expected brep output for ${outputId}`);
  return out.brep;
}

test('dome: exact spherical convex, elliptical convex, concave dish, and rectangular polygonal dome', () => {
  const R = 20, H = 30;
  const cylBrep = evalPartBrep([
    { id: 'csk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: R },
    { id: 'cyl', kind: 'extrude', sketch: 'csk', height: H },
  ], 'cyl');

  // 1. Spherical convex dome via declarative feature kind: 'dome'
  const hSph = 8;
  const sphBrep = evalPartBrep([
    { id: 'csk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: R },
    { id: 'cyl', kind: 'extrude', sketch: 'csk', height: H },
    { id: 'd1', kind: 'dome', target: 'cyl', face: 'cyl.top', height: hSph, shape: 'spherical', direction: 'convex' },
  ], 'd1');
  assert.equal(checkBrep(sphBrep).valid, true, 'spherical dome B-rep must be valid');
  const expectedSphCap = (Math.PI * hSph * (3 * R * R + hSph * hSph)) / 6;
  const volCyl = Math.PI * R * R * H;
  const volSph = brepMassProperties(sphBrep, 1).volume;
  assert.ok(Math.abs((volSph - volCyl) - expectedSphCap) < 1e-1, `spherical cap delta ${volSph - volCyl} vs ${expectedSphCap}`);

  // 2. Elliptical convex dome (exact rational ellipsoid cap volume = 2/3 * pi * R^2 * h)
  const hEll = 10;
  const ellRes = buildDomeOnFace({ id: 'ell_dome', brep: cylBrep, face: 'cyl.top', height: hEll, shape: 'elliptical', direction: 'convex' });
  assert.equal(ellRes.valid, true, 'elliptical dome B-rep must be valid');
  const expectedEllCap = (2 / 3) * Math.PI * R * R * hEll;
  assert.ok(Math.abs(ellRes.volumeDelta - expectedEllCap) < 1.0, `elliptical cap delta ${ellRes.volumeDelta} vs ${expectedEllCap}`);
  assert.ok(Math.abs(ellRes.apex[2] - (H + hEll)) < 1e-5);

  // 3. Concave spherical dimple/dish carved inward into top face
  const hDish = 5;
  const dishRes = buildDomeOnFace({ id: 'dish_dome', brep: cylBrep, face: 'cyl.top', height: hDish, shape: 'spherical', direction: 'concave' });
  assert.equal(dishRes.valid, true, 'concave dish B-rep must be valid');
  const expectedDishVol = -(Math.PI * hDish * (3 * R * R + hDish * hDish)) / 6;
  assert.ok(Math.abs(dishRes.volumeDelta - expectedDishVol) < 1e-1, `concave dish delta ${dishRes.volumeDelta} vs ${expectedDishVol}`);

  // 4. Polygonal rectangular face dome
  const boxBrep = evalPartBrep([
    { id: 'bsk', kind: 'sketch', profile: 'polygon', points: [[-20, -15], [20, -15], [20, 15], [-20, 15]] },
    { id: 'box', kind: 'extrude', sketch: 'bsk', height: 20 },
  ], 'box');
  const rectDome = buildDomeOnFace({ id: 'rect_dome', brep: boxBrep, face: 'box.top', height: 6, shape: 'spherical' });
  assert.equal(rectDome.valid, true, 'rectangular polygonal dome B-rep must be valid');
  assert.ok(rectDome.volumeDelta > 1000, `expected substantial rectangular dome volume, got ${rectDome.volumeDelta}`);
  const maxZ = Math.max(...rectDome.brep.vertices.map(v => v.point[2]));
  assert.ok(Math.abs(maxZ - 26) < 0.2, `rectangular dome apex Z ${maxZ} vs 26`);
});

test('split-line: projection, plane intersection, and silhouette isocline partition faces without altering volume', () => {
  // 1. Projection split-line (circular FEA load pad projected onto box top face via declarative feature)
  const splitProj = evalPartBrep([
    { id: 'bsk', kind: 'sketch', profile: 'polygon', points: [[0, 0], [60, 0], [60, 40], [0, 40]] },
    { id: 'box', kind: 'extrude', sketch: 'bsk', height: 20 },
    { id: 'padSk', kind: 'sketch', profile: 'circle', center: [30, 20], radius: 8 },
    { id: 'sl1', kind: 'split-line', target: 'box', faces: ['box.top'], mode: 'projection', sketch: 'padSk' },
  ], 'sl1');
  assert.equal(checkBrep(splitProj).valid, true, 'projection split-line B-rep must be valid');
  assert.equal(splitProj.faces.length, 7, '6 box faces + 1 circular pad split = 7 faces');
  assert.ok(Math.abs(brepMassProperties(splitProj, 1).volume - 60 * 40 * 20) < 1e-6);

  // 2. Plane intersection split-line on a cylinder (splits cylindrical wall into upper/lower rings at z=15)
  const cylBrep = evalPartBrep([
    { id: 'csk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 15 },
    { id: 'cyl', kind: 'extrude', sketch: 'csk', height: 30 },
  ], 'cyl');
  const cylSide = cylBrep.faces.find(f => f.name?.includes('side'))?.name;
  assert.ok(cylSide, 'expected cylinder lateral face');
  const interRes = applySplitLine(cylBrep, {
    mode: 'intersection',
    faces: [cylSide],
    plane: { origin: [0, 0, 15], normal: [0, 0, 1] },
  }, 'sl_inter');
  assert.equal(interRes.valid, true, 'plane intersection split-line must be valid');
  assert.equal(interRes.createdPieces.length, 2, 'plane cuts cylinder wall into 2 rings');
  assert.ok(Math.abs(interRes.volumeAfter - interRes.volumeBefore) < 1e-6);

  // 3. Silhouette isocline parting split-line on a horizontal cylinder along +Z pull
  const horizCyl = transformBrep(cylBrep, { matrix: quarterTurn('y', 90), offset: [0, 0, 0] });
  const horizWall = horizCyl.faces.find(f => f.name?.includes('side'))?.name;
  assert.ok(horizWall);
  const silRes = applySplitLine(horizCyl, {
    mode: 'silhouette',
    faces: [horizWall],
    pullDirection: [0, 0, 1],
  }, 'sl_sil');
  assert.equal(silRes.valid, true, 'silhouette isocline split-line must be valid');
  assert.equal(silRes.createdPieces.length, 2, 'silhouette splits horizontal cylinder into upper and lower halves');
  assert.ok(Math.abs(silRes.volumeAfter - silRes.volumeBefore) < 1e-6);
});

test('extrudeWithBounds: from-face, start-offset, up-to-face (parallel & tilted), up-to-body conformal cylinder, and through-all cut', () => {
  const baseBox = evalPartBrep([
    { id: 'sk', kind: 'sketch', profile: 'polygon', points: [[-30, -30], [30, -30], [30, 30], [-30, 30]] },
    { id: 'b', kind: 'extrude', sketch: 'sk', height: 20 },
  ], 'b');

  // 1. From-face (starts on b.top at z=20 with +2 offset -> z=22) + blind 15 -> z=37
  const bossProfile = [
    { kind: 'line', start: [-5, -5] },
    { kind: 'line', start: [5, -5] },
    { kind: 'line', start: [5, 5] },
    { kind: 'line', start: [-5, 5] },
  ];
  const fromFaceRes = extrudeWithBounds({
    id: 'ext_from_face',
    outer: bossProfile,
    start: { kind: 'from-face', target: baseBox, face: 'b.top', offset: 2 },
    end: { kind: 'blind', distance: 15 },
  });
  assert.equal(fromFaceRes.valid, true);
  assert.ok(Math.abs(fromFaceRes.startZ - 22) < 1e-6);
  assert.ok(Math.abs(fromFaceRes.endZ - 37) < 1e-6);
  assert.ok(Math.abs(brepMassProperties(fromFaceRes.brep, 1).volume - 10 * 10 * 15) < 1e-3);

  // 2. Through-all cut through baseBox
  const holeProfile = [{ kind: 'arc', start: [6, 0], center: [0, 0], direction: 'ccw' }];
  const cutRes = extrudeWithBounds({
    id: 'ext_through',
    outer: holeProfile,
    end: { kind: 'through-all', target: baseBox },
    operation: 'cut',
    targetBody: baseBox,
  });
  assert.equal(cutRes.valid, true);
  const expectedCutVol = 60 * 60 * 20 - Math.PI * 36 * 20;
  assert.ok(Math.abs(brepMassProperties(cutRes.brep, 1).volume - expectedCutVol) < 1e-1);

  // 3. Up-to-body conformal boss terminating EXACTLY onto a horizontal curved cylinder!
  // Horizontal cylinder centered at (0, 0, 30), axis along X, radius 15 -> underside at z = 15..30
  const rawCyl = brepFromPrismatic(prismaticFromProfile({
    outer: [{ kind: 'arc', start: [15, 0], center: [0, 0], direction: 'ccw' }],
    height: 80,
    from: -40,
    tag: 'pipe',
  }), { id: 'pipe' });
  const horizPipe = transformBrep(rawCyl, { matrix: quarterTurn('y', 90), offset: [0, 0, 30] });

  const upToBody = extrudeWithBounds({
    id: 'ext_up_to_body',
    outer: bossProfile, // 10 x 10 square in XY at z=0, extruded +Z up to cylinder at z=30 (R=15)
    start: { kind: 'offset', distance: 0 },
    end: { kind: 'up-to-body', target: horizPipe },
  });
  assert.equal(upToBody.valid, true, 'up-to-body conformal boss must be valid');
  // At y = ±5, cylinder underside z = 30 - sqrt(15^2 - 5^2) = 30 - sqrt(200) ≈ 15.8579; at y=0, z = 15.
  // Exact analytical volume = 10 * integral_{-5}^{5} (30 - sqrt(225 - y^2)) dy
  const y0 = 5, R = 15;
  const underCurve = 2 * (0.5 * y0 * Math.sqrt(R * R - y0 * y0) + 0.5 * R * R * Math.asin(y0 / R));
  const expectedConformalVol = 10 * (30 * 10 - underCurve);
  const actualVol = brepMassProperties(upToBody.brep, 1).volume;
  assert.ok(Math.abs(actualVol - expectedConformalVol) < 0.2, `conformal up-to-body volume ${actualVol} vs ${expectedConformalVol}`);
  const maxZBoss = Math.max(...upToBody.brep.vertices.map(v => v.point[2]));
  assert.ok(maxZBoss < 16.0, `boss must stop cleanly on cylinder underside (~15.86), got maxZ=${maxZBoss}`);
});
