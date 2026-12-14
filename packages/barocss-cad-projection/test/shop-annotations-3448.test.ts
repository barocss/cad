import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { evaluateCadPart, parseDxf } from '@barocss/cad';
import {
  buildBendTable,
  buildHoleTable,
  compileShopAnnotations,
  computeSheetLayout,
  exportDrawingDxf,
  formatBendNote,
  projectFourViews,
  renderDrawingSheetSvg,
  renderPdf,
  type DrawingSheetInput,
} from '../src/index.js';

function makePlateBreps() {
  const part = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'outline', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [120, 80] },
      { id: 'plate', kind: 'extrude', sketch: 'outline', height: 6 },
      { id: 'h1', kind: 'hole', target: 'plate', center: [20, 20], radius: 3.25 },
      { id: 'h2', kind: 'hole', target: 'h1', center: [100, 20], radius: 3.25 },
      { id: 'h3', kind: 'hole', target: 'h2', center: [60, 60], radius: 4.0 },
    ],
  });
  return part.outputs.map(o => o.brep);
}

test('Issue #3448: buildHoleTable auto-labels A1/A2/B1 with datum-relative X/Y and size callouts', () => {
  const table = buildHoleTable({
    datumOrigin: [10, 10],
    holes: [
      { x: 20, y: 20, diameterMm: 6.5 },
      { x: 100, y: 20, diameterMm: 6.5, through: true },
      { x: 60, y: 60, diameterMm: 8, depthMm: 12 },
      { x: 60, y: 30, diameterMm: 5, depthMm: 10, note: 'M6x1.0 TAP' },
    ],
  });

  assert.equal(table.title, 'HOLE TABLE');
  assert.equal(table.rows.length, 4);
  assert.deepEqual(table.rows.map(r => r.tag), ['A1', 'A2', 'B1', 'C1']);
  assert.equal(table.rows[0].datumXMm, 10);
  assert.equal(table.rows[0].datumYMm, 10);
  assert.equal(table.rows[0].sizeLabel, 'Ø6.5 THRU');
  assert.equal(table.rows[1].datumXMm, 90);
  assert.equal(table.rows[1].sizeLabel, 'Ø6.5 THRU');
  assert.equal(table.rows[2].sizeLabel, 'Ø8 DP 12');
  assert.equal(table.rows[2].through, false);
  assert.equal(table.rows[3].sizeLabel, 'Ø5 DP 10 M6x1.0 TAP');
});

test('Issue #3448: buildBendTable & formatBendNote produce deterministic shop-floor bend notes', () => {
  const table = buildBendTable({
    bends: [
      {
        direction: 'UP',
        angleDeg: 90,
        innerRadiusMm: 1.5,
        bendDeductionMm: 2.42,
        kFactor: 0.42,
        lineStart: [30, 0],
        lineEnd: [30, 80],
      },
      {
        direction: 'DOWN',
        angleDeg: 45,
        innerRadiusMm: 2.0,
        bendAllowanceMm: 3.15,
        lineStart: [90, 0],
        lineEnd: [90, 80],
      },
    ],
  });

  assert.equal(table.title, 'BEND TABLE');
  assert.equal(table.rows.length, 2);
  assert.equal(table.rows[0].tag, 'B1');
  assert.equal(table.rows[0].note, 'B1: UP 90° R1.5 · Ded 2.42 mm');
  assert.equal(table.rows[1].tag, 'B2');
  assert.equal(table.rows[1].note, 'B2: DOWN 45° R2 · BA 3.15 mm');
  assert.equal(
    formatBendNote({
      tag: 'B3',
      direction: 'UP',
      angleDeg: 90,
      innerRadiusMm: 1.5,
      bendDeductionMm: 2.42,
      bendAllowanceMm: null,
    }),
    'B3: UP 90° R1.5 · Ded 2.42 mm',
  );
});

