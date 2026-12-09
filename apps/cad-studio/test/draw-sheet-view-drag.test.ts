import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultDrawing, type DrawingSettings, type SheetLayout } from '@barocss/cad-model/drawing';
import {
  clampTableAt,
  commitStandardViewDrag,
  commitTableDrag,
  hitPlacedTable,
  hitStandardView,
  previewLayoutWithViewDelta,
} from '../src/ui/drawing/sheetViewDrag';

const LAYOUT: SheetLayout = {
  size: [297, 210],
  scale: 1,
  fits: true,
  frame: [10, 10, 287, 200],
  title: [167, 168, 287, 200],
  views: {
    top: { id: 'top', scale: 1, origin: [40, 60], box: [30, 20, 110, 70] },
    front: { id: 'front', scale: 1, origin: [40, 140], box: [30, 100, 110, 150] },
    right: { id: 'right', scale: 1, origin: [160, 140], box: [150, 100, 220, 150] },
    iso: { id: 'iso', scale: 1, origin: [160, 60], box: [150, 20, 230, 80] },
  },
};

test('hitPlacedTable, clampTableAt, and commitTableDrag move a BOM table cleanly', () => {
  const settings: DrawingSettings = {
    ...defaultDrawing(),
    tables: [{ id: 'bom', from: 'bom' }],
  };
  const placed = [{ id: 'bom', box: [12, 170, 132, 194] as const }];
  const hit = hitPlacedTable([50, 180], placed, settings.tables);
  assert.equal(hit?.id, 'bom');
  assert.equal(hitPlacedTable([200, 50], placed, settings.tables), null);

  const clamped = clampTableAt([-20, 250], placed[0].box, LAYOUT.frame);
  assert.deepEqual(clamped, [12, 174]);

  const next = commitTableDrag(settings, 'bom', [25.44, 165.26]);
  assert.deepEqual(next.tables?.[0].at, [25.4, 165.3]);
  assert.equal(next.tables?.[0].corner, 'top-left');
});

test('hitStandardView, previewLayoutWithViewDelta, and commitStandardViewDrag move standard views cleanly', () => {
  const hit = hitStandardView([180, 50], LAYOUT);
  assert.equal(hit?.id, 'iso');
  assert.equal(hitStandardView([5, 5], LAYOUT), null);

  const preview = previewLayoutWithViewDelta(LAYOUT, 'iso', [15, -10]);
  assert.deepEqual(preview.views.iso.origin, [175, 50]);
  assert.deepEqual(preview.views.iso.box, [165, 10, 245, 70]);
  assert.deepEqual(preview.views.top.origin, LAYOUT.views.top.origin);

  const s1 = commitStandardViewDrag(defaultDrawing(), 'iso', [15, -10]);
  assert.deepEqual(s1.viewOffsets, { iso: [15, -10] });
  const s2 = commitStandardViewDrag(s1, 'iso', [-15, 10]);
  assert.equal(s2.viewOffsets, undefined);
});
