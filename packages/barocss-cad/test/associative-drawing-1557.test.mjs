// #1557: Associative 2D Engineering Drawings, Multi-View HLR Layout, GD&T FCF, Section Hatching & DXF/SVG Export tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCadPart,
  booleanAnalytic,
  buildDrawingSheet,
  exportDrawingSheetDxf,
  exportDrawingSheetSvg,
  DRAWING_SHEET_SIZES,
} from '../dist/index.js';

function makeBlockWithBore(width, depth, height, holeRadius) {
  const block = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk_b', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [width, depth] },
      { id: 'block', kind: 'extrude', sketch: 'sk_b', height, from: 0 },
    ],
  }).outputs[0].brep;

  const cyl = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk_h', kind: 'sketch', profile: 'circle', center: [width * 0.5, depth * 0.5], radius: holeRadius },
      { id: 'hole', kind: 'extrude', sketch: 'sk_h', height: height + 4, from: -2 },
    ],
  }).outputs[0].brep;

  return booleanAnalytic(block, cyl, 'difference', { id: 'plate' });
}

test('#1557 multi-view orthographic third-angle & first-angle HLR layout and auto-scaling', () => {
  const part = makeBlockWithBore(80, 50, 20, 10);

  const third = buildDrawingSheet({
    breps: [part],
    sheetSize: 'A3',
    projectionStandard: 'third-angle',
    views: ['front', 'top', 'right', 'iso'],
    titleBlock: { title: 'MOUNTING PLATE', partNumber: 'MP-100', revision: 'A', material: 'AL 6061-T6' },
  });

  assert.equal(third.sheet.id, 'A3');
  assert.equal(third.sheet.widthMM, DRAWING_SHEET_SIZES.A3.widthMM);
  assert.equal(third.views.length, 4);
  assert.ok(third.scale > 0);
  const front3 = third.views.find(v => v.kind === 'front');
  const top3 = third.views.find(v => v.kind === 'top');
  const right3 = third.views.find(v => v.kind === 'right');
  assert.ok(front3 && top3 && right3);
  // Third-angle: Top view sits above Front view, Right view sits to the right of Front view
  assert.ok(top3.boundsSheetMM[1] > front3.boundsSheetMM[3], 'third-angle: TOP above FRONT');
  assert.ok(right3.boundsSheetMM[0] > front3.boundsSheetMM[2], 'third-angle: RIGHT to right of FRONT');
  assert.ok(front3.projection.edges.length > 0);

  // First-angle flips Top below Front and Right to left of Front
  const first = buildDrawingSheet({
    breps: [part],
    sheetSize: 'A3',
    projectionStandard: 'first-angle',
    views: ['front', 'top', 'right'],
    titleBlock: { title: 'MOUNTING PLATE ISO' },
  });
  const front1 = first.views.find(v => v.kind === 'front');
  const top1 = first.views.find(v => v.kind === 'top');
  const right1 = first.views.find(v => v.kind === 'right');
  assert.ok(top1.boundsSheetMM[3] < front1.boundsSheetMM[1], 'first-angle: TOP below FRONT');
  assert.ok(right1.boundsSheetMM[2] < front1.boundsSheetMM[0], 'first-angle: RIGHT to left of FRONT');
});

test('#1557 associative dimensions auto-update when 3D model resizes and detect dangling refs', () => {
  const partV1 = makeBlockWithBore(80, 50, 20, 10);
  const partV2 = makeBlockWithBore(120, 50, 30, 15);

  const dims = [
    { id: 'd_w', view: 'front', kind: 'overall-width', tolerancePlusMM: 0.1, toleranceMinusMM: 0.1 },
    { id: 'd_h', view: 'front', kind: 'overall-height' },
    { id: 'd_bore', view: 'top', kind: 'diameter', edge: 'hole' },
    { id: 'd_bad', view: 'top', kind: 'diameter', edge: 'nonexistent_edge_xyz' },
  ];

  const sheet1 = buildDrawingSheet({
    breps: [partV1],
    views: ['front', 'top'],
    titleBlock: { title: 'REV A' },
    dimensions: dims,
  });
  const sheet2 = buildDrawingSheet({
    breps: [partV2],
    views: ['front', 'top'],
    titleBlock: { title: 'REV B' },
    dimensions: dims,
  });

  assert.equal(sheet1.danglingDimensionCount, 1);
  assert.equal(sheet2.danglingDimensionCount, 1);

  const w1 = sheet1.dimensions.find(d => d.id === 'd_w');
  const h1 = sheet1.dimensions.find(d => d.id === 'd_h');
  const b1 = sheet1.dimensions.find(d => d.id === 'd_bore');
  const bad1 = sheet1.dimensions.find(d => d.id === 'd_bad');
  assert.equal(w1.status, 'resolved');
  assert.ok(Math.abs(w1.valueMM - 80) < 1e-3);
  assert.ok(w1.formattedText.includes('80.00') && w1.formattedText.includes('±0.10'));
  assert.ok(Math.abs(h1.valueMM - 20) < 1e-3);
  assert.equal(b1.status, 'resolved');
  assert.ok(Math.abs(b1.valueMM - 20) < 1e-3, `bore dia=${b1.valueMM} vs 20`);
  assert.ok(b1.formattedText.startsWith('Ø20.00'));
  assert.equal(bad1.status, 'dangling');

  // After resizing 3D model to 120x50x30 with Ø30 bore, dimensions regenerate automatically
  const w2 = sheet2.dimensions.find(d => d.id === 'd_w');
  const h2 = sheet2.dimensions.find(d => d.id === 'd_h');
  const b2 = sheet2.dimensions.find(d => d.id === 'd_bore');
  assert.ok(Math.abs(w2.valueMM - 120) < 1e-3);
  assert.ok(Math.abs(h2.valueMM - 30) < 1e-3);
  assert.ok(Math.abs(b2.valueMM - 30) < 1e-3);
});