test('Issue #3448: 1:1 parity across SVG, Vector PDF 1.4, and layered AC1015 DXF for all shop annotations', () => {
  const breps = makePlateBreps();
  const four = projectFourViews(breps);

  const sheetInput: DrawingSheetInput = {
    projection: four,
    titleBlock: {
      title: 'CNC & Sheet-Metal Shop Drawing',
      partNumber: 'SHOP-3448',
      revision: 'B',
      material: 'AL 5052-H32',
    },
    holeTable: {
      view: 'top',
      datumOrigin: [0, 0],
      holes: [
        { x: 20, y: 20, diameterMm: 6.5 },
        { x: 100, y: 20, diameterMm: 6.5 },
        { x: 60, y: 60, diameterMm: 8, depthMm: 12 },
      ],
    },
    bendTable: {
      view: 'top',
      bends: [
        {
          direction: 'UP',
          angleDeg: 90,
          innerRadiusMm: 1.5,
          bendDeductionMm: 2.42,
          lineStart: [35, 0],
          lineEnd: [35, 80],
        },
        {
          direction: 'DOWN',
          angleDeg: 90,
          innerRadiusMm: 1.5,
          bendDeductionMm: 2.42,
          lineStart: [85, 0],
          lineEnd: [85, 80],
        },
      ],
    },
    boltCircles: [
      {
        view: 'top',
        centerX: 60,
        centerY: 40,
        pcdDiameterMm: 40,
        holeCount: 6,
        holeDiameterMm: 6.5,
      },
    ],
    centermarks: [
      { view: 'top', x: 60, y: 60, radiusMm: 4, extensionMm: 2.5 },
    ],
    ordinateDimensions: [
      {
        view: 'top',
        axis: 'x',
        datumCoord: 0,
        baselineCoord: 0,
        entries: [
          { coord: 0, featureCoord: 0 },
          { coord: 20, featureCoord: 20 },
          { coord: 100, featureCoord: 20 },
        ],
      },
      {
        view: 'top',
        axis: 'y',
        datumCoord: 0,
        baselineCoord: 0,
        entries: [
          { coord: 0, featureCoord: 0 },
          { coord: 20, featureCoord: 20 },
          { coord: 60, featureCoord: 60 },
        ],
      },
    ],
    revisionClouds: [
      {
        view: 'top',
        rect: { x: 45, y: 48, width: 30, height: 24 },
        arcChordMm: 5,
        revisionTag: 'B',
      },
    ],
  };

  // Direct compiler check
  const layout = computeSheetLayout(four, { sheet: 'A3', orientation: 'landscape', titleBlock: sheetInput.titleBlock });
  const compiled = compileShopAnnotations(sheetInput, layout);
  assert.ok(compiled.resolvedHoleTable && compiled.resolvedHoleTable.rows.length === 3);
  assert.ok(compiled.resolvedBendTable && compiled.resolvedBendTable.rows.length === 2);
  assert.ok(compiled.lines.length > 25);
  assert.ok(compiled.circles.length >= 2, 'datum origin circle + PCD circle');
  assert.ok(compiled.arcs.length >= 8, 'revision cloud scallop arcs');
  assert.ok(compiled.rects.length >= 6, 'hole table + bend table frames/headers');
  assert.ok(compiled.texts.some(t => t.text === 'B1: UP 90° R1.5 · Ded 2.42 mm'));
  assert.ok(compiled.texts.some(t => t.text === 'PCD Ø40 (6x Ø6.5)'));

  // 1. SVG parity
  const svg = renderDrawingSheetSvg(sheetInput, { sheet: 'A3', orientation: 'landscape' });
  assert.match(svg, /data-role="shop-annotations"/);
  assert.ok(svg.includes('HOLE TABLE'));
  assert.ok(svg.includes('BEND TABLE'));
  assert.ok(svg.includes('Ø6.5 THRU'));
  assert.ok(svg.includes('Ø8 DP 12'));
  assert.ok(svg.includes('B1: UP 90° R1.5 · Ded 2.42 mm'));
  assert.ok(svg.includes('PCD Ø40 (6x Ø6.5)'));
  assert.ok(svg.includes('data-layer="CENTER"'));
  assert.ok(svg.includes('data-layer="DIM"'));
  assert.ok(svg.includes('data-layer="BORDER"'));

  // 2. Vector PDF 1.4 parity & determinism
  const pdfA = renderPdf(sheetInput, { sheet: 'A3', orientation: 'landscape' });
  const pdfB = renderPdf(sheetInput, { sheet: 'A3', orientation: 'landscape' });
  assert.deepEqual(pdfA.bytes, pdfB.bytes, 'PDF output must be byte-deterministic');
  assert.ok(pdfA.text.startsWith('%PDF-1.4\n'));
  assert.ok(pdfA.text.endsWith('%%EOF\n'));
  assert.equal(/\b(?:NaN|Infinity|-Infinity)\b/.test(pdfA.text), false);
  assert.ok(pdfA.text.includes('(HOLE TABLE)'));
  assert.ok(pdfA.text.includes('(BEND TABLE)'));
  assert.ok(pdfA.text.includes('(\\3306.5 THRU)'));
  assert.ok(pdfA.text.includes('(\\3308 DP 12)'));
  assert.ok(pdfA.text.includes('(B1: UP 90\\260 R1.5 \\267 Ded 2.42 mm)'));
  assert.ok(pdfA.text.includes('(PCD \\33040 \\(6x \\3306.5\\))'));

  // 3. Layered AC1015 DXF parity & strict parseDxf roundtrip
  const dxf = exportDrawingDxf(sheetInput, { sheet: 'A3', orientation: 'landscape', version: 'AC1015' });
  assert.ok(dxf.layerCounts.CENTER > 0);
  assert.ok(dxf.layerCounts.DIM > 0);
  assert.ok(dxf.layerCounts.BORDER > 0);
  const parsed = parseDxf(dxf.text, { strict: true });
  assert.equal(parsed.warnings.length, 0, `unexpected parseDxf warnings: ${JSON.stringify(parsed.warnings)}`);
  const dxfTexts = dxf.dxfDocument.entities
    .filter((e): e is Extract<typeof e, { type: 'text' }> => e.type === 'text')
    .map(e => e.text);
  assert.ok(dxfTexts.includes('HOLE TABLE'));
  assert.ok(dxfTexts.includes('BEND TABLE'));
  assert.ok(dxfTexts.includes('Ø6.5 THRU'));
  assert.ok(dxfTexts.includes('Ø8 DP 12'));
  assert.ok(dxfTexts.includes('B1: UP 90° R1.5 · Ded 2.42 mm'));
  assert.ok(dxfTexts.includes('PCD Ø40 (6x Ø6.5)'));
  const dxfArcsOnDim = dxf.dxfDocument.entities.filter(e => e.type === 'arc' && e.layer === 'DIM');
  assert.ok(dxfArcsOnDim.length >= 8, 'revision cloud scallop arcs must be emitted on DIM layer in DXF');
});

