import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatCutListMarkdown,
  nestCutLengths1D,
} from '../src/cutlist-nesting.ts';

test('nestCutLengths1D packs cuts with saw kerf using First-Fit Decreasing', () => {
  const res = nestCutLengths1D([3200, 2700, 2700, 1500], 6000, 3);
  assert.equal(res.bars.length, 2);
  assert.equal(res.totalStockMm, 12000);
  assert.equal(res.totalCutMm, 10100);
  assert.ok(res.utilization > 0.8 && res.utilization < 1);
  assert.throws(() => nestCutLengths1D([6100], 6000));
  assert.throws(() => nestCutLengths1D([1000], 6000, -1));
});

test('formatCutListMarkdown renders rows and totals row', () => {
  const md = formatCutListMarkdown({
    density: 7.85,
    material: 'S275',
    rows: [
      {
        item: 1,
        section: 'SHS 40x40x3',
        mirrored: false,
        quantity: 4,
        pieces: ['m1', 'm2', 'm3', 'm4'],
        axisLength: 1000,
        fromVolume: false,
        longPoint: 1000,
        ends: [{ kind: 'square' }, { kind: 'square' }],
        mass: 3420,
        totalMass: 13680,
      },
    ],
    totals: { quantity: 4, axisLength: 4000, mass: 13680 },
  });
  assert.ok(md.includes('| Item | Section | Qty |'));
  assert.ok(md.includes('| 1 | SHS 40x40x3 | 4 | 1000.0 | 1000.0 | 3420.0 | 13680.0 |'));
  assert.ok(md.includes('| **Total** | — | **4** | **4000.0** | — | — | **13680.0** |'));
});

test('#5192 nestCutLengths1D reports kerfLossMm per bar and totalKerfMm conserving stock length exactly', () => {
  const res = nestCutLengths1D([500, 496], 1000, 4);
  assert.equal(res.bars.length, 1);
  assert.equal(res.bars[0].kerfLossMm, 4);
  assert.equal(res.totalStockMm, 1000);
  assert.equal(res.totalCutMm, 996);
  assert.equal(res.totalKerfMm, 4);
  assert.equal(res.totalWasteMm, 0);
  assert.equal(res.totalCutMm + res.totalKerfMm + res.totalWasteMm, res.totalStockMm);

  const multi = nestCutLengths1D([3200, 2700, 2700, 1500], 6000, 3);
  assert.equal(multi.totalKerfMm, 6);
  assert.equal(multi.totalCutMm + multi.totalKerfMm + multi.totalWasteMm, multi.totalStockMm);
});
