import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCadPart,
  outputOf,
  checkBrep,
  brepMassProperties,
  brepSurfaceArea,
  faceGeometry,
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

test('split-line (#5455): axial plane-intersection on upright, off-center, and tilted cylinders + refusals', () => {
  // 1. Center axial plane X = cx on Ø44x40 off-origin cylinder (splits both half-cylinders into 4 quarter-cylinders)
  const R1 = 22, H1 = 40, cx1 = 10, cy1 = -5;
  const cyl44 = evalPartBrep([
    { id: 'csk', kind: 'sketch', profile: 'circle', center: [cx1, cy1], radius: R1 },
    { id: 'cyl', kind: 'extrude', sketch: 'csk', height: H1 },
  ], 'cyl');
  const sideNames44 = cyl44.faces.filter(f => faceGeometry(f).kind === 'cylinder').map(f => f.name);
  assert.equal(sideNames44.length, 2, 'prismatic cylinder has 2 half-cylinder faces');

  const centerSplit = applySplitLine(cyl44, {
    mode: 'intersection',
    faces: sideNames44,
    plane: { origin: [cx1, cy1, 0], normal: [1, 0, 0] },
  }, 'sl_axial_center');
  assert.equal(centerSplit.valid, true, 'center axial split-line must pass strict checkBrep');
  assert.equal(checkBrep(centerSplit.brep, { strict: true }).valid, true);
  assert.equal(centerSplit.createdPieces.length, 4, 'X = cx splits 2 half-cylinders into 4 quarter-cylinders');
  const cylFaces44 = centerSplit.brep.faces.filter(f => faceGeometry(f).kind === 'cylinder');
  assert.equal(cylFaces44.length, 4);
  assert.ok(cylFaces44.every(f => f.analytic?.kind === 'cylinder'), 'all sub-faces retain analytic cylinder descriptor');
  const expectedCylArea44 = 2 * Math.PI * R1 * H1;
  const expectedTotalArea44 = expectedCylArea44 + 2 * Math.PI * R1 * R1;
  assert.ok(Math.abs(brepSurfaceArea(centerSplit.brep) - expectedTotalArea44) < 1e-3, 'total surface area preserved');
  assert.ok(Math.abs(centerSplit.volumeAfter - centerSplit.volumeBefore) < 1e-6, 'volume unchanged');

  // 2. Off-center axial plane X = R/2 on Ø30x40 cylinder (1 generator per half-cylinder -> 4 sub-faces: two 60° + two 120°)
  const R2 = 15, H2 = 40;
  const cyl30 = evalPartBrep([
    { id: 'csk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: R2 },
    { id: 'cyl', kind: 'extrude', sketch: 'csk', height: H2 },
  ], 'cyl');
  const sideNames30 = cyl30.faces.filter(f => faceGeometry(f).kind === 'cylinder').map(f => f.name);
  const offCenterX = applySplitLine(cyl30, {
    mode: 'intersection',
    faces: sideNames30,
    plane: { origin: [R2 / 2, 0, 0], normal: [1, 0, 0] },
  }, 'sl_axial_off_x');
  assert.equal(offCenterX.valid, true);
  assert.equal(checkBrep(offCenterX.brep, { strict: true }).valid, true);
  assert.equal(offCenterX.brep.faces.filter(f => faceGeometry(f).kind === 'cylinder').length, 4);
  const expectedTotalArea30 = 2 * Math.PI * R2 * H2 + 2 * Math.PI * R2 * R2;
  assert.ok(Math.abs(brepSurfaceArea(offCenterX.brep) - expectedTotalArea30) < 1e-3);

  // 3. Off-center axial plane Y = R/2 on Ø30x40 cylinder (2 generators on Y>=0 half-cylinder -> 3 pieces; 0 on Y<=0 half -> untouched!)
  const offCenterY = applySplitLine(cyl30, {
    mode: 'intersection',
    faces: sideNames30,
    plane: { origin: [0, R2 / 2, 0], normal: [0, 1, 0] },
  }, 'sl_axial_off_y');
  assert.equal(offCenterY.valid, true);
  assert.equal(checkBrep(offCenterY.brep, { strict: true }).valid, true);
  assert.equal(offCenterY.brep.faces.filter(f => faceGeometry(f).kind === 'cylinder').length, 4, '3 pieces on Y>=0 + 1 untouched Y<=0 = 4 cylinder faces');
  assert.ok(Math.abs(brepSurfaceArea(offCenterY.brep) - expectedTotalArea30) < 1e-3);

  // 4. Tilted off-origin cylinder (axis [0.6, 0, 0.8], origin [25, -18, 12]) split by axial plane (n = [-0.8, 0, 0.6], cos = 0)
  const tiltedCyl = transformBrep(cyl30, {
    matrix: [
      0.8, 0, 0.6,
      0, 1, 0,
      -0.6, 0, 0.8,
    ],
    offset: [25, -18, 12],
  });
  const tiltedSides = tiltedCyl.faces.filter(f => faceGeometry(f).kind === 'cylinder').map(f => f.name);
  const tiltedSplit = applySplitLine(tiltedCyl, {
    mode: 'intersection',
    faces: tiltedSides,
    plane: { origin: [25, -18, 12], normal: [-0.8, 0, 0.6] },
  }, 'sl_axial_tilted');
  assert.equal(tiltedSplit.valid, true);
  assert.equal(checkBrep(tiltedSplit.brep, { strict: true }).valid, true);
  assert.equal(tiltedSplit.brep.faces.filter(f => faceGeometry(f).kind === 'cylinder').length, 4);
  assert.ok(Math.abs(brepSurfaceArea(tiltedSplit.brep) - expectedTotalArea30) < 1e-3);
  assert.ok(Math.abs(tiltedSplit.volumeAfter - tiltedSplit.volumeBefore) < 1e-5);

  // 5. Refusals: tangent (|d| = R), non-intersecting (|d| > R), oblique (45°), and non-finite plane
  assert.throws(() => applySplitLine(cyl30, {
    mode: 'intersection',
    faces: sideNames30,
    plane: { origin: [R2, 0, 0], normal: [1, 0, 0] },
  }), /SPLIT_LINE_NO_INTERSECTION/);
  assert.throws(() => applySplitLine(cyl30, {
    mode: 'intersection',
    faces: sideNames30,
    plane: { origin: [R2 + 5, 0, 0], normal: [1, 0, 0] },
  }), /SPLIT_LINE_NO_INTERSECTION/);
  assert.throws(() => applySplitLine(cyl30, {
    mode: 'intersection',
    faces: sideNames30,
    plane: { origin: [0, 0, 20], normal: [1, 0, 1] },
  }), /SPLIT_LINE_OBLIQUE_CYLINDER/);
  assert.throws(() => applySplitLine(cyl30, {
    mode: 'intersection',
    faces: sideNames30,
    plane: { origin: [NaN, 0, 0], normal: [1, 0, 0] },
  }), /SPLIT_LINE_INVALID_PLANE/);
});

test('offset-face (#5455): outward pad (+2 mm) and inward relief (-1 mm) on 1/4 cylindrical sub-faces', () => {
  const R = 22, H = 40;
  const volCyl = Math.PI * R * R * H;
  const baseFeatures = [
    { id: 'csk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: R },
    { id: 'cyl', kind: 'extrude', sketch: 'csk', height: H },
  ];
  const baseCyl = evalPartBrep(baseFeatures, 'cyl');
  const sideNames = baseCyl.faces.filter(f => faceGeometry(f).kind === 'cylinder').map(f => f.name);

  // A. Quarter-cylinder from silhouette split-line -> offset-face +2 mm & -1 mm
  const silFeatures = [
    ...baseFeatures,
    { id: 'sl', kind: 'split-line', target: 'cyl', faces: sideNames, mode: 'silhouette', pull: [1, 0, 0] },
  ];
  const silBrep = evalPartBrep(silFeatures, 'sl');
  const quarterFace = silBrep.faces.find(f => faceGeometry(f).kind === 'cylinder')?.name;
  assert.ok(quarterFace, 'expected quarter-cylinder face after silhouette split');

  for (const dr of [2, -1]) {
    const offBrep = evalPartBrep([
      ...silFeatures,
      { id: 'off', kind: 'offset-face', target: 'sl', face: quarterFace, distance: dr },
    ], 'off');
    assert.equal(checkBrep(offBrep, { strict: true }).valid, true, `silhouette quarter-cylinder offset ${dr} mm must be strict-valid`);
    const expectedDelta = (Math.PI / 4) * ((R + dr) * (R + dr) - R * R) * H;
    const actualDelta = brepMassProperties(offBrep, 1).volume - volCyl;
    assert.ok(
      Math.abs(actualDelta - expectedDelta) < 0.05,
      `silhouette offset ${dr} mm volume delta ${actualDelta.toFixed(4)} vs exact ${expectedDelta.toFixed(4)}`,
    );
  }

  // B. Quarter-cylinder from axial plane-intersection split-line (X = 0) on Ø30x40 -> offset-face +2 mm & -1 mm
  const R2 = 15, H2 = 40;
  const volCyl2 = Math.PI * R2 * R2 * H2;
  const cyl30Features = [
    { id: 'csk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: R2 },
    { id: 'cyl', kind: 'extrude', sketch: 'csk', height: H2 },
  ];
  const cyl30 = evalPartBrep(cyl30Features, 'cyl');
  const sideNames30 = cyl30.faces.filter(f => faceGeometry(f).kind === 'cylinder').map(f => f.name);
  const axialFeatures = [
    ...cyl30Features,
    { id: 'sl', kind: 'split-line', target: 'cyl', faces: sideNames30, mode: 'intersection', plane: { origin: [0, 0, 0], normal: [1, 0, 0] } },
  ];
  const axialBrep = evalPartBrep(axialFeatures, 'sl');
  const axialQuarter = axialBrep.faces.find(f => faceGeometry(f).kind === 'cylinder')?.name;
  assert.ok(axialQuarter);

  for (const dr of [2, -1]) {
    const offBrep = evalPartBrep([
      ...axialFeatures,
      { id: 'off', kind: 'offset-face', target: 'sl', face: axialQuarter, distance: dr },
    ], 'off');
    assert.equal(checkBrep(offBrep, { strict: true }).valid, true, `axial quarter-cylinder offset ${dr} mm must be strict-valid`);
    const expectedDelta = (Math.PI / 4) * ((R2 + dr) * (R2 + dr) - R2 * R2) * H2;
    const actualDelta = brepMassProperties(offBrep, 1).volume - volCyl2;
    assert.ok(
      Math.abs(actualDelta - expectedDelta) < 0.05,
      `axial offset ${dr} mm volume delta ${actualDelta.toFixed(4)} vs exact ${expectedDelta.toFixed(4)}`,
    );
  }

  // C. Off-center Y = R2/2 split produces a 180° untouched half-cylinder (exercises sweep > 0.9*pi branch!)
  //    and 30°/120° pieces; offset the 180° half-cylinder by +2 mm and -1 mm
  const offYFeatures = [
    ...cyl30Features,
    { id: 'sl', kind: 'split-line', target: 'cyl', faces: sideNames30, mode: 'intersection', plane: { origin: [0, R2 / 2, 0], normal: [0, 1, 0] } },
  ];
  const offYBrep = evalPartBrep(offYFeatures, 'sl');
  // Find the untouched 180° half-cylinder face (retains its original name from sideNames30)
  const halfCylFace = offYBrep.faces.find(f => sideNames30.includes(f.name))?.name;
  assert.ok(halfCylFace, 'expected untouched 180° half-cylinder face on Y <= 0');
  for (const dr of [2, -1]) {
    const offHalf = evalPartBrep([
      ...offYFeatures,
      { id: 'off', kind: 'offset-face', target: 'sl', face: halfCylFace, distance: dr },
    ], 'off');
    assert.equal(checkBrep(offHalf, { strict: true }).valid, true, `180° half-cylinder offset ${dr} mm must be strict-valid`);
    const expectedDelta = (Math.PI / 2) * ((R2 + dr) * (R2 + dr) - R2 * R2) * H2;
    const actualDelta = brepMassProperties(offHalf, 1).volume - volCyl2;
    assert.ok(
      Math.abs(actualDelta - expectedDelta) < 0.05,
      `180° half-cylinder offset ${dr} mm volume delta ${actualDelta.toFixed(4)} vs exact ${expectedDelta.toFixed(4)}`,
    );
  }

  // D. Refusal when inward offset crosses cylinder axis (-R2)
  assert.throws(() => evalPartBrep([
    ...axialFeatures,
    { id: 'off', kind: 'offset-face', target: 'sl', face: axialQuarter, distance: -R2 },
  ], 'off'), /cylinder axis/i);
});
