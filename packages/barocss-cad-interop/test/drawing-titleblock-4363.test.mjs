import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart } from '@barocss/cad';
import { part } from '@barocss/cad/api';
import {
  buildDrawingSheet,
  exportDrawingSheetDxf,
  exportDrawingSheetSvg,
} from '../src/index.ts';

test('#4363: exportDrawingSheetSvg and exportDrawingSheetDxf succeed when titleBlock is omitted', () => {
  const b = evaluateCadPart(part('b').box({ w: 40, d: 30, h: 20 }).doc).outputs[0].brep;
  const sheet = buildDrawingSheet({ breps: [b], views: ['front', 'top'] });
  const svg = exportDrawingSheetSvg(sheet);
  assert.ok(svg.includes('<svg') && svg.includes('</svg>'));
  const dxf = exportDrawingSheetDxf(sheet);
  assert.ok(typeof dxf.text === 'string' && dxf.text.includes('EOF'));

  // Also test explicitly undefined titleBlock passed directly to exporters
  const sheetNoTb = { ...sheet, titleBlock: undefined };
  assert.ok(exportDrawingSheetSvg(sheetNoTb).includes('</svg>'));
  assert.ok(exportDrawingSheetDxf(sheetNoTb).text.includes('EOF'));
});
