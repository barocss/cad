import test from 'node:test';
import assert from 'node:assert/strict';
import { extrudeProfileWithHoles } from '@barocss/cad/brep';
import {
  buildDrawingDxfDocument,
  computeSheetLayout,
  convertLengthFromMm,
  exportDrawingDxf,
  formatDimensionLength,
  formatDisplayLength,
  formatDisplayMass,
  formatFractionalInches,
  projectBreps,
  renderPdf,
  resolveLinearDrawingDimension,
  type DrawingDimension,
} from '../src/index.ts';
import { transformViewPoint } from '../src/sheet-layout.ts';

function buildTallHoledPlate() {
  // 100 mm wide × 155 mm tall × 8 mm thick plate with two circular bores for A4 beside-title-block 1:1 test
  return extrudeProfileWithHoles({
    id: 'tall_mounting_plate',
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [100, 0] },
      { kind: 'line', start: [100, 155] },
      { kind: 'line', start: [0, 155] },
    ],
    holes: [
      [
        { kind: 'arc', start: [38, 45], center: [30, 45], direction: 'ccw' },
        { kind: 'arc', start: [22, 45], center: [30, 45], direction: 'ccw' },
      ],
      [
        { kind: 'arc', start: [78, 105], center: [70, 105], direction: 'ccw' },
        { kind: 'arc', start: [62, 105], center: [70, 105], direction: 'ccw' },
      ],
    ],
    height: 8,
  });
}

test('single-view beside-title-block auto-scale picks A4 1:1 instead of 1:2 when PMI table is absent (#30741)', () => {
  const plate = buildTallHoledPlate();
  const doc = projectBreps([plate], { view: 'top' });

  // Without PMI table: beside-title-block box (125 × 178 mm) fits 100 × 155 mm at 1:1!
  const layoutBeside = computeSheetLayout(doc, {
    sheet: 'A4',
    orientation: 'landscape',
    titleBlock: { title: 'Tall Mounting Plate', partNumber: 'TMP-100' },
  });
  assert.equal(layoutBeside.scale, 1, `expected A4 1:1 beside title block, got ${layoutBeside.scaleLabel}`);
  assert.equal(layoutBeside.scaleLabel, '1:1');
  assert.ok(layoutBeside.titleBlockRect !== null);
  assert.ok(
    layoutBeside.drawingRect.x + layoutBeside.drawingRect.width <= layoutBeside.titleBlockRect.x + 1e-6,
    'single view placed beside title block must stay strictly left of titleBlockRect',
  );
  assert.equal(layoutBeside.drawingRect.y, layoutBeside.borderRect.y + 6);

  // With PMI table occupying bottom-left: must stay above title block & PMI table (1:2) without overlap
  const layoutWithPmi = computeSheetLayout(doc, {
    sheet: 'A4',
    orientation: 'landscape',
    titleBlock: { title: 'Tall Mounting Plate', partNumber: 'TMP-100' },
    pmi: [{ kind: 'datum', label: 'A', targetFace: 'top' }],
  });
  assert.ok(layoutWithPmi.pmiTableRect !== null);
  assert.ok(
    layoutWithPmi.drawingRect.y >= layoutWithPmi.pmiTableRect.y + layoutWithPmi.pmiTableRect.height,
    'drawingRect must clear pmiTableRect when PMI table is present',
  );
  assert.ok(layoutWithPmi.scale < layoutBeside.scale, 'PMI table reserve drops scale below beside-title-block 1:1');
});

