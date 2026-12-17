import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CamOperationError,
  applyDogboneDressup,
  applyTabDressup,
  generateFaceToolpath2D,
  generateHelixBoreToolpath,
  generatePocketToolpath2D,
  generateProfileToolpath2D,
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

test('#4701: generateHelixBoreToolpath rejects non-finite, non-integer, or <3 segmentsPerTurn', () => {
  for (const bad of [NaN, Infinity, -Infinity, 0, -8, 2, 12.5]) {
    assert.throws(
      () => generateHelixBoreToolpath(FLAT_6, PARAMS, {
        holes: [{ center: [10, 10], diameterMM: 12 }],
        topZMM: 0,
        bottomZMM: -10,
        segmentsPerTurn: bad,
      }),
      (err) => err instanceof CamOperationError && err.code === 'INVALID_PARAMS',
      `Expected INVALID_PARAMS for segmentsPerTurn=${String(bad)}`,
    );
  }
});

test('#4701: generateFaceToolpath2D rejects non-finite rasterAngleDeg and invalid stepoverRatio', () => {
  const boundary = [[0, 0], [40, 0], [40, 30], [0, 30]];
  for (const bad of [NaN, Infinity, -Infinity]) {
    assert.throws(
      () => generateFaceToolpath2D(FLAT_6, PARAMS, {
        boundary,
        topZMM: 0,
        bottomZMM: -2,
        rasterAngleDeg: bad,
      }),
      (err) => err instanceof CamOperationError && err.code === 'INVALID_PARAMS',
      `Expected INVALID_PARAMS for rasterAngleDeg=${String(bad)}`,
    );
  }

  for (const badRatio of [NaN, Infinity, 0, -0.5, 1.5]) {
    assert.throws(
      () => generateFaceToolpath2D(FLAT_6, { ...PARAMS, stepoverRatio: badRatio }, {
        boundary,
        topZMM: 0,
        bottomZMM: -2,
      }),
      (err) => err instanceof CamOperationError && err.code === 'INVALID_PARAMS',
      `Expected INVALID_PARAMS for stepoverRatio=${String(badRatio)}`,
    );
  }
});

test('#4701: applyDogboneDressup rejects non-finite/out-of-range overcutMM and corner angle bounds', () => {
  const rect = [[0, 0], [40, 0], [40, 30], [0, 30]];
  const inProf = generateProfileToolpath2D(FLAT_6, PARAMS, {
    contour: rect,
    side: 'inside',
    topZMM: 0,
    bottomZMM: -5,
  });

  for (const badOvercut of [NaN, Infinity, -Infinity, -0.1]) {
    assert.throws(
      () => applyDogboneDressup(inProf, { overcutMM: badOvercut }),
      (err) => err instanceof CamOperationError && err.code === 'INVALID_PARAMS',
      `Expected INVALID_PARAMS for overcutMM=${String(badOvercut)}`,
    );
  }

  for (const opts of [
    { minCornerAngleDeg: NaN },
    { minCornerAngleDeg: 0 },
    { minCornerAngleDeg: 180 },
    { maxCornerAngleDeg: Infinity },
    { maxCornerAngleDeg: 0 },
    { maxCornerAngleDeg: 180 },
    { minCornerAngleDeg: 120, maxCornerAngleDeg: 60 },
  ]) {
    assert.throws(
      () => applyDogboneDressup(inProf, opts),
      (err) => err instanceof CamOperationError && err.code === 'INVALID_PARAMS',
      `Expected INVALID_PARAMS for options=${JSON.stringify(opts)}`,
    );
  }

  // Also check applyTabDressup count validation
  for (const badCount of [NaN, Infinity, 0, -2, 2.5]) {
    assert.throws(
      () => applyTabDressup(inProf, { count: badCount, widthMM: 5, heightMM: 1 }),
      (err) => err instanceof CamOperationError && err.code === 'INVALID_PARAMS',
      `Expected INVALID_PARAMS for tab count=${String(badCount)}`,
    );
  }
});

