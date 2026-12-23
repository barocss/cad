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
  // slotWidth=16, toolD=8 => toolR=4, loopR=4 => center X in [8, 12] (4 mm travel / stepover 2 = 2 loops)
  assert.equal(pts.length, 2 * 8);
  const hasEngage = pts.some(p => p.feedMode === 'engage');
  const hasRetract = pts.some(p => p.feedMode === 'retract');
  assert.ok(hasEngage && hasRetract);
  for (const p of pts) {
    assert.ok(p.x - 4 >= -1e-9 && p.x + 4 <= 20 + 1e-9, `cutter X edge out of [0,20]: ${p.x}`);
    assert.ok(p.y >= 1 - 1e-9 && p.y <= 9 + 1e-9);
  }
  assert.throws(() => generateTrochoidalSlotPath(0, 10, 0, 6, 8, 2));
});

test('multi-dexel preserves exact volume for non-divisible step and trochoidal path stays strictly inside blind slot walls', () => {
  // 10 x 10 x 10 mm block with step = 3 mm must integrate to exact 1000 mm^3 (not 810 mm^3)
  const stock = createMultiDexelStock({ min: [0, 0, 0], max: [10, 10, 10], step: 3 });
  const vol = estimateStockVolume(stock);
  assert.ok(Math.abs(vol - 1000) < 1e-9, `expected exact 1000 mm^3, got ${vol}`);

  // Blind slot [0, 20] mm, slotWidth=16, toolDiameter=6 (toolR=3, loopR=5)
  const tr = generateTrochoidalSlotPath(0, 20, 0, 16, 6, 2, 12);
  const minCutterX = Math.min(...tr.map(p => p.x)) - 3;
  const maxCutterX = Math.max(...tr.map(p => p.x)) + 3;
  const minCutterY = Math.min(...tr.map(p => p.y)) - 3;
  const maxCutterY = Math.max(...tr.map(p => p.y)) + 3;
  assert.ok(minCutterX >= -1e-9, `left blind-slot overcut: ${minCutterX}`);
  assert.ok(maxCutterX <= 20 + 1e-9, `right blind-slot overcut: ${maxCutterX}`);
  assert.ok(minCutterY >= -8 - 1e-9 && maxCutterY <= 8 + 1e-9, `Y overcut: [${minCutterY}, ${maxCutterY}]`);

  // Verify continuous cycloidal transitions without discontinuous inter-loop jumps
  let maxStep = 0;
  for (let i = 1; i < tr.length; i++) {
    const d = Math.hypot(tr[i].x - tr[i - 1].x, tr[i].y - tr[i - 1].y);
    if (d > maxStep) maxStep = d;
  }
  // Single chord on R=5 circle with 12 segments is 2*5*sin(15 deg) = 2.588 mm (+ small continuous dx)
  assert.ok(maxStep < 2.9, `expected smooth continuous trochoid steps < 2.9 mm, got ${maxStep}`);
});
