import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultDrawing, readDrawing } from '../src/drawing/types';
import { layoutSheet, type DrawingViews, type SheetLayout } from '../src/drawing/views';
import { roomIn } from '../src/drawing/sheetPacking';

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
