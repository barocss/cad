import assert from 'node:assert/strict';
import test from 'node:test';
import {
  booleanAnalytic,
  brepFromPrismatic,
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  faceGeometry,
  groupLogicalFaces,
  massPropertiesOf,
  measureFaceWallThicknesses,
  perFaceShell,
  prismaticFromProfile,
  rayHit,
  tessellateBrep,
  transformBrep,
  triangleBvh,
} from '../dist/index.js';
import { createBoxBrep, createCylinderBrep, createExtrudedBrep } from '../dist/api/index.js';

const partDoc = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
const evalPart = features => evaluateCadPart(partDoc(features));

function buildExpectSigs(brep) {
  const sigs = {};
  for (const face of brep.faces) {
    const g = faceGeometry(face);
    sigs[face.name] = g.kind === 'plane'
      ? { kind: 'plane', at: g.o, dir: g.n, size: 1 }
      : { kind: 'curved', at: g.c, dir: null, size: 1, ...(g.kind === 'cylinder' ? { radius: g.r } : {}) };
  }
  return sigs;
}

const near = (actual, expected, tol = 1e-6, label = '') => {
  assert.ok(
    Number.isFinite(actual) && Math.abs(actual - expected) <= tol,
    `${label ? `${label}: ` : ''}expected ${expected}, got ${actual} (diff ${Math.abs(actual - expected)})`,
  );
};

function assertStrictSolid(part, expectedShells) {
  const brep = part.brep;
  assert.ok(brep, 'expected evaluated B-rep');
  const report = checkBrep(brep, { strict: true });
  assert.ok(report.valid, `strict checkBrep failed: ${report.issues.join('; ')}`);
  assert.equal(brep.bodies.length, 1);
  assert.equal(brep.bodies[0].kind, 'solid');
  assert.equal(brep.shells.length, expectedShells);
  assert.ok(brep.shells.every(s => s.closed));
  return report;
}

function assertWallRayOracles(originalBrep, resultBrep, walls, open, maxErr = 0.08) {
  const measured = measureFaceWallThicknesses(originalBrep, resultBrep, walls, open);
  for (const [face, target] of Object.entries(walls)) {
    const entry = measured[face];
    assert.ok(entry, `missing thickness measurement for ${face}`);
    assert.ok(
      Number.isFinite(entry.measured) && entry.error <= maxErr,
      `wall thickness oracle mismatch on ${face}: measured=${entry.measured}, target=${target}, err=${entry.error}`,
    );
  }
}

