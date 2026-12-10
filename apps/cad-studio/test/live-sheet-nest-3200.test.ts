import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LIVE_SHEET_NEST_DEFAULTS,
  SHEET_STOCK_PRESETS,
  evaluateLiveSheetNest,
} from '../src/ui/liveSheetNestPanelModel';

test('Interactive 2D Sheet Metal Nesting & DXF (#3200): nests kits, renders SVG & exports valid DXF', () => {
  for (const stock of SHEET_STOCK_PRESETS) {
    const res = evaluateLiveSheetNest({
      ...LIVE_SHEET_NEST_DEFAULTS,
      stockId: stock.id,
      batchMultiplier: 2,
    });
    assert.equal(res.valid, true, `${stock.id} failed: ${res.error}`);
    assert.ok(res.placedCount >= 6);
    assert.ok(res.utilizationPct > 1 && res.utilizationPct <= 100);
    assert.ok(res.sheetSvg.includes('<svg'));
    assert.ok(res.sheetDxf.includes('LWPOLYLINE'));
    assert.ok(res.reliefMinSizeMM > 0.5);
  }
});
