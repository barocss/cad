import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CamOperationError,
  applyDogboneDressup,
  applyTabDressup,
  emitGatedGCode,
  generateFaceToolpath2D,
  generateHelixBoreToolpath,
  generatePocketToolpath2D,
  generateProfileToolpath2D,
  simulateCutZMap,
  validateCamToolpathClearance,
} from '../src/index.ts';

const FLAT_6 = { number: 1, kind: 'flat-endmill', diameterMM: 6, flutes: 3 };
const PARAMS = {
  spindleRpm: 12000,
  feedRateMMPerMin: 1000,
  plungeRateMMPerMin: 300,
  stepdownMM: 2.5,
  stepoverRatio: 0.5,
  safeZMM: 20,
  retractZMM: 5,
};

function assertInvalidParams(fn, label) {
  assert.throws(
    fn,
    (err) => err instanceof CamOperationError && err.code === 'INVALID_PARAMS',
    `Expected CamOperationError('INVALID_PARAMS') for ${label}`,
  );
}

test('dogbone dressup covers all 4 corners of a closed rectangular inside profile including start/closing vertex', () => {
  const rect = [[0, 0], [40, 0], [40, 30], [0, 30]];

  for (const cutDirection of ['climb', 'conventional']) {
    const prof = generateProfileToolpath2D(FLAT_6, PARAMS, {
      contour: rect,
      side: 'inside',
      cutDirection,
      topZMM: 0,
      bottomZMM: -5,
    });
    assert.equal(prof.profileSide, 'inside');

    const db = applyDogboneDressup(prof, { style: 'dogbone', overcutMM: 0.05 });
    assert.equal(db.reliefCount, 8, `Expected 8 reliefs (4 corners x 2 Z levels) for ${cutDirection}, got ${db.reliefCount}`);
    assert.equal(db.reliefZones.length, 4, `Expected 4 distinct relief zones for ${cutDirection}, got ${db.reliefZones.length}`);
    assert.equal(validateCamToolpathClearance(db.toolpath).ok, true);

    // Every nominal rectangle corner must have a corresponding relief zone pointing into it
    for (const [cx, cy] of rect) {
      const hasZone = db.reliefZones.some(z => Math.hypot(z.x - cx, z.y - cy) < 4.0);
      assert.ok(hasZone, `Missing dogbone relief zone near corner (${cx}, ${cy}) for ${cutDirection}`);
    }
  }

  // Also verify t-bone-x and t-bone-y cover all 4 corners
  const prof = generateProfileToolpath2D(FLAT_6, PARAMS, {
    contour: rect,
    side: 'inside',
    topZMM: 0,
    bottomZMM: -5,
  });
  for (const style of ['t-bone-x', 't-bone-y']) {
    const res = applyDogboneDressup(prof, { style, overcutMM: 0.05 });
    assert.equal(res.reliefCount, 8, `Expected 8 reliefs for ${style}, got ${res.reliefCount}`);
    assert.equal(res.reliefZones.length, 4, `Expected 4 zones for ${style}, got ${res.reliefZones.length}`);
  }
});

test('dogbone dressup skips convex corners on outside profiles and reflex corners on concave inside profiles', () => {
  const rect = [[0, 0], [40, 0], [40, 30], [0, 30]];

  // Convex outside profile: zero reliefs regardless of climb vs conventional
  for (const cutDirection of ['climb', 'conventional']) {
    const outProf = generateProfileToolpath2D(FLAT_6, PARAMS, {
      contour: rect,
      side: 'outside',
      cutDirection,
      topZMM: 0,
      bottomZMM: -5,
    });
    assert.equal(outProf.profileSide, 'outside');
    const dbOut = applyDogboneDressup(outProf, { style: 'dogbone' });
    assert.equal(dbOut.reliefCount, 0, `Expected 0 reliefs on convex outside profile (${cutDirection}), got ${dbOut.reliefCount}`);
    assert.equal(dbOut.reliefZones.length, 0);
  }

  // Concave L-shape inside profile: 5 convex pocket corners relieved, 1 reflex 270 deg corner (15, 15) skipped
  const lShape = [[0, 0], [40, 0], [40, 15], [15, 15], [15, 30], [0, 30]];
  const lInside = generateProfileToolpath2D(FLAT_6, PARAMS, {
    contour: lShape,
    side: 'inside',
    topZMM: 0,
    bottomZMM: -5,
  });
  const dbLInside = applyDogboneDressup(lInside, { style: 'dogbone', overcutMM: 0.05 });
  assert.equal(dbLInside.reliefCount, 10, `Expected 10 reliefs (5 internal corners x 2 Z levels), got ${dbLInside.reliefCount}`);
  assert.equal(dbLInside.reliefZones.length, 5);
  for (const zone of dbLInside.reliefZones) {
    assert.ok(
      Math.hypot(zone.x - 12, zone.y - 12) > 3.0 && Math.hypot(zone.x - 15, zone.y - 15) > 3.0,
      `Unexpected relief zone near reflex corner (15, 15): (${zone.x.toFixed(3)}, ${zone.y.toFixed(3)})`,
    );
  }

  // Concave L-shape outside profile: only the 1 re-entrant notch corner near (15, 15) gets relieved
  for (const cutDirection of ['climb', 'conventional']) {
    const lOutside = generateProfileToolpath2D(FLAT_6, PARAMS, {
      contour: lShape,
      side: 'outside',
      cutDirection,
      topZMM: 0,
      bottomZMM: -5,
    });
    const dbLOutside = applyDogboneDressup(lOutside, { style: 'dogbone', overcutMM: 0.05 });
    assert.equal(dbLOutside.reliefCount, 2, `Expected 2 reliefs (1 notch corner x 2 Z levels) for outside L (${cutDirection}), got ${dbLOutside.reliefCount}`);
    assert.equal(dbLOutside.reliefZones.length, 1);
    assert.ok(
      Math.hypot(dbLOutside.reliefZones[0].x - 15, dbLOutside.reliefZones[0].y - 15) < 4.0,
      `Expected notch relief near (15, 15), got (${dbLOutside.reliefZones[0].x}, ${dbLOutside.reliefZones[0].y})`,
    );
  }
});