test('#4700: applyDogboneDressup relieves all 4 corners of closed inside profile including start corner', () => {
  const rect = [[0, 0], [40, 0], [40, 30], [0, 30]];
  const inProf = generateProfileToolpath2D(FLAT_6, PARAMS, {
    contour: rect,
    side: 'inside',
    topZMM: 0,
    bottomZMM: -5,
  });

  const dbIn = applyDogboneDressup(inProf, { style: 'dogbone', overcutMM: 0.05 });
  assert.equal(dbIn.reliefZones.length, 4, `Expected 4 distinct corner relief zones, got ${dbIn.reliefZones.length}`);
  assert.equal(dbIn.reliefCount, 8, `Expected 8 reliefs across 2 Z levels, got ${dbIn.reliefCount}`);
  assert.equal(validateCamToolpathClearance(dbIn.toolpath).ok, true);

  // Verify the origin corner (0, 0) is relieved (zone near (2.086, 2.086))
  const hasOriginCorner = dbIn.reliefZones.some(z => z.x < 5 && z.y < 5);
  assert.equal(hasOriginCorner, true, 'Start/closing corner near (0, 0) must be relieved');

  // Conventional (CW) inside profile must produce the exact same 4 corners
  const inConv = generateProfileToolpath2D(FLAT_6, PARAMS, {
    contour: rect,
    side: 'inside',
    cutDirection: 'conventional',
    topZMM: 0,
    bottomZMM: -5,
  });
  const dbConv = applyDogboneDressup(inConv, { style: 'dogbone', overcutMM: 0.05 });
  assert.equal(dbConv.reliefZones.length, 4);
  assert.equal(dbConv.reliefCount, 8);
});

test('#4700: applyDogboneDressup skips convex outside profile corners and inside L-shape reflex corner', () => {
  const rect = [[0, 0], [40, 0], [40, 30], [0, 30]];
  const outProf = generateProfileToolpath2D(FLAT_6, PARAMS, {
    contour: rect,
    side: 'outside',
    topZMM: 0,
    bottomZMM: -5,
  });
  const dbOut = applyDogboneDressup(outProf, { style: 'dogbone' });
  assert.equal(dbOut.reliefCount, 0, `Convex outside profile must not get dogbone reliefs (got ${dbOut.reliefCount})`);
  assert.equal(dbOut.reliefZones.length, 0);

  // Concave L-shape inside profile: 5 internal 90° corners + 1 reflex 270° corner at (15, 15)
  const lShape = [[0, 0], [40, 0], [40, 15], [15, 15], [15, 30], [0, 30]];
  const lIn = generateProfileToolpath2D(FLAT_6, PARAMS, {
    contour: lShape,
    side: 'inside',
    topZMM: 0,
    bottomZMM: -5,
  });
  const dbLIn = applyDogboneDressup(lIn, { style: 'dogbone', overcutMM: 0.05 });
  assert.equal(dbLIn.reliefZones.length, 5, `L-shape inside must relieve 5 convex corners (got ${dbLIn.reliefZones.length})`);
  assert.equal(dbLIn.reliefCount, 10, `L-shape inside must have 10 reliefs across 2 Z levels (got ${dbLIn.reliefCount})`);
  // Reflex corner (15, 15) inset vertex is (12, 12); old bug inserted relief at ~(11.086, 11.086)
  const hasReflexRelief = dbLIn.reliefZones.some(z => Math.hypot(z.x - 11.086, z.y - 11.086) < 2.0);
  assert.equal(hasReflexRelief, false, 'Reflex 270° corner at (15, 15) must not receive a dogbone relief');

  // Concave L-shape outside profile: only the 1 inward notch at (15, 15) should be relieved
  const lOut = generateProfileToolpath2D(FLAT_6, PARAMS, {
    contour: lShape,
    side: 'outside',
    topZMM: 0,
    bottomZMM: -5,
  });
  const dbLOut = applyDogboneDressup(lOut, { style: 'dogbone', overcutMM: 0.05 });
  assert.equal(dbLOut.reliefZones.length, 1, `L-shape outside must only relieve the 1 inward notch (got ${dbLOut.reliefZones.length})`);
  assert.equal(dbLOut.reliefCount, 2);

  // Pocket with finishPerimeter: only the 4 closed-perimeter corners should be relieved, not raster turnarounds
  const pocket = generatePocketToolpath2D(FLAT_6, { ...PARAMS, retractZMM: 12 }, {
    boundary: [[10, 10], [40, 10], [40, 30], [10, 30]],
    topZMM: 8,
    bottomZMM: 3,
    finishPerimeter: true,
  });
  const dbPocket = applyDogboneDressup(pocket, { style: 'dogbone', overcutMM: 0.05 });
  assert.equal(dbPocket.reliefZones.length, 4, `Rectangular pocket must have exactly 4 corner zones (got ${dbPocket.reliefZones.length})`);
  assert.equal(dbPocket.reliefCount, 8);
});