test('Issue #3448: shop-annotations.ts contains zero node:* imports (browser/Worker safe)', () => {
  const content = readFileSync(resolve(process.cwd(), 'src', 'shop-annotations.ts'), 'utf8');
  assert.equal(/(?:from\s+['"]node:|import\s*\(\s*['"]node:|require\s*\(\s*['"]node:)/.test(content), false);
});

test('Issue #3945: boltCircles guards OOM/non-integer holeCount and non-finite/non-positive dimensions', () => {
  const breps = makePlateBreps();
  const four = projectFourViews(breps);
  const layout = computeSheetLayout(four, { sheet: 'A3', orientation: 'landscape' });

  for (const badCount of [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN, 1e7, 1025, 2.5, 0, -1]) {
    assert.throws(
      () =>
        compileShopAnnotations(
          {
            boltCircles: [{ view: 'top', centerX: 60, centerY: 40, pcdDiameterMm: 40, holeCount: badCount }],
          },
          layout,
        ),
      /PROJECTION_INVALID_SHOP_ANNOTATION|holeCount/,
      `holeCount=${badCount} must throw`,
    );
  }

  for (const badPcd of [Number.POSITIVE_INFINITY, Number.NaN, 0, -20]) {
    assert.throws(
      () =>
        compileShopAnnotations(
          { boltCircles: [{ view: 'top', centerX: 60, centerY: 40, pcdDiameterMm: badPcd, holeCount: 4 }] },
          layout,
        ),
      /pcdDiameterMm/,
    );
  }
  assert.throws(
    () =>
      compileShopAnnotations(
        { boltCircles: [{ view: 'top', centerX: Number.NaN, centerY: 40, pcdDiameterMm: 40, holeCount: 4 }] },
        layout,
      ),
    /centerX/,
  );
  assert.throws(
    () =>
      compileShopAnnotations(
        { boltCircles: [{ view: 'top', centerX: 60, centerY: 40, pcdDiameterMm: 40, holeCount: 4, startAngleDeg: Number.POSITIVE_INFINITY }] },
        layout,
      ),
    /startAngleDeg/,
  );
  assert.throws(
    () =>
      compileShopAnnotations(
        { boltCircles: [{ view: 'top', centerX: 60, centerY: 40, pcdDiameterMm: 40, holeCount: 4, holeDiameterMm: -2 }] },
        layout,
      ),
    /holeDiameterMm/,
  );
  assert.throws(
    () =>
      compileShopAnnotations(
        { boltCircles: [{ view: 'top', centerX: 60, centerY: 40, pcdDiameterMm: 40, holes: [[10, Number.NaN]] }] },
        layout,
      ),
    /holes\[0\]/,
  );

  // Boundary valid holeCount = 1024 compiles cleanly with finite primitives
  const maxBc = compileShopAnnotations(
    { boltCircles: [{ view: 'top', centerX: 60, centerY: 40, pcdDiameterMm: 40, holeCount: 1024 }] },
    layout,
  );
  assert.ok(maxBc.lines.length > 6000);
  assert.ok(maxBc.lines.every(l => Number.isFinite(l.x1) && Number.isFinite(l.y1) && Number.isFinite(l.x2) && Number.isFinite(l.y2)));
});

