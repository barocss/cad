import test from 'node:test';
import assert from 'node:assert/strict';
import { simulateCutZMap } from '../src/index.ts';

test('#4539 simulateCutZMap clips long rapid moves to stock AABB and caps extreme Z-map interpolation steps', () => {
  const t0 = performance.now();
  const res = simulateCutZMap(
    {
      operation: 'pocket',
      tool: { diameterMM: 6, fluteCount: 2, type: 'flat' },
      params: {
        spindleRpm: 10000,
        feedRateMMPerMin: 500,
        plungeRateMMPerMin: 200,
        rapidRateMMPerMin: 5000,
        stepdownMM: 1,
        stepoverMM: 2,
        safeZMM: 10,
      },
      moves: [
        { kind: 'rapid', x: 0, y: 0, z: 10 },
        { kind: 'rapid', x: 1e8, y: 0, z: 10 },
      ],
      stats: { totalLengthMM: 1e8, cutLengthMM: 0, rapidLengthMM: 1e8, estimatedTimeSec: 1 },
    },
    { minX: 0, maxX: 10, minY: 0, maxY: 10, stockTopZMM: 0, stockBottomZMM: -10, nx: 20, ny: 20 },
  );
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 200, `expected <200ms after AABB clipping, took ${elapsedMs.toFixed(1)}ms`);
  assert.equal(res.rapidCollisions.length, 0);

  // Huge vertical plunge inside stock exceeding MAX_ZMAP_SEGMENT_STEPS -> RangeError immediately
  assert.throws(
    () =>
      simulateCutZMap(
        {
          operation: 'pocket',
          tool: { diameterMM: 6, fluteCount: 2, type: 'flat' },
          params: {
            spindleRpm: 10000,
            feedRateMMPerMin: 500,
            plungeRateMMPerMin: 200,
            rapidRateMMPerMin: 5000,
            stepdownMM: 1,
            stepoverMM: 2,
            safeZMM: 10,
          },
          moves: [
            { kind: 'cut', x: 5, y: 5, z: 0 },
            { kind: 'cut', x: 5, y: 5, z: -1e8 },
          ],
          stats: { totalLengthMM: 1e8, cutLengthMM: 1e8, rapidLengthMM: 0, estimatedTimeSec: 1 },
        },
        { minX: 0, maxX: 10, minY: 0, maxY: 10, stockTopZMM: 0, stockBottomZMM: -10, nx: 20, ny: 20 },
      ),
    RangeError,
  );
});