function capsuleFeatures() {
  return [
    {
      id: 'sk',
      kind: 'sketch',
      profile: 'loop',
      segments: [
        { kind: 'arc', start: [0, -10], center: [0, 0], direction: 'ccw' },
        { kind: 'line', start: [10, 0] },
        { kind: 'arc', start: [10, 40], center: [0, 40], direction: 'ccw' },
        { kind: 'line', start: [0, 50] },
      ],
    },
    { id: 'rev', kind: 'revolve', sketch: 'sk', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
  ];
}

// ============================================================================
// 1. Placed & Unplaced Capsule Per-Face Shell
// ============================================================================

test('placed capsule supports independent hemisphere and barrel thicknesses (closed & open)', () => {
  const features = [
    ...capsuleFeatures(),
    { id: 'mv', kind: 'translate', target: 'rev', offset: [30, -15, 25] },
    { id: 'rot', kind: 'rotate', target: 'mv', axis: 'z', angle: 35, pivot: [30, -15, 25] },
  ];
  const basePart = evalPart(features).outputs[0];
  const groups = groupLogicalFaces(basePart.brep).groups.map(g => g.name).sort();
  assert.deepEqual(groups, ['rev.side0', 'rev.side1', 'rev.side2']);

  // Closed placed capsule with distinct wall on each face.
  const closedWalls = { 'rev.side0': 4, 'rev.side1': 2, 'rev.side2': 3 };
  const closedPart = evalPart([
    ...features, { id: 'sh', kind: 'shell-walls', target: 'rot', open: [], walls: closedWalls },
  ]).outputs[0];
  assertStrictSolid(closedPart, 2);
  const vClosedExpected = Math.PI * (
    (10 ** 2 * 40 + (4 / 3) * 10 ** 3)
    - (8 ** 2 * 40 + (2 / 3) * 6 ** 3 + (2 / 3) * 7 ** 3)
  );
  near(massPropertiesOf(closedPart).volume, vClosedExpected, 1e-7, 'closed placed capsule volume');
  assertWallRayOracles(basePart.brep, closedPart.brep, closedWalls, []);

  // Top hemisphere open (side2), unequal lower dome (side0 = 4) and barrel (side1 = 2).
  const openTopWalls = { 'rev.side0': 4, 'rev.side1': 2 };
  const openTopPart = evalPart([
    ...features, { id: 'sh', kind: 'shell-walls', target: 'rot', open: ['rev.side2'], walls: openTopWalls },
  ]).outputs[0];
  assertStrictSolid(openTopPart, 1);
  const vOpenTopExpected = Math.PI * ((2 / 3) * (10 ** 3 - 6 ** 3) + (10 ** 2 - 8 ** 2) * 40);
  near(massPropertiesOf(openTopPart).volume, vOpenTopExpected, 1e-7, 'top-open placed capsule volume');
  assertWallRayOracles(basePart.brep, openTopPart.brep, openTopWalls, ['rev.side2']);

  // Both hemispheres open (`side0` + `side2`) with asymmetric barrel `side1 = 3`.
  const through = evalPart([
    ...features, { id: 'sh', kind: 'shell-walls', target: 'rot', open: ['rev.side0', 'rev.side2'], walls: { 'rev.side1': 3 } },
  ]).outputs[0];
  assertStrictSolid(through, 1);
  near(massPropertiesOf(through).volume, Math.PI * (10 ** 2 - 7 ** 2) * 40, 1e-7, 'through placed capsule volume');
  assertWallRayOracles(basePart.brep, through.brep, { 'rev.side1': 3 }, ['rev.side0', 'rev.side2']);
});

test('capsule per-face Shell refuses radial folds, near-radius cores, disconnected barrel openings, and seam halves', () => {
  const base = capsuleFeatures();
  assert.throws(
    () => evalPart([...base, { id: 'sh', kind: 'shell-walls', target: 'rev', open: ['rev.side2'], walls: { 'rev.side0': 10, 'rev.side1': 2 } }]),
    err => /OFFSET_FOLDS/.test(err.message),
  );
  assert.throws(
    () => evalPart([...base, { id: 'sh', kind: 'shell-walls', target: 'rev', open: ['rev.side2'], walls: { 'rev.side0': 2, 'rev.side1': 9.995 } }]),
    err => /WALL_NEAR_RADIUS/.test(err.message),
  );
  assert.throws(
    () => evalPart([...base, { id: 'sh', kind: 'shell-walls', target: 'rev', open: ['rev.side1'], walls: { 'rev.side0': 2, 'rev.side2': 2 } }]),
    err => /SHELL_DISCONNECTED/.test(err.message),
  );
  assert.throws(
    () => evalPart([...base, { id: 'sh', kind: 'shell-walls', target: 'rev', open: ['rev.side2#1'], walls: { 'rev.side0': 2, 'rev.side1': 2 } }]),
    err => err.code === 'SELECTION' || /seam half/i.test(err.message),
  );
});

// ============================================================================
// 2. Cylinders (Closed, Open Top/Bottom/Through, Placed/Rotated, Refusals)
// ============================================================================

test('cylinders (upright & rotated) support per-face floor/ceiling/radial wall and reject axial/radial collapse', () => {
  const R = 12, H = 30;
  const features = [
    { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: R },
    { id: 'cyl', kind: 'extrude', sketch: 'sk', height: H },
    { id: 'rot', kind: 'rotate', target: 'cyl', axis: 'x', angle: 28, pivot: [0, 0, 0] },
  ];
  const baseBrep = evalPart(features).outputs[0].brep;

  const closedWalls = { 'cyl.bottom': 5, 'cyl.top': 3, 'cyl.side0': 2.5 };
  const closed = evalPart([...features, { id: 'sh', kind: 'shell-walls', target: 'rot', open: [], walls: closedWalls }]).outputs[0];
  assertStrictSolid(closed, 2);
  near(massPropertiesOf(closed).volume, Math.PI * (R ** 2 * H - (R - 2.5) ** 2 * (H - 5 - 3)), 1e-6, 'closed placed cylinder');
  assertWallRayOracles(baseBrep, closed.brep, closedWalls, []);

  const openTopWalls = { 'cyl.bottom': 6, 'cyl.side0': 2 };
  const openTop = evalPart([...features, { id: 'sh', kind: 'shell-walls', target: 'rot', open: ['cyl.top'], walls: openTopWalls }]).outputs[0];
  assertStrictSolid(openTop, 1);
  near(massPropertiesOf(openTop).volume, Math.PI * (R ** 2 * H - (R - 2) ** 2 * (H - 6)), 1e-6, 'top-open placed cylinder');
  assertWallRayOracles(baseBrep, openTop.brep, openTopWalls, ['cyl.top']);

  const tube = evalPart([...features, { id: 'sh', kind: 'shell-walls', target: 'rot', open: ['cyl.bottom', 'cyl.top'], walls: { 'cyl.side0': 3 } }]).outputs[0];
  assertStrictSolid(tube, 1);
  near(massPropertiesOf(tube).volume, Math.PI * (R ** 2 - (R - 3) ** 2) * H, 1e-6, 'open cylinder tube');

  assert.throws(
    () => evalPart([...features, { id: 'sh', kind: 'shell-walls', target: 'rot', open: ['cyl.top'], walls: { 'cyl.bottom': 4, 'cyl.side0': 12 } }]),
    err => /OFFSET_FOLDS/.test(err.message),
  );
  assert.throws(
    () => evalPart([...features, { id: 'sh', kind: 'shell-walls', target: 'rot', open: [], walls: { 'cyl.bottom': 15, 'cyl.top': 15, 'cyl.side0': 2 } }]),
    err => /SHELL_NO_HOLLOW/.test(err.message),
  );
  assert.throws(
    () => evalPart([...features, { id: 'sh', kind: 'shell-walls', target: 'rot', open: ['cyl.side0'], walls: { 'cyl.bottom': 3, 'cyl.top': 3 } }]),
    err => /SHELL_DISCONNECTED/.test(err.message),
  );
});

// ============================================================================
// 3. Polygons & Extruded Prisms (Hexagon, Triangle, L-Prism, Racetrack, Holed)
// ============================================================================

test('regular & asymmetric hexagon prism (upright & placed) with unequal side and cap thicknesses', () => {
  const R = 20, H = 24;
  const pts = Array.from({ length: 6 }, (_, i) => {
    const a = (i * Math.PI) / 3;
    return [R * Math.cos(a), R * Math.sin(a)];
  });
  const features = [
    { id: 'sk', kind: 'sketch', profile: 'polygon', points: pts },
    { id: 'hex', kind: 'extrude', sketch: 'sk', height: H },
    { id: 'mv', kind: 'translate', target: 'hex', offset: [10, 5, -3] },
    { id: 'rot', kind: 'rotate', target: 'mv', axis: 'y', angle: 22, pivot: [10, 5, -3] },
  ];
  const base = evalPart(features).outputs[0].brep;
  const walls = {
    'hex.bottom': 3,
    'hex.side0': 1.5,
    'hex.side1': 2.5,
    'hex.side2': 2.0,
    'hex.side3': 3.5,
    'hex.side4': 1.8,
    'hex.side5': 2.8,
  };
  const shelled = evalPart([...features, { id: 'sh', kind: 'shell-walls', target: 'rot', open: ['hex.top'], walls }]).outputs[0];
  assertStrictSolid(shelled, 1);
  assertWallRayOracles(base, shelled.brep, walls, ['hex.top']);

  const sideOpenWalls = {
    'hex.bottom': 3,
    'hex.side1': 2,
    'hex.side2': 2.5,
    'hex.side3': 3,
    'hex.side4': 2.2,
    'hex.side5': 1.8,
  };
  const sideOpen = evalPart([...features, { id: 'sh', kind: 'shell-walls', target: 'rot', open: ['hex.top', 'hex.side0'], walls: sideOpenWalls }]).outputs[0];
  assertStrictSolid(sideOpen, 1);
  assertWallRayOracles(base, sideOpen.brep, sideOpenWalls, ['hex.top', 'hex.side0']);
});

test('equilateral triangle prism unequal walls + skew pinch-out collapse refusal', () => {
  const pts = [[0, 0], [30, 0], [15, 15 * Math.sqrt(3)]];
  const baseFeatures = [
    { id: 'sk', kind: 'sketch', profile: 'polygon', points: pts },
    { id: 'tri', kind: 'extrude', sketch: 'sk', height: 20 },
  ];
  const base = evalPart(baseFeatures).outputs[0].brep;
  const walls = { 'tri.bottom': 2.5, 'tri.side0': 1.5, 'tri.side1': 2.2, 'tri.side2': 3.0 };
  const res = evalPart([...baseFeatures, { id: 'sh', kind: 'shell-walls', target: 'tri', open: ['tri.top'], walls }]).outputs[0];
  assertStrictSolid(res, 1);
  assertWallRayOracles(base, res.brep, walls, ['tri.top']);

  // 10 + 10 + 1 = 21 < 3 * r_in (25.98): still valid positive inner cavity!
  const tightValid = evalPart([...baseFeatures, {
    id: 'sh', kind: 'shell-walls', target: 'tri', open: ['tri.top'],
    walls: { 'tri.bottom': 2, 'tri.side0': 10, 'tri.side1': 10, 'tri.side2': 1 },
  }]).outputs[0];
  assertStrictSolid(tightValid, 1);

  // 13 + 13 + 1 = 27 > 3 * r_in (25.98): genuinely pinches out the triangle cavity!
  assert.throws(
    () => evalPart([...baseFeatures, {
      id: 'sh', kind: 'shell-walls', target: 'tri', open: ['tri.top'],
      walls: { 'tri.bottom': 2, 'tri.side0': 13, 'tri.side1': 13, 'tri.side2': 1 },
    }]),
    err => /SHELL_NO_HOLLOW|WALL_TOO_THIN/.test(err.message),
  );
});

test('concave L-prism per-face Sharp & Arc joins, unequal arm thicknesses, and unequal-concave-corner Arc refusal', () => {
  const lPts = [[0, 0], [40, 0], [40, 15], [15, 15], [15, 35], [0, 35]];
  const baseFeatures = [
    { id: 'sk', kind: 'sketch', profile: 'polygon', points: lPts },
    { id: 'lbody', kind: 'extrude', sketch: 'sk', height: 20 },
  ];
  const base = evalPart(baseFeatures).outputs[0].brep;

  const sharpWalls = {
    'lbody.bottom': 3,
    'lbody.side0': 2,
    'lbody.side1': 2.5,
    'lbody.side2': 1.5,
    'lbody.side3': 2.0,
    'lbody.side4': 3.0,
    'lbody.side5': 1.8,
  };
  const sharp = evalPart([...baseFeatures, { id: 'sh', kind: 'shell-walls', target: 'lbody', open: ['lbody.top'], join: 'sharp', walls: sharpWalls }]).outputs[0];
  assertStrictSolid(sharp, 1);
  assertWallRayOracles(base, sharp.brep, sharpWalls, ['lbody.top']);

  const arcValidWalls = { ...sharpWalls, 'lbody.side2': 2, 'lbody.side3': 2 };
  const arcValid = evalPart([...baseFeatures, { id: 'sh', kind: 'shell-walls', target: 'lbody', open: ['lbody.top'], join: 'arc', walls: arcValidWalls }]).outputs[0];
  assertStrictSolid(arcValid, 1);
  assertWallRayOracles(base, arcValid.brep, arcValidWalls, ['lbody.top']);

  assert.throws(
    () => evalPart([...baseFeatures, { id: 'sh', kind: 'shell-walls', target: 'lbody', open: ['lbody.top'], join: 'arc', walls: sharpWalls }]),
    err => err.code === 'CAPABILITY' || /Round inner corner requires equal/.test(err.message),
  );

  assert.throws(
    () => evalPart([...baseFeatures, {
      id: 'sh', kind: 'shell-walls', target: 'lbody', open: ['lbody.top'], join: 'sharp',
      walls: { ...sharpWalls, 'lbody.side0': 8, 'lbody.side2': 8 },
    }]),
    err => /SHELL_NO_HOLLOW|WALL_TOO_THIN/.test(err.message),
  );
});

test('racetrack (tangent line+arc) extrusion & holed bushing support unequal per-face walls cleanly', () => {
  const raceFeatures = [
    {
      id: 'sk',
      kind: 'sketch',
      profile: 'loop',
      segments: [
        { kind: 'line', start: [0, 0] },
        { kind: 'arc', start: [30, 0], center: [30, 10], direction: 'ccw' },
        { kind: 'line', start: [30, 20] },
        { kind: 'arc', start: [0, 20], center: [0, 10], direction: 'ccw' },
      ],
    },
    { id: 'race', kind: 'extrude', sketch: 'sk', height: 18 },
  ];
  const raceBase = evalPart(raceFeatures).outputs[0].brep;
  const raceWalls = { 'race.bottom': 3, 'race.side0': 1.5, 'race.side1': 3.5, 'race.side2': 2.0, 'race.side3': 3.5 };
  const raceShelled = evalPart([...raceFeatures, { id: 'sh', kind: 'shell-walls', target: 'race', open: ['race.top'], walls: raceWalls }]).outputs[0];
  assertStrictSolid(raceShelled, 1);
  assertWallRayOracles(raceBase, raceShelled.brep, raceWalls, ['race.top']);

  const bushingFeatures = [
    {
      id: 'sk',
      kind: 'sketch',
      profile: 'circle',
      center: [0, 0],
      radius: 20,
      holes: [[
        { kind: 'arc', start: [6, 0], center: [0, 0], direction: 'ccw' },
        { kind: 'arc', start: [-6, 0], center: [0, 0], direction: 'ccw' },
      ]],
    },
    { id: 'bush', kind: 'extrude', sketch: 'sk', height: 24 },
  ];
  const bushBase = evalPart(bushingFeatures).outputs[0].brep;
  const bushWalls = { 'bush.bottom': 3, 'bush.side0': 4, 'bush.hole0.side0': 2.5, 'bush.hole0.side1': 2.5 };
  const bushShelled = evalPart([...bushingFeatures, { id: 'sh', kind: 'shell-walls', target: 'bush', open: ['bush.top'], walls: bushWalls }]).outputs[0];
  assertStrictSolid(bushShelled, 1);
  const vBushExpected = Math.PI * (
    (20 ** 2 - 6 ** 2) * 24
    - ((20 - 4) ** 2 - (6 + 2.5) ** 2) * (24 - 3)
  );
  near(massPropertiesOf(bushShelled).volume, vBushExpected, 1e-6, 'holed bushing shell volume');
  assertWallRayOracles(bushBase, bushShelled.brep, bushWalls, ['bush.top']);

  assert.throws(
    () => evalPart([...bushingFeatures, {
      id: 'sh', kind: 'shell-walls', target: 'bush', open: ['bush.top'],
      walls: { 'bush.bottom': 3, 'bush.side0': 8, 'bush.hole0.side0': 8, 'bush.hole0.side1': 8 },
    }]),
    err => /SHELL_NO_HOLLOW|WALL_TOO_THIN/.test(err.message),
  );
});

// ============================================================================
// 4. Placed & Drafted Boxes / Frusta / Cones + Exact Prismoidal Volume Oracle
// ============================================================================

test('placed & drafted box with asymmetric walls matches closed-form prismoidal cavity volume and refuses top pinch', () => {
  const W = 40, D = 30, H = 20, draftDeg = 10;
  const features = [
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [W, D] },
    { id: 'tap', kind: 'extrude', sketch: 'sk', height: H, draft: draftDeg },
    { id: 'rot', kind: 'rotate', target: 'tap', axis: 'y', angle: -18, pivot: [0, 0, 0] },
  ];
  const basePart = evalPart(features).outputs[0];
  const vOrig = massPropertiesOf(basePart).volume;

  const walls = {
    'tap.bottom': 3,
    'tap.top': 2.5,
    'tap.side0': 2,
    'tap.side1': 3.5,
    'tap.side2': 2.5,
    'tap.side3': 1.5,
  };
  const closed = evalPart([...features, { id: 'sh', kind: 'shell-walls', target: 'rot', open: [], walls }]).outputs[0];
  assertStrictSolid(closed, 2);
  const rad = (draftDeg * Math.PI) / 180;
  const tanA = Math.tan(rad), secA = 1 / Math.cos(rad);
  const wx = (z) => (W - 2 * z * tanA) - (walls['tap.side1'] + walls['tap.side3']) * secA;
  const wy = (z) => (D - 2 * z * tanA) - (walls['tap.side0'] + walls['tap.side2']) * secA;
  const zLo = 3, zHi = H - 2.5, dz = zHi - zLo;
  const A0 = wx(zLo) * wy(zLo), Am = wx((zLo + zHi) / 2) * wy((zLo + zHi) / 2), A1 = wx(zHi) * wy(zHi);
  const vCav = (dz / 6) * (A0 + 4 * Am + A1);
  near(massPropertiesOf(closed).volume, vOrig - vCav, 1e-6, 'closed drafted frustum volume');
  assertWallRayOracles(basePart.brep, closed.brep, walls, []);

  const openTopWalls = { ...walls };
  delete openTopWalls['tap.top'];
  const openTop = evalPart([...features, { id: 'sh', kind: 'shell-walls', target: 'rot', open: ['tap.top'], walls: openTopWalls }]).outputs[0];
  assertStrictSolid(openTop, 1);
  assertWallRayOracles(basePart.brep, openTop.brep, openTopWalls, ['tap.top']);

  assert.throws(
    () => evalPart([...features, {
      id: 'sh', kind: 'shell-walls', target: 'rot', open: ['tap.top'],
      walls: { 'tap.bottom': 2, 'tap.side0': 2, 'tap.side2': 2, 'tap.side1': 17, 'tap.side3': 17 },
    }]),
    err => /SHELL_NO_HOLLOW/.test(err.message),
  );
});