test('dogbone dressup on rectangular pocket relieves only the 4 perimeter corners without gouges', () => {
  const pocketPoly = [[10, 10], [40, 10], [40, 30], [10, 30]];
  const pocket = generatePocketToolpath2D(FLAT_6, PARAMS, {
    boundary: pocketPoly,
    topZMM: 0,
    bottomZMM: -5,
    finishPerimeter: true,
  });
  const db = applyDogboneDressup(pocket, { style: 'dogbone', overcutMM: 0.05 });
  assert.equal(db.reliefCount, 8);
  assert.equal(db.reliefZones.length, 4);
  assert.equal(validateCamToolpathClearance(db.toolpath).ok, true);

  const refFn = (x, y) => (x >= 10 && x <= 40 && y >= 10 && y <= 30 ? -5 : 0);
  const sim = simulateCutZMap(db.toolpath, {
    minX: 0,
    minY: 0,
    maxX: 50,
    maxY: 40,
    stockTopZMM: 0,
    stockBottomZMM: -10,
    nx: 50,
    ny: 40,
    referenceHeightFn: refFn,
    ignoreGougeCircles: db.reliefZones,
  });
  assert.equal(sim.gougeCount, 0);
  assert.equal(sim.rapidCollisionCount, 0);
});

test('2.5D CAM operations reject non-finite and out-of-range segmentsPerTurn, rasterAngleDeg, overcutMM, corner angles, and tab count', () => {
  const holeOpts = { holes: [{ center: [10, 10], diameterMM: 12 }], topZMM: 0, bottomZMM: -10 };

  for (const badSegs of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -4, 3, 7, 12.5]) {
    assertInvalidParams(
      () => generateHelixBoreToolpath(FLAT_6, PARAMS, { ...holeOpts, segmentsPerTurn: badSegs }),
      `helix segmentsPerTurn=${String(badSegs)}`,
    );
  }

  // Valid helix bore still works and passes gated G-code
  const validHelix = generateHelixBoreToolpath(FLAT_6, PARAMS, { ...holeOpts, segmentsPerTurn: 16 });
  assert.ok(validHelix.moves.every(m => Number.isFinite(m.x) && Number.isFinite(m.y) && Number.isFinite(m.z)));
  const gcode = emitGatedGCode([validHelix], { dialect: 'grbl', stockTopZMM: 0, minSafeZMM: 5 });
  assert.ok(gcode.gcode.length > 0);

  const faceBounds = [[0, 0], [40, 0], [40, 30], [0, 30]];
  for (const badAngle of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assertInvalidParams(
      () => generateFaceToolpath2D(FLAT_6, PARAMS, { boundary: faceBounds, topZMM: 0, bottomZMM: -2, rasterAngleDeg: badAngle }),
      `face rasterAngleDeg=${String(badAngle)}`,
    );
    assertInvalidParams(
      () => generateFaceToolpath2D(FLAT_6, PARAMS, { boundary: faceBounds, topZMM: 0, bottomZMM: -2, pattern: 'offset', rasterAngleDeg: badAngle }),
      `face offset rasterAngleDeg=${String(badAngle)}`,
    );
  }

  const prof = generateProfileToolpath2D(FLAT_6, PARAMS, {
    contour: faceBounds,
    side: 'inside',
    topZMM: 0,
    bottomZMM: -5,
  });

  for (const badOvercut of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -0.1]) {
    assertInvalidParams(
      () => applyDogboneDressup(prof, { overcutMM: badOvercut }),
      `dogbone overcutMM=${String(badOvercut)}`,
    );
  }

  for (const badMin of [Number.NaN, Number.POSITIVE_INFINITY, 0, -10, 180]) {
    assertInvalidParams(
      () => applyDogboneDressup(prof, { minCornerAngleDeg: badMin }),
      `dogbone minCornerAngleDeg=${String(badMin)}`,
    );
  }
  for (const badMax of [Number.NaN, Number.POSITIVE_INFINITY, 0, 180, 200]) {
    assertInvalidParams(
      () => applyDogboneDressup(prof, { maxCornerAngleDeg: badMax }),
      `dogbone maxCornerAngleDeg=${String(badMax)}`,
    );
  }
  assertInvalidParams(
    () => applyDogboneDressup(prof, { minCornerAngleDeg: 120, maxCornerAngleDeg: 60 }),
    'dogbone minCornerAngleDeg > maxCornerAngleDeg',
  );

  for (const badCount of [Number.NaN, Number.POSITIVE_INFINITY, 0, -2, 2.5]) {
    assertInvalidParams(
      () => applyTabDressup(prof, { count: badCount, widthMM: 6, heightMM: 2 }),
      `tab count=${String(badCount)}`,
    );
  }
});
