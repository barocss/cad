import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createMultiDexelStock,
  estimateStockVolume,
  generateTrochoidalSlotPath,
  subtractCylinderFromStock,
} from '../src/cam/multi-dexel-stock.ts';

test('multi-dexel stock initializes exact box volume and rejects invalid bounds', () => {
  const stock = createMultiDexelStock({ min: [0, 0, 0], max: [20, 10, 10], step: 1 });
  assert.ok(Math.abs(estimateStockVolume(stock) - 2000) < 1e-6);
  assert.throws(() => createMultiDexelStock({ min: [0, 0, 0], max: [10, 10, 10], step: 0 }));
  assert.throws(() => createMultiDexelStock({ min: [5, 0, 0], max: [5, 10, 10], step: 1 }));
});

test('subtractCylinderFromStock cuts internal undercuts splitting Z-dexel spans', () => {
  const stock = createMultiDexelStock({ min: [0, 0, 0], max: [20, 20, 20], step: 1 });
  const initialVol = estimateStockVolume(stock);

  // Internal cavity from z=5 to z=15 leaves top and bottom skins intact (2 spans).
  subtractCylinderFromStock(stock, 10, 10, 5, 15, 4);
  const centerIdx = 10 * stock.zGrid.uCount + 10;
  assert.equal(stock.zGrid.rays[centerIdx].length, 2);
  assert.equal(stock.zGrid.rays[centerIdx][0].max, 5);
  assert.equal(stock.zGrid.rays[centerIdx][1].min, 15);

  const expectedCut = Math.PI * 16 * 10;
  const actualCut = initialVol - estimateStockVolume(stock);
  assert.ok(Math.abs(actualCut - expectedCut) < expectedCut * 0.15);
});

test('generateTrochoidalSlotPath emits bounded engage/retract loops', () => {
  const pts = generateTrochoidalSlotPath(0, 20, 5, 16, 8, 2, 8);
  assert.equal(pts.length, 10 * 8);
  const hasEngage = pts.some(p => p.feedMode === 'engage');
  const hasRetract = pts.some(p => p.feedMode === 'retract');
  assert.ok(hasEngage && hasRetract);
  for (const p of pts) {
    assert.ok(p.y >= 1 - 1e-9 && p.y <= 9 + 1e-9);
  }
  assert.throws(() => generateTrochoidalSlotPath(0, 10, 0, 6, 8, 2));
});