test('placed cardinal box with 3 corner openings and adjacent 2 openings uses exact walls and fails moved signature', () => {
  const features = [
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { id: 'box', kind: 'extrude', sketch: 'sk', height: 20 },
    { id: 'mv', kind: 'translate', target: 'box', offset: [100, -40, 12] },
    { id: 'rot', kind: 'rotate', target: 'mv', axis: 'z', angle: 37, pivot: [100, -40, 12] },
  ];
  const basePart = evalPart(features).outputs[0];
  const sigs = buildExpectSigs(basePart.brep);

  const walls3 = { 'box.bottom': 4, 'box.side0': 2.5, 'box.side3': 5 };
  const cornerOpen = evalPart([...features, {
    id: 'sh', kind: 'shell-walls', target: 'rot',
    open: ['box.top', 'box.side1', 'box.side2'],
    walls: walls3,
    expect: sigs,
  }]).outputs[0];
  assertStrictSolid(cornerOpen, 1);
  const vExpected = 40 * 30 * 20 - (40 - 5) * (30 - 2.5) * (20 - 4);
  near(massPropertiesOf(cornerOpen).volume, vExpected, 1e-6, 'placed 3-open corner box volume');
  assertWallRayOracles(basePart.brep, cornerOpen.brep, walls3, ['box.top', 'box.side1', 'box.side2']);

  const unplacedSigs = buildExpectSigs(evalPart(features.slice(0, 2)).outputs[0].brep);
  assert.throws(
    () => evalPart([...features, {
      id: 'sh', kind: 'shell-walls', target: 'rot',
      open: ['box.top', 'box.side1', 'box.side2'],
      walls: walls3,
      expect: unplacedSigs,
    }]),
    err => /REFERENCE_MOVED/.test(err.message),
  );
});

