import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc } from '@barocss/cad-model/doc';
import {
  defaultDrawing,
  readDrawing,
  sheetCount,
  sheetName,
  DRAWING_SHEET_SIZES,
  buildDrawingSheet,
  exportDrawingSheetSvg,
} from '../src/index.ts';
import { part } from '@barocss/cad/api';
import { evaluateCadPart } from '@barocss/cad';

test('@barocss/cad-drawing reads document drawing settings and renders associative SVG sheets', () => {
  const doc = emptyDoc();
  const settings = readDrawing(doc.drawing);
  assert.deepEqual(settings.sheet, defaultDrawing().sheet);
  assert.equal(sheetCount(settings), 1);
  assert.equal(typeof sheetName(settings, 0), 'string');
  assert.ok(DRAWING_SHEET_SIZES.A4);

  const boxBrep = evaluateCadPart(part('plate').box({ w: 40, d: 25, h: 8 }).doc).outputs[0].brep;
  const built = buildDrawingSheet({
    breps: [boxBrep],
    sheetSize: 'A4',
    titleBlock: { title: 'Test Plate', partNumber: 'DRW-001' },
  });
  const svg = exportDrawingSheetSvg(built);
  assert.ok(svg.includes('<svg') && svg.includes('Test Plate'));
});
