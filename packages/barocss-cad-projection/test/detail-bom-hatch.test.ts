import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  evaluateCadPart,
  outputOf,
  parseDxf,
  transformBrep,
  type Brep,
} from '@barocss/cad';
import {
  ISO_128_HATCH_PRESETS,
  computeSheetLayout,
  exportDrawingDxf,
  formatBomRowCells,
  generateSectionHatchSegments,
  layoutDrawingBalloons,
  parseDrawingScale,
  projectFourViews,
  renderDrawingSheetSvg,
  renderPdf,
  renderSvg,
  type DrawingBalloon,
  type DrawingBomRow,
  type DrawingDetailView,
  type DrawingSectionHatch,
} from '../src/index.js';

function translate(brep: Brep, dx: number, dy: number, dz: number): Brep {
  return transformBrep(brep, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [dx, dy, dz] });
}

function makeBox(minX: number, minY: number, minZ: number, dx: number, dy: number, dz: number): Brep {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [minX, minY], max: [minX + dx, minY + dy] },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: dz },
    ],
  });
  return translate(outputOf(snap, 'ex').brep, 0, 0, minZ);
}

function makeCyl(cx: number, cy: number, z0: number, r: number, h: number): Brep {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'circle', center: [cx, cy], radius: r },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: h },
    ],
  });
  return translate(outputOf(snap, 'ex').brep, 0, 0, z0);
}

function buildAssemblyBreps(): Brep[] {
  let plate = makeBox(0, 0, 0, 140, 80, 12);
  plate = booleanAnalytic(plate, makeCyl(40, 40, -2, 12, 16), 'difference');
  for (const [hx, hy] of [[14, 14], [14, 66], [126, 14], [126, 66]] as const) {
    plate = booleanAnalytic(plate, makeCyl(hx, hy, -2, 4, 16), 'difference');
  }
  const housingRaw = makeBox(18, 18, 12.2, 44, 44, 28);
  const housing = booleanAnalytic(housingRaw, makeCyl(40, 40, 10, 10, 34), 'difference');
  const shaft = makeCyl(40, 40, 12, 9.5, 52);
  const collarRaw = makeCyl(40, 40, 44, 22, 10);
  const collar = booleanAnalytic(collarRaw, makeCyl(40, 40, 42, 9.8, 14), 'difference');
  const block = makeBox(88, 24, 12.2, 30, 32, 20);
  return [plate, housing, shaft, collar, block];
}

test('#29972 parseDrawingScale parses ratios, slashes, decimals, integers, and rejects invalid inputs', () => {
  assert.equal(parseDrawingScale('1:4'), 0.25);
  assert.equal(parseDrawingScale('1/4'), 0.25);
  assert.equal(parseDrawingScale('2:1'), 2);
  assert.equal(parseDrawingScale(' 5 : 2 '), 2.5);
  assert.equal(parseDrawingScale('0.1'), 0.1);
  assert.equal(parseDrawingScale('3'), 3);
  assert.equal(parseDrawingScale('2.5'), 2.5);
  assert.equal(parseDrawingScale(0.5), 0.5);
  assert.equal(parseDrawingScale(4), 4);

  for (const bad of ['', '   ', '0', '-1', '0:1', '1:0', '-1:2', 'abc', '1:2:3', '1/0', NaN, Infinity, -Infinity, 0, -2]) {
    assert.throws(() => parseDrawingScale(bad as string | number), /scale/i, `expected rejection for ${String(bad)}`);
  }

  const doc = projectFourViews([makeBox(0, 0, 0, 60, 40, 20)]);
  const layoutRatio = computeSheetLayout(doc, { sheet: 'A3', scale: '1:2' });
  assert.equal(layoutRatio.scale, 0.5);
  assert.equal(layoutRatio.scaleLabel, '1:2');

  const layoutSlash = computeSheetLayout(doc, { sheet: 'A3', scale: '1/4' });
  assert.equal(layoutSlash.scale, 0.25);
  assert.equal(layoutSlash.scaleLabel, '1:4');
});