test('point-to-line and circle-to-circle dimensions compute exact distances and render in PDF and DXF (#30739)', () => {
  const p2lOnSeg = resolveLinearDrawingDimension({
    kind: 'point-to-line',
    point: [30, 45],
    lineStart: [0, 0],
    lineEnd: [100, 0],
    offset: 12,
  });
  assert.ok(p2lOnSeg);
  assert.ok(Math.abs(p2lOnSeg.measuredModel - 45) < 1e-9);
  assert.deepEqual(p2lOnSeg.p1, [30, 0]);
  assert.deepEqual(p2lOnSeg.p2, [30, 45]);
  assert.equal(p2lOnSeg.referenceExtension, undefined);

  const p2lOffSeg = resolveLinearDrawingDimension({
    kind: 'point-to-line',
    point: [120, 30],
    lineStart: [0, 0],
    lineEnd: [100, 0],
    offset: 10,
  });
  assert.ok(p2lOffSeg);
  assert.ok(Math.abs(p2lOffSeg.measuredModel - 30) < 1e-9);
  assert.deepEqual(p2lOffSeg.referenceExtension, [[100, 0], [120, 0]]);

  // 3-4-5 right triangle: c1=(30,45) to c2=(70,105) -> dx=40, dy=60, dist=sqrt(5200)=72.111
  const c2cCenter = resolveLinearDrawingDimension({
    kind: 'circle-to-circle',
    c1: [30, 45],
    c2: [70, 105],
    r1: 8,
    r2: 8,
  });
  assert.ok(c2cCenter);
  assert.ok(Math.abs(c2cCenter.measuredModel - Math.hypot(40, 60)) < 1e-9);
  assert.equal(c2cCenter.centerMarks?.length, 2);

  const c2cMin = resolveLinearDrawingDimension({
    kind: 'circle-to-circle',
    c1: [30, 45],
    c2: [70, 105],
    r1: 8,
    r2: 8,
    mode: 'min',
  });
  assert.ok(c2cMin);
  assert.ok(Math.abs(c2cMin.measuredModel - (Math.hypot(40, 60) - 16)) < 1e-9);

  const c2cHoriz = resolveLinearDrawingDimension({
    kind: 'circle-to-circle',
    c1: [30, 45],
    c2: [70, 105],
    r1: 8,
    r2: 8,
    axis: 'horizontal',
  });
  assert.ok(c2cHoriz);
  assert.ok(Math.abs(c2cHoriz.measuredModel - 40) < 1e-9);

  // Full PDF & DXF sheet export with both new dimension kinds on A4 1:1 beside-title-block layout
  const plate = buildTallHoledPlate();
  const doc = projectBreps([plate], { view: 'top' });
  const dims: readonly DrawingDimension[] = [
    { kind: 'point-to-line', viewId: 'top', point: [30, 45], lineStart: [0, 0], lineEnd: [100, 0], offset: -12 },
    { kind: 'circle-to-circle', viewId: 'top', c1: [30, 45], c2: [70, 105], r1: 8, r2: 8, offset: 14 },
    { kind: 'circle-to-circle', viewId: 'top', c1: [30, 45], c2: [70, 105], r1: 8, r2: 8, axis: 'horizontal', offset: -18 },
  ];

  const pdf = renderPdf(doc, {
    sheet: 'A4',
    orientation: 'landscape',
    titleBlock: { title: 'Tall Mounting Plate', partNumber: 'TMP-100' },
    dimensions: dims,
  });
  assert.equal(pdf.layout.scale, 1);
  const pdfText = new TextDecoder('latin1').decode(pdf.bytes);
  assert.match(pdfText, /\(45\)/);
  assert.match(pdfText, /\(72\.11\)/);
  assert.match(pdfText, /\(40\)/);

  const dxfDoc = buildDrawingDxfDocument(doc, {
    sheet: 'A4',
    orientation: 'landscape',
    titleBlock: { title: 'Tall Mounting Plate', partNumber: 'TMP-100' },
    dimensions: dims,
  });
  const centerEntities = dxfDoc.dxfDocument.entities.filter(e => e.layer === 'CENTER');
  const dimTextEntities = dxfDoc.dxfDocument.entities.filter(e => e.layer === 'DIM' && e.type === 'text');
  assert.ok(centerEntities.length >= 4, 'circle-to-circle must emit CENTER layer crosshairs');
  const labels = dimTextEntities.map(e => (e.type === 'text' ? e.text : ''));
  assert.ok(labels.includes('45'));
  assert.ok(labels.includes('72.11'));
  assert.ok(labels.includes('40'));

  const dxfRes = exportDrawingDxf(doc, {
    sheet: 'A4',
    orientation: 'landscape',
    dimensions: dims,
  });
  assert.match(dxfRes.text, /EOF/);
});

