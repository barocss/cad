import assert from 'node:assert/strict';
import test from 'node:test';
import {
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  loadCadPart,
  rayHit,
  saveCadPart,
  tessellateBrep,
  triangleBvh,
} from '../dist/index.js';
import { offsetPerpendicularCylinders } from '../scripts/rb/oracle-cylinder-pair.mjs';

function buildObliqueCrossBore({
  height = 44,
  R = 12,
  r = 3,
  angleDeg = 60,
  d = 0,
  barrel = 2,
  floor = 3,
  ceiling = 2.5,
  bore = 1.5,
  open = ['n1.top'],
  place = false,
} = {}) {
  const features = [
    { id: 'n0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: R },
    { id: 'n1', kind: 'extrude', sketch: 'n0', height, from: -height / 2 },
    { id: 'n2', kind: 'sketch', profile: 'circle', center: [d, 0], radius: r },
    { id: 'n3', kind: 'extrude', sketch: 'n2', height: 96, from: -48 },
    { id: 'n4', kind: 'rotate', target: 'n3', axis: 'x', angle: angleDeg, pivot: [0, 0, 0] },
    { id: 'n5', kind: 'difference', target: 'n1', tool: 'n4' },
  ];
  let target = 'n5';
  if (place) {
    features.push(
      { id: 'n5r', kind: 'rotate', target: 'n5', axis: 'y', angle: 25, pivot: [0, 0, 0] },
      { id: 'n5t', kind: 'translate', target: 'n5r', offset: [15, -8, 12] },
    );
    target = 'n5t';
  }
  const walls = {
    'n1.side0': barrel,
    'n3.side0': bore,
    ...(open.includes('n1.bottom') ? {} : { 'n1.bottom': floor }),
    ...(open.includes('n1.top') ? {} : { 'n1.top': ceiling }),
  };
  features.push({ id: 'n6', kind: 'shell-walls', target, open, walls });
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features,
  });
}

function expectedObliqueVolume({ height = 44, R = 12, r = 3, angleDeg = 60, d = 0, barrel = 2, floor = 3, ceiling = 2.5, bore = 1.5, open = ['n1.top'] }) {
  const sinA = Math.sin((angleDeg * Math.PI) / 180);
  const stockVol = height * Math.PI * R * R - offsetPerpendicularCylinders(R, r, d) / sinA;
  const cavH = height - (open.includes('n1.bottom') ? 0 : floor) - (open.includes('n1.top') ? 0 : ceiling);
  const rIn = R - barrel;
  const boreOut = r + bore;
  const cavVol = cavH * Math.PI * rIn * rIn - offsetPerpendicularCylinders(rIn, boreOut, d) / sinA;
  return stockVol - cavVol;
}

function near(actual, target, tol) {
  assert.ok(Math.abs(actual - target) <= tol, `expected ${target} ± ${tol}, got ${actual} (diff=${Math.abs(actual - target)})`);
}

test('oblique intersecting and skew cross-bored housings satisfy strict B-rep, genus-2, ray-probe walls, and analytic quadrature volume', () => {
  const cases = [
    { angleDeg: 60, d: 0, barrel: 2, floor: 3, bore: 1.5 },
    { angleDeg: 60, d: 1.5, barrel: 2, floor: 3, bore: 1 },
    { angleDeg: 60, d: -1.5, barrel: 2.5, floor: 3, bore: 1 },
    { angleDeg: 45, d: 0, barrel: 2, floor: 3, bore: 1 },
    { angleDeg: 45, d: 1, barrel: 2, floor: 3, bore: 1 },
  ];
  for (const cfg of cases) {
    const snap = buildObliqueCrossBore({ ...cfg, open: ['n1.top'] });
    const { brep } = snap.outputs[0];
    const check = checkBrep(brep, { strict: true, pcurveSamples: 7 });
    assert.equal(check.valid, true, `case ${JSON.stringify(cfg)} failed: ${JSON.stringify(check.issues)}`);
    assert.equal(brep.bodies.length, 1);
    assert.equal(brep.shells.length, 1);
    assert.equal(brep.shells[0].closed, true);
    assert.equal(check.topology[0].genus, 2);

    const expected = expectedObliqueVolume({ ...cfg, open: ['n1.top'] });
    near(brepMassProperties(brep, 1).volume, expected, 1e-6);

    // Verify independent ray-cast wall thicknesses on outer barrel, bottom floor, and bore sleeve
    const mesh = tessellateBrep(brep, { segmentsPerQuarter: 28 });
    const tree = triangleBvh(mesh.positions, mesh.indices);
    // Outer barrel wall thickness near top (z = 19, well above oblique bore exit)
    near(rayHit(tree, [11.95, 0, 19], [-1, 0, 0]) + 0.05, cfg.barrel, 0.03);
    // Floor wall thickness near bottom (x = 5, y = 0, z = -21.95)
    near(rayHit(tree, [5, 0, -21.95], [0, 0, 1]) + 0.05, cfg.floor, 0.03);
    // Open top drops straight down to inner floor at z = -22 + floor (distance from z=24 is 46 - floor)
    near(rayHit(tree, [8, 0, 24], [0, 0, -1]), 46 - cfg.floor, 0.03);

    // Native Save / Fresh Open round-trip
    const saved = saveCadPart(snap);
    const loaded = loadCadPart(saved).outputs[0];
    assert.equal(checkBrep(loaded.brep, { strict: true, pcurveSamples: 7 }).valid, true);
    near(brepMassProperties(loaded.brep, 1).volume, expected, 1e-6);
  }
});

