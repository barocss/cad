import test from 'node:test';
import assert from 'node:assert/strict';

import { nestSheetParts, nestPartFromFlatPattern, exportTrueShapeNestSvg } from '../src/index.ts';
import { evaluateCadPart, outputOf } from '@barocss/cad';
import { flatPattern } from '../../barocss-cad-sheet/src/index.ts';

test('True-Shape Nesting: interlocks two 40x40 L-brackets into a 60x60 sheet (impossible for AABB packers) with exact kerf', () => {
  // L-bracket: 40x40 outer bounding box, leg thickness 10 mm, true area = 700 mm^2
  const lBracket = [
    [0, 0],
    [40, 0],
    [40, 10],
    [10, 10],
    [10, 40],
    [0, 40],
  ];

  // Sheet is 60x60 with 3 mm margin => usable 54x54.
  // Two 40x40 bounding boxes CANNOT fit side-by-side (40+40+2=82 > 54),
  // ONLY true-shape 0° + 180° concave-pocket interlocking fits both on ONE sheet (40+10+2=52 <= 54)!
  const report = nestSheetParts(
    [{ id: 'L_bracket', polygon: lBracket, quantity: 2, allowedAnglesDeg: [0, 90, 180, 270] }],
    { widthMM: 60, heightMM: 60, marginMM: 3, kerfMM: 2 },
  );

  assert.equal(report.placedCount, 2, `expected both L-brackets nested, got ${report.placedCount}`);
  assert.equal(report.sheetCount, 1, `true-shape interlocking must fit both on 1 sheet, got ${report.sheetCount}`);
  assert.equal(report.unplaced.length, 0);
  assert.ok(Math.abs(report.totalPartAreaMM2 - 1400) < 1e-6);

  const [p0, p1] = report.sheets[0].placements;
  // Both placed polygons must stay strictly inside sheet margins [3, 57]
  for (const p of [p0, p1]) {
    assert.ok(p.bbox.minX >= 3 - 1e-4 && p.bbox.maxX <= 57 + 1e-4);
    assert.ok(p.bbox.minY >= 3 - 1e-4 && p.bbox.maxY <= 57 + 1e-4);
  }
  // Their bounding boxes actually OVERLAP (proving true-shape concave-pocket interlocking!)
  const bboxOverlapX = Math.min(p0.bbox.maxX, p1.bbox.maxX) - Math.max(p0.bbox.minX, p1.bbox.minX);
  const bboxOverlapY = Math.min(p0.bbox.maxY, p1.bbox.maxY) - Math.max(p0.bbox.minY, p1.bbox.minY);
  assert.ok(bboxOverlapX > 10 && bboxOverlapY > 10, `expected interlocking bbox overlap, got (${bboxOverlapX}, ${bboxOverlapY})`);
});

test('Multi-Sheet Nesting, Oversized Rejection, SVG Export & Live FlatPattern Integration', () => {
  const rect80x50 = [[0, 0], [80, 0], [80, 50], [0, 50]];
  const huge500 = [[0, 0], [500, 0], [500, 500], [0, 500]];

  const multi = nestSheetParts(
    [
      { id: 'plate', polygon: rect80x50, quantity: 6 },
      { id: 'oversized', polygon: huge500, quantity: 1 },
    ],
    { widthMM: 200, heightMM: 120, marginMM: 5, kerfMM: 2 },
  );
  assert.equal(multi.placedCount, 6);
  assert.equal(multi.unplaced.length, 1);
  assert.equal(multi.unplaced[0].partId, 'oversized');
  assert.ok(multi.sheetCount >= 2);
  assert.ok(multi.overallUtilizationPct > 40);

  const svg = exportTrueShapeNestSvg(multi.sheets[0]);
  assert.ok(svg.startsWith('<svg') && svg.includes('data-part="plate"') && svg.endsWith('</svg>'));

  // End-to-end integration with real BaroCSS sheet-metal FlatPattern!
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'base', kind: 'extrude', sketch: 'sk', height: 2 },
    ],
  });
  const flat = flatPattern(outputOf(snap, 'base').brep, { thickness: 2, kFactor: 0.4 });
  const nestPart = nestPartFromFlatPattern(flat, 'sheet_blank', { quantity: 4 });
  const flatNest = nestSheetParts([nestPart], { widthMM: 200, heightMM: 120, marginMM: 5, kerfMM: 3 });
  assert.equal(flatNest.placedCount, 4);
  assert.equal(flatNest.sheetCount, 1);
  assert.ok(flatNest.sheets[0].utilizationPct > 35);
});