test('#5406 sheet-layout formatting, transformViewPoint, and resolveLinearDrawingDimension reject non-finite inputs', () => {
  const nonFinite = [NaN, Infinity, -Infinity] as const;

  for (const bad of nonFinite) {
    assert.throws(() => convertLengthFromMm(bad, 'mm'), RangeError);
    assert.throws(() => convertLengthFromMm(bad, 'in'), RangeError);
    assert.throws(() => formatDisplayLength(bad, 'mm'), RangeError);
    assert.throws(() => formatDisplayLength(bad, 'in'), RangeError);
    assert.throws(() => formatFractionalInches(bad, 16), RangeError);
    assert.throws(() => formatDimensionLength(bad, 'in', 'fractional-inch', 16), RangeError);
    assert.throws(() => formatDimensionLength(bad, 'mm', 'decimal'), RangeError);
    assert.throws(() => formatDisplayMass(bad, 'mm'), RangeError);
    assert.throws(() => formatDisplayMass(bad, 'in'), RangeError);
  }
  assert.throws(() => formatDisplayLength(10, 'mm', NaN), RangeError);
  assert.throws(() => formatDisplayLength(10, 'mm', -1), RangeError);
  assert.throws(() => formatDisplayLength(10, 'mm', 1.5), RangeError);
  // Overflowing finite magnitude in fractional inches must throw instead of hanging in gcdPositive
  assert.throws(() => formatFractionalInches(Number.MAX_VALUE, 64), RangeError);
  assert.throws(() => formatFractionalInches(-Number.MAX_VALUE, 64), RangeError);
  assert.throws(() => formatDimensionLength(Number.MAX_VALUE, 'in', 'fractional-inch', 64), RangeError);

  const validView = {
    id: 'front',
    label: 'FRONT',
    originX: 10,
    originY: 20,
    scale: 2,
    box: { x: 0, y: 0, width: 100, height: 100 },
    projection: {} as never,
  };
  assert.deepEqual(transformViewPoint(validView, [5, 6]), [20, 32]);
  for (const bad of nonFinite) {
    assert.throws(() => transformViewPoint({ ...validView, scale: bad }, [5, 6]), RangeError);
    assert.throws(() => transformViewPoint({ ...validView, originX: bad }, [5, 6]), RangeError);
    assert.throws(() => transformViewPoint({ ...validView, originY: bad }, [5, 6]), RangeError);
    assert.throws(() => transformViewPoint(validView, [bad, 6]), RangeError);
    assert.throws(() => transformViewPoint(validView, [5, bad]), RangeError);
  }
  // Overflowing finite inputs that produce non-finite sheet coordinates must throw
  assert.throws(() => transformViewPoint({ ...validView, scale: 1e308 }, [10, 0]), RangeError);
  assert.throws(() => transformViewPoint({ ...validView, originY: 1e308, scale: 1 }, [0, 1e308]), RangeError);

  // resolveLinearDrawingDimension returns null for any non-finite input across all 3 kinds
  for (const bad of nonFinite) {
    assert.equal(resolveLinearDrawingDimension({ kind: 'linear', p1: [bad, 0], p2: [10, 0], offset: 5 }), null);
    assert.equal(resolveLinearDrawingDimension({ kind: 'linear', p1: [0, 0], p2: [10, bad], offset: 5 }), null);
    assert.equal(resolveLinearDrawingDimension({ kind: 'linear', p1: [0, 0], p2: [10, 0], offset: bad }), null);
    assert.equal(resolveLinearDrawingDimension({ kind: 'linear', p1: [0, 0], p2: [10, 0], textHeightMm: bad }), null);
    assert.equal(resolveLinearDrawingDimension({ kind: 'point-to-line', point: [bad, 5], lineStart: [0, 0], lineEnd: [10, 0], offset: 5 }), null);
    assert.equal(resolveLinearDrawingDimension({ kind: 'point-to-line', point: [5, 5], lineStart: [bad, 0], lineEnd: [10, 0], offset: 5 }), null);
    assert.equal(resolveLinearDrawingDimension({ kind: 'point-to-line', point: [5, 5], lineStart: [0, 0], lineEnd: [10, bad], offset: 5 }), null);
    assert.equal(resolveLinearDrawingDimension({ kind: 'circle-to-circle', c1: [bad, 0], c2: [10, 0], r1: 2, r2: 2 }), null);
    assert.equal(resolveLinearDrawingDimension({ kind: 'circle-to-circle', c1: [0, 0], c2: [10, 0], r1: bad, r2: 2 }), null);
    assert.equal(resolveLinearDrawingDimension({ kind: 'circle-to-circle', c1: [0, 0], c2: [10, 0], r1: 2, r2: bad }), null);
  }
  // Overflowing finite coordinates that produce Infinity distance also return null
  assert.equal(resolveLinearDrawingDimension({ kind: 'linear', p1: [-1e308, 0], p2: [1e308, 0] }), null);
});
