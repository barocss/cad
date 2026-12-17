import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CamOperationError,
  applyDogboneDressup,
  generateFaceToolpath2D,
  generateHelixBoreToolpath,
  generateProfileToolpath2D,
} from '../src/index.ts';

const tool = { number: 1, kind: 'flat-endmill', diameterMM: 6, flutes: 3 };
const params = {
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
    `${label} must throw CamOperationError(INVALID_PARAMS)`,
  );
}

test('generateHelixBoreToolpath rejects non-finite or out-of-range segmentsPerTurn (#4701)', () => {
  for (const bad of [NaN, Infinity, -Infinity, 0, -8, 4, 12.5]) {
    assertInvalidParams(
      () =>
        generateHelixBoreToolpath(tool, params, {
          holes: [{ center: [10, 10], diameterMM: 12 }],
          topZMM: 0,
          bottomZMM: -10,
          segmentsPerTurn: bad,
        }),
      `segmentsPerTurn=${String(bad)}`,
    );
  }

  const valid = generateHelixBoreToolpath(tool, params, {
    holes: [{ center: [10, 10], diameterMM: 12 }],
    topZMM: 0,
    bottomZMM: -10,
    segmentsPerTurn: 16,
  });
  assert.ok(valid.moves.length > 16);
  for (const m of valid.moves) {
    assert.ok(Number.isFinite(m.x) && Number.isFinite(m.y) && Number.isFinite(m.z));
  }
});

test('generateFaceToolpath2D rejects non-finite rasterAngleDeg (#4701)', () => {
  for (const bad of [NaN, Infinity, -Infinity]) {
    for (const pattern of ['zigzag', 'offset']) {
      assertInvalidParams(
        () =>
          generateFaceToolpath2D(tool, params, {
            boundary: [
              [0, 0],
              [40, 0],
              [40, 30],
              [0, 30],
            ],
            topZMM: 0,
            bottomZMM: -2,
            pattern,
            rasterAngleDeg: bad,
          }),
        `pattern=${pattern} rasterAngleDeg=${String(bad)}`,
      );
    }
  }

  const valid = generateFaceToolpath2D(tool, params, {
    boundary: [
      [0, 0],
      [40, 0],
      [40, 30],
      [0, 30],
    ],
    topZMM: 0,
    bottomZMM: -2,
    rasterAngleDeg: 30,
  });
  for (const m of valid.moves) {
    assert.ok(Number.isFinite(m.x) && Number.isFinite(m.y) && Number.isFinite(m.z));
  }
});

test('applyDogboneDressup rejects invalid overcutMM and corner angle bounds (#4701)', () => {
  const profile = generateProfileToolpath2D(tool, params, {
    contour: [
      [0, 0],
      [40, 0],
      [40, 30],
      [0, 30],
    ],
    side: 'inside',
    topZMM: 0,
    bottomZMM: -5,
  });

  for (const bad of [NaN, Infinity, -Infinity, -0.1]) {
    assertInvalidParams(
      () => applyDogboneDressup(profile, { overcutMM: bad }),
      `overcutMM=${String(bad)}`,
    );
  }

  for (const bad of [NaN, Infinity, -Infinity, 0, -10, 180, 200]) {
    assertInvalidParams(
      () => applyDogboneDressup(profile, { minCornerAngleDeg: bad }),
      `minCornerAngleDeg=${String(bad)}`,
    );
    assertInvalidParams(
      () => applyDogboneDressup(profile, { maxCornerAngleDeg: bad }),
      `maxCornerAngleDeg=${String(bad)}`,
    );
  }

  assertInvalidParams(
    () => applyDogboneDressup(profile, { minCornerAngleDeg: 120, maxCornerAngleDeg: 60 }),
    'minCornerAngleDeg > maxCornerAngleDeg',
  );

  const valid = applyDogboneDressup(profile, { overcutMM: 0, minCornerAngleDeg: 60, maxCornerAngleDeg: 120 });
  for (const m of valid.toolpath.moves) {
    assert.ok(Number.isFinite(m.x) && Number.isFinite(m.y) && Number.isFinite(m.z));
  }
});
