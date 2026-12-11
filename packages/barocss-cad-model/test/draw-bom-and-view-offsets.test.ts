import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultDrawing, readDrawing } from '../src/drawing/types';
import { layoutSheet, type DrawingViews, type SheetLayout } from '../src/drawing/views';
import { roomIn, tableGroups } from '../src/drawing/sheetPacking';
import type { TableContent } from '../src/drawing/tables';

function sampleViews(): DrawingViews {
  const proj = {
    min: [0, 0] as [number, number],
    max: [60, 40] as [number, number],
    edges: [],
    faces: [],
  };
  return {
    top: proj,
    front: proj,
    right: proj,
    iso: proj,
  } as unknown as DrawingViews;
}

test('roomIn uses open lower-left strip beside title block when area above title block is occupied', () => {
  const layout: SheetLayout = {
    size: [297, 210],
    scale: 1,
    fits: true,
    frame: [10, 10, 287, 200],
    title: [167, 168, 287, 200],
    views: {} as SheetLayout['views'],
  };
  // Block the entire area above the title block (y = 10..166).
  const taken: [number, number, number, number][] = [
    layout.title,
    [10, 10, 287, 166],
  ];
  // A compact 120×20 mm BOM table should fit cleanly in the lower-left strip beside the title block.
  const at = roomIn(layout, taken, 120, 20);
  assert.ok(at, 'expected BOM table to find intact room beside title block');
  assert.ok(at[0] >= 10 && at[0] + 120 <= 167, `expected table left of title block, got x=${at[0]}`);
  assert.ok(at[1] >= 166 && at[1] + 20 <= 200, `expected table in bottom strip, got y=${at[1]}`);
});

test('layoutSheet applies viewOffsets and readDrawingSettings validates and round-trips them', () => {
  const base = defaultDrawing();
  const baseLayout = layoutSheet(sampleViews(), base);
  const moved = readDrawing({
    ...base,
    viewOffsets: {
      iso: [18.5, -12],
      front: [0, 0],
      unknownView: [5, 5],
    },
  });
  assert.deepEqual(moved.viewOffsets, { iso: [18.5, -12] });

  const movedLayout = layoutSheet(sampleViews(), moved);
  assert.ok(Math.abs(movedLayout.views.iso.origin[0] - (baseLayout.views.iso.origin[0] + 18.5)) < 1e-6);
  assert.ok(Math.abs(movedLayout.views.iso.origin[1] - (baseLayout.views.iso.origin[1] - 12)) < 1e-6);
  assert.deepEqual(movedLayout.views.top.origin, baseLayout.views.top.origin);
});

test('layoutSheet shifts standard views lower-left when auto-placed BOM is active so a 9-row BOM fits intact without splitting', () => {
  // Compact 1:20 robot-arm-like views (about 40x32 mm each on A4)
  const proj = { min: [0, 0] as [number, number], max: [700, 560] as [number, number], edges: [], faces: [] };
  const views = { top: proj, front: proj, right: proj, iso: proj } as unknown as DrawingViews;
  const settings = {
    ...defaultDrawing(),
    scale: 0.05,
    tables: [{ id: 'bom', from: 'bom' as const, title: 'BILL OF MATERIALS' }],
  };
  const layout = layoutSheet(views, settings);
  // Views are left-biased (not dead-centered), leaving an uninterrupted right column for the BOM table
  assert.ok(layout.views.top.box[0] < 40, `expected left-biased top view, got x0=${layout.views.top.box[0]}`);

  const bomContent: TableContent = {
    title: 'BILL OF MATERIALS',
    columns: [
      { key: 'no', label: 'NO.' },
      { key: 'item', label: 'ITEM' },
      { key: 'qty', label: 'QTY' },
      { key: 'material', label: 'MATERIAL' },
      { key: 'row', label: 'ROW' },
      { key: 'source', label: 'SOURCE' },
      { key: 'bought', label: 'BOUGHT' },
      { key: 'mass', label: 'MASS [g]' },
    ],
    rows: [
      ['1', 'T-slot profile 20 20x20', 1, 'Aluminium 6061', '—', 'tslot-20@0.1.0/profile:2020', 'bought (library part)', 57.2],
      ['2', 'Angle bracket 20', 1, 'Aluminium 6061', '—', 'tslot-20@0.1.0/angle-bracket', 'bought (library part)', 4.4],
      ['3', 'b0', 1, '—', '—', '—', 'made', 12723.5],
      ['4', 'b1', 1, '—', '—', '—', 'made', 6376.0],
      ['5', 'b2', 1, '—', '—', '—', 'made', 5122.1],
      ['6', 'b3', 1, '—', '—', '—', 'made', 3513.7],
      ['7', 'b4', 1, '—', '—', '—', 'made', 618.5],
      ['8', 'b5', 1, '—', '—', '—', 'made', 758.9],
      ['9', 'b6', 1, '—', '—', '—', 'made', 254.1],
    ],
    notes: [
      '2 parts; the mass is each line\'s whole (an element\'s is in its part\'s)',
      'Rows and sources are yours (none built in); not validated for manufacturing',
    ],
  };

  const { placed } = tableGroups(layout, settings, [], () => bomContent);
  assert.equal(placed.length, 1, `expected 1 intact BOM table (not split blocks), got ${placed.length}`);
  assert.equal(placed[0].part, undefined, 'BOM table should not be split into parts');
  // Verify the intact table does not overlap any standard view or the title block
  const [bx0, by0, bx1, by1] = placed[0].box;
  for (const v of Object.values(layout.views)) {
    if (!v || v.hidden) continue;
    const overlap = bx0 < v.box[2] && bx1 > v.box[0] && by0 < v.box[3] && by1 > v.box[1];
    assert.equal(overlap, false, `BOM box [${placed[0].box.join(',')}] overlaps view ${v.id} [${v.box.join(',')}]`);
  }
  const [tx0, ty0, tx1, ty1] = layout.title;
  assert.equal(bx0 < tx1 && bx1 > tx0 && by0 < ty1 && by1 > ty0, false, 'BOM box must not overlap title block');
});