// ============================================================================
// 5. General Chamfered Block / Route 4 Slab Union & #6 Reintersection
// ============================================================================

test('chamfered block (Route 4 slab union + #6 reintersection) and conical frustum work cleanly', () => {
  const features = [
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [36, 28] },
    { id: 'box', kind: 'extrude', sketch: 'sk', height: 22 },
    { id: 'ch', kind: 'chamfer', target: 'box', edges: ['box.side0|box.top'], distance: 6 },
  ];
  const base = evalPart(features).outputs[0].brep;
  const faceNames = groupLogicalFaces(base).groups.map(g => g.name).sort();
  assert.equal(faceNames.length, 7);
  const chamferFace = faceNames.find(n => !n.startsWith('box.'));
  assert.ok(chamferFace, 'expected named chamfer bevel face');

  const walls = {};
  for (const name of faceNames) {
    if (name === 'box.bottom') continue;
    walls[name] = name === chamferFace ? 3.5 : name === 'box.top' ? 2.5 : 2.0;
  }
  const shelled = evalPart([...features, { id: 'sh', kind: 'shell-walls', target: 'ch', open: ['box.bottom'], walls }]).outputs[0];
  assertStrictSolid(shelled, 1);
  assertWallRayOracles(base, shelled.brep, walls, ['box.bottom']);

  const coneFeatures = [
    {
      id: 'csk', kind: 'sketch', profile: 'loop',
      segments: [
        { kind: 'line', start: [0, 0] },
        { kind: 'line', start: [16, 0] },
        { kind: 'line', start: [8, 25] },
        { kind: 'line', start: [0, 25] },
      ],
    },
    { id: 'cone', kind: 'revolve', sketch: 'csk', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
  ];
  const coneBase = evalPart(coneFeatures).outputs[0].brep;
  const coneWalls = { 'cone.side0': 3, 'cone.side1': 2, 'cone.side2': 4 };
  const coneClosed = evalPart([...coneFeatures, { id: 'sh', kind: 'shell-walls', target: 'cone', open: [], walls: coneWalls }]).outputs[0];
  assertStrictSolid(coneClosed, 2);
  assertWallRayOracles(coneBase, coneClosed.brep, coneWalls, []);

  const coneOpen = evalPart([...coneFeatures, { id: 'sh', kind: 'shell-walls', target: 'cone', open: ['cone.side2'], walls: { 'cone.side0': 3, 'cone.side1': 2 } }]).outputs[0];
  assertStrictSolid(coneOpen, 1);
  assertWallRayOracles(coneBase, coneOpen.brep, { 'cone.side0': 3, 'cone.side1': 2 }, ['cone.side2']);
});