test('#1557 cross-section plane slicing generates closed loops, ANSI31 hatch lines, GD&T FCF, BOM, DXF and SVG', () => {
  const part = makeBlockWithBore(60, 40, 20, 8);

  const drawing = buildDrawingSheet({
    breps: [part],
    sheetSize: 'A3',
    views: ['front', 'top', 'right'],
    titleBlock: { title: 'HOUSING BLOCK', partNumber: 'HB-01', revision: 'B', material: 'Steel 1018' },
    dimensions: [
      { id: 'w', view: 'front', kind: 'overall-width' },
      { id: 'bore', view: 'top', kind: 'diameter', edge: 'hole' },
    ],
    gdtFrames: [
      {
        id: 'fcf_pos',
        view: 'top',
        characteristic: 'position',
        toleranceMM: 0.05,
        diameterZone: true,
        materialCondition: 'MMC',
        datums: [{ datum: 'A' }, { datum: 'B', modifier: 'MMC' }, { datum: 'C' }],
        targetEdge: 'hole',
      },
      {
        id: 'fcf_flat',
        view: 'front',
        characteristic: 'flatness',
        toleranceMM: 0.02,
      },
    ],
    datums: [
      { datum: 'A', view: 'front' },
    ],
    sections: [
      {
        id: 'sec_a',
        label: 'A',
        planeOrigin: [30, 20, 10],
        planeNormal: [0, 0, 1],
        hatchAngleDeg: 45,
        hatchSpacingMM: 3,
      },
    ],
    bom: [
      { itemNumber: 1, partNumber: 'HB-01', description: 'Housing Block', material: 'Steel 1018', quantity: 1 },
      { itemNumber: 2, partNumber: 'M6-20', description: 'SHCS M6x20', material: 'SS 304', quantity: 4 },
    ],
  });

  // Verify section view loops & hatch lines
  assert.equal(drawing.sections.length, 1);
  const sec = drawing.sections[0];
  assert.equal(sec.label, 'SECTION A-A');
  assert.ok(sec.loopsSheetMM.length >= 2, `expected outer + inner hole loops, got ${sec.loopsSheetMM.length}`);
  assert.ok(sec.hatchLinesSheetMM.length > 5, `expected ANSI31 hatch lines, got ${sec.hatchLinesSheetMM.length}`);
  // Expected cross-section area = 60*40 - pi*8^2 ≈ 2400 - 201.06 = 2198.9 mm^2
  assert.ok(Math.abs(sec.sectionAreaMM2 - (2400 - Math.PI * 64)) < 25, `section area=${sec.sectionAreaMM2}`);

  // Verify GD&T FCF formatting
  assert.equal(drawing.gdtFrames.length, 2);
  assert.equal(drawing.gdtFrames[0].symbolUnicode, '⌖');
  assert.deepEqual(drawing.gdtFrames[0].cells, ['⌖', 'Ø0.050Ⓜ', 'A', 'BⓂ', 'C']);
  assert.equal(drawing.datums.length, 1);

  // Verify native AC1015 DXF export
  const dxf = exportDrawingSheetDxf(drawing);
  assert.equal(dxf.report.version, 'AC1015');
  assert.ok(dxf.text.includes('AC1015') && dxf.text.includes('VISIBLE') && dxf.text.includes('HATCH') && dxf.text.includes('GDT'));
  assert.ok(dxf.bytes.length > 2000);

  // Verify SVG export
  const svg = exportDrawingSheetSvg(drawing);
  assert.ok(svg.startsWith('<svg ') && svg.endsWith('</svg>'));
  assert.ok(svg.includes('data-view="front"') && svg.includes('data-section="sec_a"') && svg.includes('data-gdt="fcf_pos"'));
  assert.ok(svg.includes('HOUSING BLOCK'));
});
