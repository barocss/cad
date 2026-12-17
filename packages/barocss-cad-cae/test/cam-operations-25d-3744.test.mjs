import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CamOperationError,
  applyDogboneDressup,
  applyTabDressup,
  emitGatedGCode,
  generateDeburrToolpath,
  generateFaceToolpath2D,
  generateHelixBoreToolpath,
  generatePocketToolpath2D,
  generateProfileToolpath2D,
  simulateCutZMap,
  validateCamToolpathClearance,
} from '../src/index.ts';

const FLAT_6 = { number: 1, kind: 'flat-endmill', diameterMM: 6, flutes: 3 };
const CHAMFER_10 = { number: 2, kind: 'chamfer-mill', diameterMM: 10, includedAngleDeg: 90, tipDiameterMM: 0, flutes: 2 };
const BASE_PARAMS = {
  spindleRpm: 12000,
  feedRateMMPerMin: 1200,
  plungeRateMMPerMin: 400,
  safeZMM: 20,
  retractZMM: 12,
  stepdownMM: 2,
  stepoverRatio: 0.5,
};

test('#3744: face milling supports zigzag and offset patterns with stock allowance', () => {
  const stockBounds = [0, 0, 60, 40];
  const zz = generateFaceToolpath2D(FLAT_6, { ...BASE_PARAMS, stockToLeaveMM: 0.5 }, {
    bounds: stockBounds,
    topZMM: 10,
    bottomZMM: 8,
    pattern: 'zigzag',
  });
  assert.equal(zz.operation, 'face-2d');
  assert.ok(zz.moves.length > 6);
  // Effective bottom Z must stop at bottomZ + stockToLeave = 8.5 mm
  assert.ok(Math.abs(zz.stats.minZMM - 8.5) < 1e-6, `Expected minZ=8.5, got ${zz.stats.minZMM}`);
  assert.equal(validateCamToolpathClearance(zz).ok, true);

  const off = generateFaceToolpath2D(FLAT_6, BASE_PARAMS, {
    bounds: stockBounds,
    topZMM: 10,
    bottomZMM: 9,
    pattern: 'offset',
  });
  assert.equal(off.operation, 'face-2d');
  assert.ok(Math.abs(off.stats.minZMM - 9) < 1e-6);
  assert.equal(validateCamToolpathClearance(off).ok, true);
});

test('#3744: helical boring geometry and typed TOOL_TOO_LARGE refusal', () => {
  const holeD = 12;
  const expectedRadius = (holeD - FLAT_6.diameterMM) * 0.5; // 3 mm
  const tp = generateHelixBoreToolpath(FLAT_6, BASE_PARAMS, {
    holes: [{ center: [25, 20], diameterMM: holeD }],
    topZMM: 8,
    bottomZMM: 2,
    pitchMM: 1.5,
    finishFloorPass: true,
  });
  assert.equal(tp.operation, 'helix-bore');
  assert.ok(Math.abs(tp.stats.minZMM - 2) < 1e-6);
  assert.equal(validateCamToolpathClearance(tp).ok, true);

  // Verify helical points lie on exact radius 3 mm around [25, 20]
  const helixPts = tp.moves.filter(m => m.kind === 'feed' && (Math.abs(m.x - 25) > 1e-3 || Math.abs(m.y - 20) > 1e-3));
  assert.ok(helixPts.length >= 24);
  for (const p of helixPts) {
    const r = Math.hypot(p.x - 25, p.y - 20);
    assert.ok(Math.abs(r - expectedRadius) < 1e-6, `Expected helix radius ${expectedRadius}, got ${r}`);
  }

  // Tool too large must throw typed CamOperationError
  assert.throws(
    () => generateHelixBoreToolpath(FLAT_6, BASE_PARAMS, {
      holes: [{ center: [25, 20], diameterMM: 6 }],
      topZMM: 8,
      bottomZMM: 2,
    }),
    (err) => err instanceof CamOperationError && err.code === 'TOOL_TOO_LARGE',
  );
});

test('#3744: deburr computes exact chamfer depth and rejects non-chamfer tools', () => {
  const contour = [[10, 10], [50, 10], [50, 30], [10, 30]];
  const tp = generateDeburrToolpath(CHAMFER_10, BASE_PARAMS, {
    contour,
    edgeZMM: 8,
    chamferWidthMM: 1.0,
    tipOffsetMM: 0.5,
    side: 'outside',
  });
  assert.equal(tp.operation, 'deburr');
  // 90° chamfer: tan(45°) = 1 -> cutZ = 8 - 1.0/1 - 0.5 = 6.5 mm
  assert.ok(Math.abs(tp.stats.minZMM - 6.5) < 1e-6, `Expected cutZ=6.5, got ${tp.stats.minZMM}`);
  assert.equal(validateCamToolpathClearance(tp).ok, true);

  assert.throws(
    () => generateDeburrToolpath(FLAT_6, BASE_PARAMS, { contour, edgeZMM: 8, chamferWidthMM: 1.0 }),
    (err) => err instanceof CamOperationError && err.code === 'INVALID_TOOL_KIND',
  );
});