// ============================================================================
// 6. Alternating / Invalid Inputs
// ============================================================================

function notchedCube() {
  const cube = (lo, hi, id) => {
    const outer = [[lo, lo], [hi, lo], [hi, hi], [lo, hi]].map(start => ({ kind: 'line', start }));
    return brepFromPrismatic(prismaticFromProfile({ outer, from: lo, height: hi - lo, tag: id }), { id });
  };
  // The notch stops halfway along all three axes, so there is no single extrusion axis.
  return booleanAnalytic(cube(0, 30, 'block'), cube(15, 40, 'corner'), 'difference', { id: 'notch' });
}

test('general shell refuses a round concave corner with unequal walls on a notched solid', () => {
  const notched = notchedCube();
  assertStrictSolid({ brep: notched }, 1);
  const walls = Object.fromEntries(groupLogicalFaces(notched).groups.map(({ name }) => [name, 1]));
  assert.equal(walls['corner.bottom'], 1);
  walls['corner.bottom'] = 2;
  assertStrictSolid(perFaceShell(notched, walls, [], { join: 'sharp' }), 2);
  assert.throws(() => perFaceShell(notched, walls, [], { join: 'arc' }), err =>
    err.details?.diagnostic?.diagnosticCode === 'CAPABILITY'
      && /Round inner corner requires equal wall thickness across concave edges/.test(err.message));
});