test('closed (2-shell) and through-open (both caps open, genus-3) oblique skew cross-bores preserve strict validity and exact volume', () => {
  // 1. Closed 2-shell oblique skew cross-bore (per-face barrel, bore, floor, ceiling)
  const closedCfg = { angleDeg: 60, d: 1, barrel: 2, floor: 3, ceiling: 2.5, bore: 1, open: [] };
  const closedSnap = buildObliqueCrossBore(closedCfg);
  const closedBrep = closedSnap.outputs[0].brep;
  const closedCheck = checkBrep(closedBrep, { strict: true, pcurveSamples: 7 });
  assert.equal(closedCheck.valid, true, JSON.stringify(closedCheck.issues));
  assert.equal(closedBrep.shells.length, 2);
  assert.equal(closedCheck.topology[0].genus, 2);
  near(brepMassProperties(closedBrep, 1).volume, expectedObliqueVolume(closedCfg), 1e-6);

  // 2. Both caps open through-sleeve with oblique cross-bore (genus-3)
  const throughCfg = { angleDeg: 60, d: 0, barrel: 2, bore: 1.5, open: ['n1.top', 'n1.bottom'] };
  const throughBrep = buildObliqueCrossBore(throughCfg).outputs[0].brep;
  const throughCheck = checkBrep(throughBrep, { strict: true, pcurveSamples: 7 });
  assert.equal(throughCheck.valid, true, JSON.stringify(throughCheck.issues));
  assert.equal(throughBrep.shells.length, 1);
  assert.equal(throughCheck.topology[0].genus, 3);
  near(brepMassProperties(throughBrep, 1).volume, expectedObliqueVolume(throughCfg), 1e-6);

  // 3. Rigidly rotated & translated 3D placement preserves exact volume & strict validity
  const placedCfg = { angleDeg: 60, d: 1, barrel: 2, floor: 3, bore: 1, open: ['n1.top'], place: true };
  const placedBrep = buildObliqueCrossBore(placedCfg).outputs[0].brep;
  const placedCheck = checkBrep(placedBrep, { strict: true, pcurveSamples: 7 });
  assert.equal(placedCheck.valid, true, JSON.stringify(placedCheck.issues));
  assert.equal(placedCheck.topology[0].genus, 2);
  near(brepMassProperties(placedBrep, 1).volume, expectedObliqueVolume(placedCfg), 1e-6);
});

test('oblique and skew cross-bores return typed WALL_TOO_THIN and OFFSET_FOLDS refusals before Boolean trimming', () => {
  // 1. Oblique 45° floor tip collision: R_in=10, r_out=4 -> zMax = 10 + 4*sqrt(2) = 15.65685 mm.
  // On height=44 (bottom=-22), floor=6.5 -> start=-15.5 > -15.657 -> collides with oblique bore tip!
  assert.throws(
    () => buildObliqueCrossBore({ angleDeg: 45, d: 0, barrel: 2, floor: 6.5, bore: 1, open: ['n1.top'] }),
    err => err?.code === 'WALL_TOO_THIN' && /n1\.bottom/.test(err.message) && /n3\.side0/.test(err.message),
  );

  // 2. Oblique 45° closed ceiling tip collision: ceiling=6.5 -> end=15.5 < 15.657 -> collides with oblique bore tip!
  assert.throws(
    () => buildObliqueCrossBore({ angleDeg: 45, d: 0, barrel: 2, floor: 3, ceiling: 6.5, bore: 1, open: [] }),
    err => err?.code === 'WALL_TOO_THIN' && /n1\.top/.test(err.message) && /n3\.side0/.test(err.message),
  );

  // 3. Radial skew collision: R_in=12-6.5=5.5, |d|=1.5, r_out=3+1=4 -> clearance = 5.5 - 1.5 - 4 = 0 -> WALL_TOO_THIN!
  assert.throws(
    () => buildObliqueCrossBore({ angleDeg: 60, d: 1.5, barrel: 6.5, floor: 3, bore: 1, open: ['n1.top'] }),
    err => err?.code === 'WALL_TOO_THIN' && /n1\.side0/.test(err.message) && /n3\.side0/.test(err.message),
  );

  // 4. Folded outer barrel (barrel >= R = 12)
  assert.throws(
    () => buildObliqueCrossBore({ angleDeg: 60, d: 0, barrel: 13, floor: 3, bore: 1, open: ['n1.top'] }),
    { code: 'OFFSET_FOLDS' },
  );
});