test('Issue #3945: revisionClouds rejects Infinity/invalid rects and NaN arcChordMm, and caps scallops on 1e9 coords without OOM', () => {
  const breps = makePlateBreps();
  const four = projectFourViews(breps);
  const layout = computeSheetLayout(four, { sheet: 'A3', orientation: 'landscape' });

  for (const badRect of [
    { x: 0, y: 0, width: Number.POSITIVE_INFINITY, height: 20 },
    { x: 0, y: 0, width: 20, height: Number.NaN },
    { x: 0, y: 0, width: 0, height: 20 },
    { x: 0, y: 0, width: 20, height: -5 },
    { x: Number.NaN, y: 0, width: 20, height: 20 },
  ]) {
    assert.throws(
      () => compileShopAnnotations({ revisionClouds: [{ view: 'top', rect: badRect }] }, layout),
      /rect/,
    );
  }
  for (const badChord of [Number.NaN, Number.POSITIVE_INFINITY, 0, -4]) {
    assert.throws(
      () =>
        compileShopAnnotations(
          { revisionClouds: [{ view: 'top', rect: { x: 10, y: 10, width: 30, height: 20 }, arcChordMm: badChord }] },
          layout,
        ),
      /arcChordMm/,
    );
  }
  assert.throws(
    () =>
      compileShopAnnotations(
        { revisionClouds: [{ view: 'top', points: [[0, 0], [Number.POSITIVE_INFINITY, 0], [10, 10]] }] },
        layout,
      ),
    /points\[1\]/,
  );

  // Huge 1e9 mm finite cloud MUST finish rapidly with capped scallops <= 4096 and strictly finite arcs
  const huge = compileShopAnnotations(
    { revisionClouds: [{ view: 'top', rect: { x: 0, y: 0, width: 1e9, height: 1e9 }, arcChordMm: 5 }] },
    layout,
  );
  assert.ok(huge.arcs.length >= 4 && huge.arcs.length <= 4096, `expected capped arcs in [4, 4096], got ${huge.arcs.length}`);
  assert.ok(huge.arcs.every(a => Number.isFinite(a.cx) && Number.isFinite(a.cy) && Number.isFinite(a.r) && a.r > 0));
});