// Sections below the offset notch floor are full squares. Those above it are L-shaped.
for (const { label, posed, notch } of [
  { label: 'original', posed: false, notch: [14, 14, 13] },
  { label: 'tilted and translated', posed: true, notch: [11, 13, 12] },
]) {
  test(`closed Sharp shell on the ${label} notched cube preserves both cavity sections`, () => {
    const stock = notchedCube();
    const body = posed
      ? transformBrep(stock, { matrix: [1, 0, 0, 0, 0.8, -0.6, 0, 0.6, 0.8], offset: [11, -8, 4] })
      : stock;
    const [x, y, z] = notch;
    const walls = Object.fromEntries(groupLogicalFaces(body).groups.map(({ name }) => [name, 1]));
    walls['corner.side3'] = 15 - x;
    walls['corner.side0'] = 15 - y;
    walls['corner.bottom'] = 15 - z;
    const shell = perFaceShell(body, walls, [], { join: 'sharp' });
    assertStrictSolid(shell, 2);
    const lowerArea = 28 ** 2;
    const upperArea = lowerArea - (29 - x) * (29 - y);
    const volume = 30 ** 3 - 15 ** 3 - (lowerArea * (z - 1) + upperArea * (29 - z));
    near(brepMassProperties(shell.brep, 1).volume, volume, 1e-6, 'notched shell volume');

    const local = posed
      ? transformBrep(shell.brep, { matrix: [1, 0, 0, 0, 0.8, 0.6, 0, -0.6, 0.8], offset: [-11, 4, -8] })
      : shell.brep;
    const mesh = tessellateBrep(local);
    const tree = triangleBvh(mesh.positions, mesh.indices);
    // From inside the cavity, opposite sides of each step must hit the intended wall.
    for (const [origin, direction, distance] of [
      [[2, y + 0.25, z - 0.25], [1, 0, 0], 29 - 2],
      [[2, y + 0.25, z + 0.25], [1, 0, 0], x - 2],
      [[x - 0.25, 2, z + 0.25], [0, 1, 0], 29 - 2],
      [[x + 0.25, 2, z + 0.25], [0, 1, 0], y - 2],
      [[x + 0.25, y + 0.25, 2], [0, 0, 1], z - 2],
      [[x - 0.25, y + 0.25, 2], [0, 0, 1], 29 - 2],
    ]) {
      near(rayHit(tree, origin, direction), distance, 1e-6, `cavity ray from ${origin} along ${direction}`);
    }
  });
}

test('opening the outer notch cap preserves the L-shaped rim and the two cavity sections', () => {
  const stock = notchedCube();
  const walls = Object.fromEntries(groupLogicalFaces(stock).groups.map(({ name }) => [name, 1]));
  walls['corner.bottom'] = 2;
  delete walls['block.top'];
  const shell = perFaceShell(stock, walls, ['block.top'], { join: 'sharp' });
  assertStrictSolid(shell, 1);
  const cavity = 28 ** 2 * 12 + (28 ** 2 - 15 ** 2) * 17;
  near(brepMassProperties(shell.brep, 1).volume, 23625 - cavity, 1e-6, 'open notch volume');
  const mesh = tessellateBrep(shell.brep);
  const tree = triangleBvh(mesh.positions, mesh.indices);
  near(rayHit(tree, [5, 5, 31], [0, 0, -1]), 30, 1e-6, 'ray through open cap');
  near(rayHit(tree, [0.5, 5, 31], [0, 0, -1]), 1, 1e-6, 'ray into outer rim');

  const reentrantWalls = { ...walls, 'block.top': 1 };
  delete reentrantWalls['corner.bottom'];
  assert.throws(() => perFaceShell(stock, reentrantWalls, ['corner.bottom'], { join: 'sharp' }),
    err => err.details?.diagnostic?.diagnosticCode === 'CAPABILITY');
});

test('closed Sharp shell refuses a notch floor that meets the outer floor offset', () => {
  const stock = notchedCube();
  const walls = Object.fromEntries(groupLogicalFaces(stock).groups.map(({ name }) => [name, 1]));
  walls['corner.bottom'] = 14; // Both offset floors would lie at z = 1.
  assert.throws(() => perFaceShell(stock, walls, [], { join: 'sharp' }),
    err => err.details?.diagnostic?.diagnosticCode === 'SHELL_NO_HOLLOW');
});

test('direct perFaceShell refuses non-positive, NaN, missing, disconnected, and handles checkerboard openings cleanly', () => {
  const box = evalPart([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
    { id: 'b', kind: 'extrude', sketch: 'sk', height: 20 },
  ]).outputs[0].brep;

  assert.throws(() => perFaceShell(box, { 'b.bottom': 0, 'b.side0': 2, 'b.side1': 2, 'b.side2': 2, 'b.side3': 2 }, ['b.top']));
  assert.throws(() => perFaceShell(box, { 'b.bottom': Number.NaN, 'b.side0': 2, 'b.side1': 2, 'b.side2': 2, 'b.side3': 2 }, ['b.top']));
  assert.throws(() => perFaceShell(box, { 'b.bottom': 2, 'b.side0': 2 }, ['b.top']));
  assert.throws(
    () => perFaceShell(box, { 'b.side0': 2, 'b.side2': 2 }, ['b.bottom', 'b.top', 'b.side1', 'b.side3']),
    err => /SHELL_DISCONNECTED/.test(err.message),
  );
  const alt = perFaceShell(box, { 'b.bottom': 2, 'b.top': 2, 'b.side1': 2, 'b.side3': 2 }, ['b.side0', 'b.side2'], { id: 'alt' });
  const rAlt = checkBrep(alt.brep, { strict: true });
  assert.ok(rAlt.valid, rAlt.issues.join('; '));
});