test('ISO 128 section hatching presets (steel, aluminum, plastic, brass, generic) clip cleanly around inner holes', () => {
  const outer: readonly (readonly [number, number])[] = [
    [0, 0],
    [60, 0],
    [60, 40],
    [0, 40],
  ];
  const hole: readonly (readonly [number, number])[] = [
    [20, 12],
    [40, 12],
    [40, 28],
    [20, 28],
  ];

  // Verify every ISO 128 material preset produces valid clipped segments with ZERO midpoints inside the hole
  const steelSegs = generateSectionHatchSegments([outer, hole], { material: 'steel', spacingMm: 3 });
  const alumSegs = generateSectionHatchSegments([outer, hole], { material: 'aluminum', spacingMm: 3 });
  const plasticSegs = generateSectionHatchSegments([outer, hole], { material: 'plastic', spacingMm: 3 });
  const brassSegs = generateSectionHatchSegments([outer, hole], { material: 'brass', spacingMm: 3 });
  const genericSegs = generateSectionHatchSegments([outer, hole], { material: 'generic', spacingMm: 3 });

  assert.ok(steelSegs.length > 15, `steel should produce >15 segments, got ${steelSegs.length}`);
  assert.ok(alumSegs.length > steelSegs.length * 1.5, 'aluminum paired lines should emit ~2x segments');
  assert.ok(plasticSegs.length > steelSegs.length * 1.5, 'plastic ±45° cross-hatch should emit ~2x segments');
  assert.ok(brassSegs.some(s => s.dashed === true) && brassSegs.some(s => !s.dashed), 'brass must alternate solid & dashed lines');
  assert.ok(genericSegs.length > 15);
  assert.equal(ISO_128_HATCH_PRESETS.plastic.crossAngleDeg, 135);

  // Verify plastic has both +45° and -45° slopes
  const hasPosSlope = plasticSegs.some(s => (s.b[0] - s.a[0]) * (s.b[1] - s.a[1]) > 1e-4);
  const hasNegSlope = plasticSegs.some(s => (s.b[0] - s.a[0]) * (s.b[1] - s.a[1]) < -1e-4);
  assert.ok(hasPosSlope && hasNegSlope, 'plastic cross-hatch must contain both +45° and -45° strokes');

  // Verify ZERO hatch segment midpoints fall inside the rectangular hole [20..40] x [12..28]
  for (const [label, segs] of [
    ['steel', steelSegs],
    ['aluminum', alumSegs],
    ['plastic', plasticSegs],
    ['brass', brassSegs],
  ] as const) {
    for (const s of segs) {
      const mx = 0.5 * (s.a[0] + s.b[0]);
      const my = 0.5 * (s.a[1] + s.b[1]);
      const insideHole = mx > 20.1 && mx < 39.9 && my > 12.1 && my < 27.9;
      assert.equal(insideHole, false, `${label} hatch midpoint (${mx.toFixed(2)}, ${my.toFixed(2)}) leaked inside inner hole`);
    }
  }
});