test('Issue #3945: buildHoleTable, buildBendTable, centermarks, ordinateDimensions, and table rects reject non-finite and out-of-domain inputs', () => {
  const breps = makePlateBreps();
  const four = projectFourViews(breps);
  const layout = computeSheetLayout(four, { sheet: 'A3', orientation: 'landscape' });

  // Hole table guards
  for (const badDia of [-5, 0, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => buildHoleTable({ holes: [{ x: 10, y: 10, diameterMm: badDia }] }), /diameterMm/);
  }
  for (const badDepth of [-2, 0, Number.NaN, Number.POSITIVE_INFINITY, undefined]) {
    assert.throws(
      () => buildHoleTable({ holes: [{ x: 10, y: 10, diameterMm: 6, through: false, depthMm: badDepth }] }),
      /depthMm/,
    );
  }
  assert.throws(() => buildHoleTable({ datumOrigin: [Number.NaN, 0], holes: [{ x: 10, y: 10, diameterMm: 6 }] }), /datumOrigin/);
  assert.throws(() => buildHoleTable({ holes: [{ x: Number.POSITIVE_INFINITY, y: 10, diameterMm: 6 }] }), /\.x/);
  assert.throws(
    () => buildHoleTable({ rect: { x: 0, y: 0, width: -10, height: 20 }, holes: [{ x: 10, y: 10, diameterMm: 6 }] }),
    /holeTable\.rect/,
  );

  // Bend table guards
  for (const badAngle of [0, -90, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => buildBendTable({ bends: [{ direction: 'UP', angleDeg: badAngle, innerRadiusMm: 1.5 }] }),
      /angleDeg/,
    );
  }
  for (const badR of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => buildBendTable({ bends: [{ direction: 'UP', angleDeg: 90, innerRadiusMm: badR }] }),
      /innerRadiusMm/,
    );
  }
  assert.throws(
    () => buildBendTable({ bends: [{ direction: 'UP', angleDeg: 90, innerRadiusMm: 1.5, kFactor: 1.5 }] }),
    /kFactor/,
  );
  assert.throws(
    () => buildBendTable({ bends: [{ direction: 'UP', angleDeg: 90, innerRadiusMm: 1.5, bendDeductionMm: Number.NaN }] }),
    /bendDeductionMm/,
  );
  assert.throws(
    () => buildBendTable({ bends: [{ direction: 'UP', angleDeg: 90, innerRadiusMm: 1.5, lineStart: [Number.NaN, 0] }] }),
    /lineStart/,
  );
  assert.throws(
    () => buildBendTable({ rect: { x: 0, y: 0, width: 100, height: 0 }, bends: [{ direction: 'UP', angleDeg: 90, innerRadiusMm: 1.5 }] }),
    /bendTable\.rect/,
  );

  // Centermarks & ordinate dimensions guards
  for (const badRad of [0, -2, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => compileShopAnnotations({ centermarks: [{ view: 'top', x: 10, y: 10, radiusMm: badRad }] }, layout),
      /radiusMm/,
    );
  }
  assert.throws(
    () => compileShopAnnotations({ centermarks: [{ view: 'top', x: 10, y: 10, radiusMm: 4, extensionMm: -1 }] }, layout),
    /extensionMm/,
  );
  assert.throws(
    () =>
      compileShopAnnotations(
        { ordinateDimensions: [{ view: 'top', axis: 'x', baselineCoord: Number.NaN, entries: [{ coord: 0, featureCoord: 0 }] }] },
        layout,
      ),
    /baselineCoord/,
  );
  assert.throws(
    () =>
      compileShopAnnotations(
        { ordinateDimensions: [{ view: 'top', axis: 'x', baselineCoord: 0, entries: [{ coord: 0, featureCoord: Number.POSITIVE_INFINITY }] }] },
        layout,
      ),
    /featureCoord/,
  );
  assert.throws(
    () =>
      compileShopAnnotations(
        {
          holeTable: {
            view: 'top',
            rect: { x: 0, y: 0, width: Number.NaN, height: 20 },
            holes: [{ x: 20, y: 20, diameterMm: 6 }],
          },
        },
        layout,
      ),
    /holeTable\.rect/,
  );
});