test('perFaceShell, groupLogicalFaces, and measureFaceWallThicknesses accept API primitives and unnamed direct B-reps via face.id fallback (#5104)', () => {
  // 1. createBoxBrep now carries persistent face.name === f.id, and stripping names also works via face.id fallback
  const namedBox = createBoxBrep(40, 32, 24, { id: 'b' });
  assert.ok(namedBox.faces.every(f => f.name === f.id));
  const box = { ...namedBox, faces: namedBox.faces.map(({ name: _n, ...f }) => f) };
  assert.ok(box.faces.every(f => f.name === undefined));
  const grouped = groupLogicalFaces(box);
  assert.equal(grouped.groups.length, 6);
  const [openFace, ...wallFaces] = box.faces.map(f => f.name ?? f.id);
  const walls = Object.fromEntries(wallFaces.map((id, i) => [id, i % 2 === 0 ? 1.5 : 3.0]));
  const resBox = perFaceShell(box, walls, [openFace]);
  const chkBox = checkBrep(resBox.brep, { strict: true });
  assert.equal(chkBox.valid, true, chkBox.issues.join('; '));
  // Input box must remain unmutated
  assert.ok(box.faces.every(f => f.name === undefined));
  const measBox = measureFaceWallThicknesses(box, resBox.brep, walls, [openFace]);
  for (const [k, m] of Object.entries(measBox)) {
    assert.ok(m.error < 1e-4, `createBoxBrep wall ${k} error ${m.error} >= 1e-4 mm`);
  }

  // 2. createBoxBrep (closed cavity shell)
  const closedWalls = Object.fromEntries(box.faces.map((f, i) => [f.id, i % 2 === 0 ? 1.5 : 2.5]));
  const resBoxClosed = perFaceShell(box, closedWalls, []);
  const chkBoxClosed = checkBrep(resBoxClosed.brep, { strict: true });
  assert.equal(chkBoxClosed.valid, true, chkBoxClosed.issues.join('; '));
  assert.equal(resBoxClosed.brep.shells.length, 2);

  // 3. createCylinderBrep (open top, unequal floor/barrel walls)
  const cyl = createCylinderBrep(15, 30, { id: 'c' });
  const cylOpen = cyl.faces[0].id;
  const cylWalls = Object.fromEntries(cyl.faces.slice(1).map((f, i) => [f.id, i === 0 ? 2.5 : 2.0]));
  const resCyl = perFaceShell(cyl, cylWalls, [cylOpen]);
  const chkCyl = checkBrep(resCyl.brep, { strict: true });
  assert.equal(chkCyl.valid, true, chkCyl.issues.join('; '));
  const measCyl = measureFaceWallThicknesses(cyl, resCyl.brep, cylWalls, [cylOpen]);
  for (const [k, m] of Object.entries(measCyl)) {
    assert.ok(m.error < 5e-3, `createCylinderBrep wall ${k} error ${m.error} >= 5e-3 mm`);
  }

  // 4. createExtrudedBrep (non-convex L-shape, open top, alternating walls)
  const extL = createExtrudedBrep({
    id: 'l_ext',
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [30, 0] },
      { kind: 'line', start: [30, 20] },
      { kind: 'line', start: [12, 20] },
      { kind: 'line', start: [12, 10] },
      { kind: 'line', start: [0, 10] },
    ],
    height: 18,
  });
  const extOpen = extL.faces[1].id;
  const extWalls = Object.fromEntries(extL.faces.filter(f => f.id !== extOpen).map((f, i) => [f.id, i % 2 === 0 ? 1.2 : 2.0]));
  const resExtL = perFaceShell(extL, extWalls, [extOpen]);
  const chkExtL = checkBrep(resExtL.brep, { strict: true });
  assert.equal(chkExtL.valid, true, chkExtL.issues.join('; '));
  const measExtL = measureFaceWallThicknesses(extL, resExtL.brep, extWalls, [extOpen]);
  for (const [k, m] of Object.entries(measExtL)) {
    assert.ok(m.error < 1e-4, `createExtrudedBrep wall ${k} error ${m.error} >= 1e-4 mm`);
  }
});

test('groupLogicalFaces preserves logical base name for connected multi-patch variable-fillet NURBS faces (#5337)', () => {
  const fil = evalPart([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { id: 'b', kind: 'extrude', sketch: 'sk', height: 20 },
    {
      id: 'f',
      kind: 'fillet',
      target: 'b',
      edges: ['b.side0|b.top'],
      radii: [
        { at: [0, 0, 20], radius: 2, atEnd: true },
        { at: [40, 0, 20], radius: 8, atEnd: true },
      ],
    },
  ]).outputs[0].brep;
  const grouped = groupLogicalFaces(fil);
  const filletGroup = grouped.groups.find(g => g.name === 'f.face');
  assert.ok(filletGroup, `expected logical group "f.face", got: ${grouped.groups.map(g => g.name).join(', ')}`);
  assert.ok(filletGroup.faces.length >= 2, 'variable fillet should span multiple connected NURBS patches');
  assert.equal(filletGroup.seamSplit, true);
  // Passing "f.face" to perFaceShell must NOT fail with "unknown face", and opening "f.face" succeeds as a strict solid.
  const walls = Object.fromEntries(grouped.groups.filter(g => g.name !== 'b.top').map(g => [g.name, 2]));
  try {
    perFaceShell(fil, walls, ['b.top']);
  } catch (err) {
    assert.doesNotMatch(err.message, /unknown face/i);
  }
  const openFilletWalls = Object.fromEntries(grouped.groups.filter(g => g.name !== 'f.face').map(g => [g.name, 2]));
  const openFilletRes = perFaceShell(fil, openFilletWalls, ['f.face']);
  assertStrictSolid(openFilletRes, 1);
});