test('Full production sheet: Detail View A (2:1) + BOM Table (#30863) + non-overlapping Balloons + ISO 128 Section Hatch across SVG, PDF 1.4, and DXF', () => {
  const breps = buildAssemblyBreps();
  const doc = projectFourViews(breps);

  const bom: readonly DrawingBomRow[] = [
    { itemNumber: '1', partNumber: 'GA-100', name: 'Base Plate', material: 'Al 6061', quantity: 1, massGrams: 342.4 },
    { item: 2, partNumber: 'GA-200', description: 'Bearing Housing', material: 'Steel 1045', quantity: 1, massGrams: 356.8 },
    { item: 3, partNumber: 'GA-300', description: 'Driven Shaft', material: 'SS 304', quantity: 1, massGrams: 118.2 },
    { item: 4, partNumber: 'GA-400', description: 'Drive Collar', material: 'Brass C360', quantity: 1, massGrams: 102.6 },
    { itemNumber: '5', partNumber: 'ISO4762-M6', name: 'M6 Cap Screw', material: 'SS 304', quantity: 4, perParentQuantity: 2, massGrams: 28.0 },
  ];

  // Verify #30863 per-parent formatting
  const screwCells = formatBomRowCells(bom[4], 4, 'mm');
  assert.equal(screwCells[0], '5');
  assert.equal(screwCells[2], 'M6 Cap Screw');
  assert.equal(screwCells[4], '4 (2/sub)');

  const details: readonly DrawingDetailView[] = [
    {
      id: 'A',
      parentId: 'top',
      region: { shape: 'circle', center: [40, 40], radius: 24 },
      scale: '2:1',
    },
  ];

  const sectionHatches: readonly DrawingSectionHatch[] = [
    {
      viewId: 'front',
      material: 'steel',
      spacingMm: 2.2,
      loops: [[
        [18, 12.2],
        [62, 12.2],
        [62, 40.2],
        [18, 40.2],
      ]],
      holes: [[
        [30, 12.2],
        [50, 12.2],
        [50, 40.2],
        [30, 40.2],
      ]],
    },
    {
      viewId: 'front',
      material: 'brass',
      spacingMm: 2.0,
      loops: [[
        [18, 44],
        [62, 44],
        [62, 54],
        [18, 54],
      ]],
      holes: [[
        [30.2, 44],
        [49.8, 44],
        [49.8, 54],
        [30.2, 54],
      ]],
    },
  ];

  // Include 2 intentionally close anchor points (items 2 & 3) to verify collision-free balloon separation
  const balloons: readonly DrawingBalloon[] = [
    { item: 1, viewId: 'front', anchor: [12, 6], terminator: 'dot' },
    { item: 2, viewId: 'front', anchor: [24, 28], terminator: 'dot' },
    { item: 3, viewId: 'front', anchor: [40, 58], terminator: 'arrow' },
    { item: 4, viewId: 'front', anchor: [56, 49], terminator: 'dot' },
    { item: 5, viewId: 'front', anchor: [104, 24], terminator: 'dot' },
  ];

  const sheetInput = {
    projection: doc,
    titleBlock: {
      title: 'GEARBOX ACTUATOR ASSEMBLY',
      partNumber: 'GA-ASM-001',
      revision: 'B',
      material: 'MULTI-MATERIAL',
      author: 'BaroCSS CAD',
      organization: 'BaroCSS Engineering',
      date: '2026-12-12',
      massGrams: 948.0,
    },
    bom,
    details,
    sectionHatches,
    balloons,
  };

  // 1. Layout invariants: Detail A placed cleanly + non-overlapping balloons strictly inside borderRect
  const layout = computeSheetLayout(doc, {
    sheet: 'A3',
    orientation: 'landscape',
    scale: '1:1',
    titleBlock: sheetInput.titleBlock,
    bom,
    details,
    balloons,
  });
  assert.equal(layout.scale, 1);
  assert.equal(layout.details.length, 1);
  assert.equal(layout.details[0].id, 'A');
  assert.ok(layout.details[0].label.includes('DETAIL A'));
  assert.ok(layout.details[0].calloutRadiusMm && layout.details[0].calloutRadiusMm > 0);
  assert.ok(layout.details[0].borderRadiusMm && layout.details[0].borderRadiusMm > layout.details[0].calloutRadiusMm!);
  assert.equal(layout.balloons.length, 5);

  for (let i = 0; i < layout.balloons.length; i++) {
    const bi = layout.balloons[i];
    // Strictly inside borderRect
    assert.ok(bi.centerMm[0] - bi.radiusMm >= layout.borderRect.x);
    assert.ok(bi.centerMm[0] + bi.radiusMm <= layout.borderRect.x + layout.borderRect.width);
    assert.ok(bi.centerMm[1] - bi.radiusMm >= layout.borderRect.y);
    assert.ok(bi.centerMm[1] + bi.radiusMm <= layout.borderRect.y + layout.borderRect.height);
    // Leader terminates cleanly on balloon rim
    const rimDist = Math.hypot(bi.leaderEndMm[0] - bi.centerMm[0], bi.leaderEndMm[1] - bi.centerMm[1]);
    assert.ok(Math.abs(rimDist - bi.radiusMm) < 1e-4, `leader must terminate on rim: ${rimDist} vs ${bi.radiusMm}`);
    for (let j = i + 1; j < layout.balloons.length; j++) {
      const bj = layout.balloons[j];
      const dist = Math.hypot(bi.centerMm[0] - bj.centerMm[0], bi.centerMm[1] - bj.centerMm[1]);
      assert.ok(dist >= bi.radiusMm + bj.radiusMm + 2.0, `balloons ${bi.item} and ${bj.item} overlapped (dist=${dist})`);
    }
  }

  // Standalone layoutDrawingBalloons check with identical anchors (worst-case overlap stress test)
  const stacked = layoutDrawingBalloons(
    layout.views,
    [
      { item: 1, viewId: 'front', anchor: [40, 30] },
      { item: 2, viewId: 'front', anchor: [40, 30] },
      { item: 3, viewId: 'front', anchor: [40, 30] },
    ],
    layout.borderRect,
  );
  assert.equal(stacked.length, 3);
  for (let i = 0; i < stacked.length; i++) {
    for (let j = i + 1; j < stacked.length; j++) {
      const d = Math.hypot(stacked[i].centerMm[0] - stacked[j].centerMm[0], stacked[i].centerMm[1] - stacked[j].centerMm[1]);
      assert.ok(d >= stacked[i].radiusMm + stacked[j].radiusMm + 1.5, 'coincident-anchor balloons must separate cleanly');
    }
  }

  // 2. Vector PDF 1.4 parity
  const pdf = renderPdf(sheetInput, { sheet: 'A3', scale: '1:1' });
  assert.ok(pdf.text.startsWith('%PDF-1.4'));
  assert.equal(/\b(?:NaN|Infinity|-Infinity)\b/.test(pdf.text), false);
  assert.equal(pdf.stats.detailViews, 1);
  assert.equal(pdf.stats.balloons, 5);
  assert.equal(pdf.stats.bomRows, 5);
  assert.ok(pdf.stats.hatchLines > 10, `expected >10 PDF hatch strokes, got ${pdf.stats.hatchLines}`);
  assert.ok(pdf.text.includes('DETAIL A'), 'PDF must contain DETAIL A caption');
  assert.ok(pdf.text.includes('4 \\(2/sub\\)'), 'PDF BOM must include #30863 per-parent quantity');
  assert.ok(pdf.text.includes('W n'), 'PDF detail view must apply circular clipping path');

  // 3. Layered AC1015 DXF parity + strict parseDxf roundtrip
  const dxf = exportDrawingDxf(sheetInput, { sheet: 'A3', scale: '1:1' });
  assert.ok(dxf.layerCounts.VISIBLE > 0);
  assert.ok(dxf.layerCounts.SECTION_HATCH > 0, 'DXF must emit SECTION_HATCH entities');
  assert.ok(dxf.layerCounts.CENTER > 0, 'DXF must emit detail callout & centerlines on CENTER layer');
  assert.ok(dxf.layerCounts.DIM >= 15, 'DXF must emit balloon leaders, circles, and numbers on DIM layer');
  assert.ok(dxf.text.includes('DETAIL A'));
  assert.ok(dxf.text.includes('4 (2/sub)'));

  const parsed = parseDxf(dxf.text, { strict: true });
  assert.equal(parsed.warnings.length, 0, `unexpected parseDxf warnings: ${JSON.stringify(parsed.warnings)}`);
  assert.ok(parsed.document.entities.length > 50, `parseDxf roundtrip should recover >50 entities, got ${parsed.document.entities.length}`);
  const parsedCircles = parsed.document.entities.filter(e => e.type === 'circle');
  assert.ok(parsedCircles.length >= 7, 'DXF roundtrip must preserve detail callout + detail border + 5 balloon circles');

  // 4. SVG parity (`renderDrawingSheetSvg` + `renderSvg`)
  const sheetSvg = renderDrawingSheetSvg(sheetInput, { sheet: 'A3', scale: '1:1' });
  assert.ok(sheetSvg.includes('data-detail-callout="A"'));
  assert.ok(sheetSvg.includes('data-detail="A"'));
  assert.ok(sheetSvg.includes('DETAIL A'));
  assert.ok(sheetSvg.includes('data-role="bom"'));
  assert.ok(sheetSvg.includes('4 (2/sub)'));
  assert.ok(sheetSvg.includes('data-balloon="1"'));
  assert.ok(sheetSvg.includes('data-balloon="5"'));
  assert.ok(sheetSvg.includes('data-hatch-material="steel"'));
  assert.ok(sheetSvg.includes('data-hatch-material="brass"'));
  assert.ok(sheetSvg.includes('stroke-dasharray="5 3"'), 'brass section hatch in SVG must include dashed lines');

  const quickSvg = renderSvg(doc, {
    details: [{ id: 'A', parentId: 'top', region: { shape: 'circle', center: [40, 40], radius: 24 }, scale: 2 }],
    sectionHatches,
    bom,
    balloons,
  });
  assert.ok(quickSvg.includes('data-detail="A"'));
  assert.ok(quickSvg.includes('data-role="bom"'));
  assert.ok(quickSvg.includes('data-role="balloons"'));
  assert.ok(quickSvg.includes('data-section-hatch="front"'));
});