test('#3744: dogbone and t-bone dressups add exact corner reliefs without false Z-map gouge alerts', () => {
  const pocketPoly = [[10, 10], [40, 10], [40, 30], [10, 30]];
  const pocket = generatePocketToolpath2D(FLAT_6, BASE_PARAMS, {
    boundary: pocketPoly,
    topZMM: 8,
    bottomZMM: 4,
    finishPerimeter: true,
  });

  const db = applyDogboneDressup(pocket, { style: 'dogbone', overcutMM: 0.05 });
  assert.equal(db.style, 'dogbone');
  assert.ok(db.reliefCount >= 4, `Expected >=4 dogbone corner reliefs, got ${db.reliefCount}`);
  assert.ok(db.reliefZones.length >= 4);

  const tb = applyDogboneDressup(pocket, { style: 't-bone-x', overcutMM: 0.05 });
  assert.equal(tb.style, 't-bone-x');
  assert.ok(tb.reliefCount >= 4);

  // Reference part surface: floor at Z=4 inside pocket [10..40, 10..30], walls at Z=8 outside
  const refFn = (x, y) => (x >= 10 && x <= 40 && y >= 10 && y <= 30 ? 4 : 8);
  const sim = simulateCutZMap(db.toolpath, {
    minX: 0,
    minY: 0,
    maxX: 50,
    maxY: 40,
    stockTopZMM: 8,
    stockBottomZMM: 0,
    nx: 50,
    ny: 40,
    referenceHeightFn: refFn,
    ignoreGougeCircles: db.reliefZones,
  });
  assert.equal(sim.gougeCount, 0, `Dogbone reliefs should not trigger false gouges (got ${sim.gougeCount})`);
  assert.equal(sim.rapidCollisionCount, 0);
});

test('#3744: chained job (face -> pocket -> helix -> deburr -> tabbed profile) passes verification and gated G-code', () => {
  const stockBounds = [0, 0, 80, 50];
  const face = generateFaceToolpath2D(FLAT_6, BASE_PARAMS, { bounds: stockBounds, topZMM: 10, bottomZMM: 8, pattern: 'zigzag' });
  const pocket = generatePocketToolpath2D(FLAT_6, BASE_PARAMS, {
    boundary: [[15, 10], [45, 10], [45, 40], [15, 40]],
    topZMM: 8,
    bottomZMM: 4,
  });
  const helix = generateHelixBoreToolpath(FLAT_6, BASE_PARAMS, {
    holes: [{ center: [62, 25], diameterMM: 12 }],
    topZMM: 8,
    bottomZMM: 0,
    pitchMM: 2,
  });
  const deburr = generateDeburrToolpath(CHAMFER_10, BASE_PARAMS, {
    contour: [[5, 5], [75, 5], [75, 45], [5, 45]],
    edgeZMM: 8,
    chamferWidthMM: 0.75,
    tipOffsetMM: 0.5,
  });
  const profileRaw = generateProfileToolpath2D(FLAT_6, BASE_PARAMS, {
    contour: [[5, 5], [75, 5], [75, 45], [5, 45]],
    topZMM: 8,
    bottomZMM: 0,
    side: 'outside',
  });
  const tabbed = applyTabDressup(profileRaw, { count: 4, widthMM: 6, heightMM: 2 });
  assert.equal(tabbed.tabs.length, 4);
  // Verify tab lifts to Z=2 exist in the tabbed profile toolpath
  assert.ok(tabbed.toolpath.moves.some(m => m.kind === 'feed' && Math.abs(m.z - 2) < 1e-6));

  const allOps = [face, pocket, helix, deburr, tabbed.toolpath];
  for (const op of allOps) {
    assert.equal(validateCamToolpathClearance(op).ok, true, `${op.operation} clearance failed`);
  }

  const artifact = emitGatedGCode(allOps, {
    mode: 'preview',
    dialect: 'linuxcnc',
    programName: 'JOB_3744',
  });
  assert.equal(artifact.policyState, 'preview');
  assert.ok(artifact.gcode.includes('OP: face-2d'));
  assert.ok(artifact.gcode.includes('OP: pocket-2d'));
  assert.ok(artifact.gcode.includes('OP: helix-bore'));
  assert.ok(artifact.gcode.includes('OP: deburr'));
  assert.ok(artifact.gcode.includes('OP: profile-2d'));
});