test('post-extrude convex bottom fillet (`r <= wall`) supports uniform and uneven per-face shell-walls across rounded-rect, non-convex L/U, and CW profiles (#6506)', async () => {
  const {
    makeLShapePolygon2D,
    makeUShapePolygon2D,
    makeCwPolygon2D,
    makeNonFiniteValues,
  } = await import('./helpers/adversarial-fixtures.mjs');

  // 1. Rounded-rect extrusion (`110 x 70`, `r=8`, `h=35`) + bottom fillet `r=2` + `shell-walls` (`t_side=3`, `floor_t=5` and uniform `t=4`)
  const roundedRectSegs = [
    { kind: 'line', start: [8, 0] },
    { kind: 'line', start: [102, 0] },
    { kind: 'arc', start: [102, 0], center: [102, 8], direction: 'ccw' },
    { kind: 'line', start: [110, 8] },
    { kind: 'line', start: [110, 62] },
    { kind: 'arc', start: [110, 62], center: [102, 62], direction: 'ccw' },
    { kind: 'line', start: [102, 70] },
    { kind: 'line', start: [8, 70] },
    { kind: 'arc', start: [8, 70], center: [8, 62], direction: 'ccw' },
    { kind: 'line', start: [0, 62] },
    { kind: 'line', start: [0, 8] },
    { kind: 'arc', start: [0, 8], center: [8, 8], direction: 'ccw' },
  ].filter((_, idx) => idx % 3 !== 1); // 8 alternating line+arc segments
  const rrectLoop = [
    { kind: 'line', start: [8, 0] },
    { kind: 'arc', start: [102, 0], center: [102, 8], direction: 'ccw' },
    { kind: 'line', start: [110, 8] },
    { kind: 'arc', start: [110, 62], center: [102, 62], direction: 'ccw' },
    { kind: 'line', start: [102, 70] },
    { kind: 'arc', start: [8, 70], center: [8, 62], direction: 'ccw' },
    { kind: 'line', start: [0, 62] },
    { kind: 'arc', start: [0, 8], center: [8, 8], direction: 'ccw' },
  ];
  void roundedRectSegs;
  const baseTrayFeatures = [
    { id: 'sk', kind: 'sketch', profile: 'loop', segments: rrectLoop },
    { id: 'tray', kind: 'extrude', sketch: 'sk', height: 35 },
    {
      id: 'fil',
      kind: 'fillet',
      target: 'tray',
      radius: 2,
      edges: Array.from({ length: 8 }, (_, k) => `tray.bottom|tray.side${k}`),
    },
  ];
  const filSnap = evalPart(baseTrayFeatures);
  const filBrep = filSnap.outputs[0].brep;
  const filVol = brepMassProperties(filBrep, 1).volume;
  const logicalNames = groupLogicalFaces(filBrep).groups.map(g => g.name);
  assert.ok(logicalNames.some(n => /^fil\.face#\d+$/.test(n)), `expected indexed fil.face#k groups, got ${logicalNames.join(', ')}`);

  // Non-uniform: side walls = 3 mm (inner corner r = 8 - 3 = 5 mm), floor = 5 mm (cavity depth = 35 - 5 = 30 mm)
  const unevenWalls = Object.fromEntries(
    logicalNames.filter(n => n !== 'tray.top').map(n => [n, n === 'tray.bottom' ? 5 : 3]),
  );
  const unevenOut = evalPart([
    ...baseTrayFeatures,
    { id: 'sh', kind: 'shell-walls', target: 'fil', open: ['tray.top'], walls: unevenWalls },
  ]).outputs[0];
  assertStrictSolid(unevenOut, 1);
  // Exact inner cavity area: 104 * 64 - (4 - pi) * 5^2, height = 30
  const expectedCavityVol = (104 * 64 - (4 - Math.PI) * 25) * 30;
  near(brepMassProperties(unevenOut.brep, 1).volume, filVol - expectedCavityVol, 1e-3, 'uneven floor_t=5 rounded-rect filleted tray volume');

  // Verify signed upward normal `[0, 0, +1]` on `sh.floor` at `z = 5`
  const floorFace = unevenOut.brep.faces.find(f => f.name === 'sh.floor' && f.analytic?.kind === 'plane');
  assert.ok(floorFace && floorFace.analytic?.kind === 'plane', 'expected sh.floor planar face');
  const floorGeom = faceGeometry(floorFace);
  assert.equal(floorGeom.kind, 'plane');
  assert.ok(floorGeom.n[2] >= 1 - 1e-6, `expected upward sh.floor normal (+Z), got ${floorGeom.n[2]}`);
  near(floorFace.analytic.origin[2], 5, 1e-6, 'sh.floor elevation z=5');

  // Uniform `t = 4` across all kept faces (including `floor_t = 4`) via `shell-walls`
  const uniformWalls = Object.fromEntries(logicalNames.filter(n => n !== 'tray.top').map(n => [n, 4]));
  const uniformOut = evalPart([
    ...baseTrayFeatures,
    { id: 'shu', kind: 'shell-walls', target: 'fil', open: ['tray.top'], walls: uniformWalls },
  ]).outputs[0];
  assertStrictSolid(uniformOut, 1);
  const expectedUniformCav = (102 * 62 - (4 - Math.PI) * 16) * 31;
  near(brepMassProperties(uniformOut.brep, 1).volume, filVol - expectedUniformCav, 1e-3, 'uniform t=4 rounded-rect filleted tray volume');

  // 2. Non-convex L-shape (`makeLShapePolygon2D`, CW-reversed via `makeCwPolygon2D`) & U-shape (`makeUShapePolygon2D`) with bottom fillet + uneven floor_t
  for (const [tag, poly] of [
    ['cw_l_shape', makeCwPolygon2D(makeLShapePolygon2D())],
    ['u_channel', makeUShapePolygon2D()],
  ]) {
    const baseFeats = [
      { id: 'skp', kind: 'sketch', profile: 'polygon', points: poly },
      { id: 'ext', kind: 'extrude', sketch: 'skp', height: 24 },
      {
        id: 'bf',
        kind: 'fillet',
        target: 'ext',
        radius: 1.0,
        edges: Array.from({ length: poly.length }, (_, k) => `ext.bottom|ext.side${k}`),
      },
    ];
    const bfBrep = evalPart(baseFeats).outputs[0].brep;
    const gNames = groupLogicalFaces(bfBrep).groups.map(g => g.name);
    const wMap = Object.fromEntries(gNames.filter(n => n !== 'ext.top').map(n => [n, n === 'ext.bottom' ? 3.0 : 1.5]));
    const shRes = evalPart([
      ...baseFeats,
      { id: `sh_${tag}`, kind: 'shell-walls', target: 'bf', open: ['ext.top'], walls: wMap },
    ]).outputs[0];
    assertStrictSolid(shRes, 1);
  }

  // 3. Non-finite thickness refusal on finished history body
  for (const bad of makeNonFiniteValues()) {
    assert.throws(() => evalPart([
      ...baseTrayFeatures,
      { id: 'sh_bad', kind: 'shell-walls', target: 'fil', open: ['tray.top'], walls: { ...unevenWalls, 'tray.bottom': bad } },
    ]));
  }
});
