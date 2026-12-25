import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { evaluateCadPart, exportStep, faceGeometry, importStepWithReport, parseDxf } from '@barocss/cad';
import {
  formatDimensionLength,
  formatFractionalInches,
  projectBreps,
  projectFourViews,
  projectSixViews,
  renderDrawingSheetSvg,
  renderSvg,
  wrapDrawingNoteLines,
} from '../src/index.js';
import {
  ENGINEERING_REPORT_PDF_VERSION,
  PDF_WRITER_VERSION,
  SHEET_SIZES_MM,
  STANDARD_SCALES,
  drawingPmiFromStepSemanticReport,
  formatScaleLabel,
  renderEngineeringReportPdf,
  renderEngineeringReportPdfBytes,
  renderPdf,
  renderPdfBytes,
  type DrawingSheetInput,
} from '../src/pdf.js';
import {
  DXF_DRAWING_EXPORTER_VERSION,
  DRAWING_DXF_LAYER_NAMES,
  DRAWING_DXF_LAYERS,
  DRAWING_DXF_LINETYPES,
  buildDrawingDxfDocument,
  exportDrawingDxf,
  type DrawingDxfLayerName,
} from '../src/dxf.js';

function makeBracketPart() {
  const part = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'outline', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 50] },
      { id: 'plate', kind: 'extrude', sketch: 'outline', height: 10 },
      { id: 'bore-a', kind: 'hole', target: 'plate', center: [20, 25], radius: 6 },
      { id: 'bore-b', kind: 'hole', target: 'bore-a', center: [60, 25], radius: 8 },
    ],
  });
  return part.outputs.map(o => o.brep);
}

/** Verify PDF 1.4 binary header, xref byte offsets, trailer, startxref, and zero NaN/Infinity. */
function assertValidPdf14(bytes: Uint8Array, text: string): void {
  assert.ok(bytes instanceof Uint8Array && bytes.byteLength > 200);
  assert.ok(text.startsWith('%PDF-1.4\n'), 'PDF must start with %PDF-1.4 header');
  assert.ok(text.endsWith('%%EOF\n'), 'PDF must end with %%EOF');
  assert.equal(/\b(?:NaN|Infinity|-Infinity)\b/.test(text), false, 'PDF must contain zero NaN/Infinity');

  const startxrefMatch = /startxref\n(\d+)\n%%EOF\n$/.exec(text);
  assert.ok(startxrefMatch, 'PDF must contain startxref offset');
  const xrefPos = Number(startxrefMatch[1]);
  const decoder = new TextDecoder('latin1');
  const atXref = decoder.decode(bytes.subarray(xrefPos, xrefPos + 5));
  assert.equal(atXref, 'xref\n', `startxref offset ${xrefPos} must point directly to xref table`);

  const xrefBlock = decoder.decode(bytes.subarray(xrefPos)).split('trailer\n')[0];
  const lines = xrefBlock.replace(/\n$/, '').split('\n');
  assert.equal(lines[0], 'xref');
  const [, countStr] = lines[1].split(' ');
  const objCount = Number(countStr);
  assert.equal(lines.length, objCount + 2);
  assert.equal(lines[2], '0000000000 65535 f ');

  for (let id = 1; id < objCount; id++) {
    const entry = lines[2 + id];
    assert.match(entry, /^\d{10} 00000 n $/, `xref entry ${id} must be 20-byte PDF 1.4 format`);
    const objOffset = Number(entry.slice(0, 10));
    const header = decoder.decode(bytes.subarray(objOffset, objOffset + 16));
    assert.ok(header.startsWith(`${id} 0 obj\n`), `xref offset for object ${id} must point to "${id} 0 obj"`);
  }
}

test('Issue #3360: @barocss/cad-projection/pdf produces valid, deterministic PDF 1.4 four-view engineering sheets', () => {
  const breps = makeBracketPart();
  const four = projectFourViews(breps, { fills: [{ bodyIndex: 0, color: '#dbeafe' }] });

  const sheetInput: DrawingSheetInput = {
    projection: four,
    titleBlock: {
      title: 'Mounting Plate Ø16 & Ø12 (±0.1°)',
      partNumber: 'BCS-PLT-100',
      revision: 'B',
      author: 'BaroCSS SDK',
      date: '2026-12-11',
      material: 'AL 6061-T6',
      massGrams: 82.4,
      organization: 'BaroCSS Labs',
      units: 'mm',
      sheet: '1/1',
      projectionAngle: 'third-angle',
    },
    dimensions: [
      { kind: 'linear', viewId: 'top', p1: [0, 0], p2: [80, 0], axis: 'horizontal', offset: -12 },
      { kind: 'linear', viewId: 'top', p1: [0, 0], p2: [0, 50], axis: 'vertical', offset: -12 },
      { kind: 'diameter', viewId: 'top', center: [60, 25], radius: 8, angleDeg: 45 },
      { kind: 'radius', viewId: 'top', center: [20, 25], radius: 6, angleDeg: 135 },
    ],
    sectionHatches: [
      {
        viewId: 'front',
        loops: [[[0, 0], [80, 0], [80, 10], [0, 10]]],
        angleDeg: 45,
        spacingMm: 2.5,
      },
    ],
    bom: [
      { item: 1, partNumber: 'BCS-PLT-100', description: 'Mounting Plate', material: '6061-T6', quantity: 2, massGrams: 82.4 },
      { item: 2, partNumber: 'ISO-4762-M6', description: 'Socket Head Cap Screw', material: 'A2-70', quantity: 4, massGrams: 6.2 },
    ],
  };

  const resA = renderPdf(sheetInput, { sheet: 'A3', hiddenLines: true, frameCells: true });
  const resB = renderPdf(sheetInput, { sheet: 'A3', hiddenLines: true, frameCells: true });

  assert.equal(resA.contract, PDF_WRITER_VERSION);
  assert.equal(resA.viewCount, 4);
  assert.equal(resA.widthMm, 420);
  assert.equal(resA.heightMm, 297);
  assert.ok(Math.abs(resA.widthPt - (420 * 72) / 25.4) < 1e-6);
  assert.ok(Math.abs(resA.heightPt - (297 * 72) / 25.4) < 1e-6);
  assertValidPdf14(resA.bytes, resA.text);

  // Byte-for-byte determinism across repeated runs
  assert.deepEqual(resA.bytes, resB.bytes);
  assert.deepEqual(renderPdfBytes(sheetInput, { sheet: 'A3', hiddenLines: true, frameCells: true }), resA.bytes);

  // Verify stroke dash patterns, cubic Bezier curves, title block, WinAnsi symbols, and BOM
  assert.ok(resA.text.includes('[4 3] 0 d'), 'hidden line dash pattern must be emitted');
  assert.ok(resA.text.includes('[8 2 1.5 2] 0 d'), 'centerline dash-dot pattern must be emitted');
  assert.ok(resA.text.includes(' c\n') || resA.text.includes(' c '), 'circular/elliptical arcs must use cubic Bezier operators');
  assert.ok(resA.text.includes('(THIRD ANGLE)'), 'ISO 128 third-angle label must be present');
  assert.ok(resA.text.includes('\\33016'), 'diameter Ø symbol must be WinAnsi encoded');
  assert.ok(resA.text.includes('\\2610.1\\260'), '± and ° symbols must be WinAnsi encoded');
  assert.ok(resA.text.includes('(BCS-PLT-100)'), 'part number must appear in title block & BOM');
  assert.ok(resA.text.includes('(BaroCSS Labs)'), 'organization must appear in title block');
  assert.ok(resA.text.includes('(82.4 g)'), 'mass must appear in title block');
  assert.ok(resA.text.includes('(ISO-4762-M6)'), 'BOM row must be rendered');
  assert.ok(resA.stats.visiblePaths > 20);
  assert.ok(resA.stats.hiddenPaths > 0);
  assert.ok(resA.stats.centerlinePaths >= 4, 'auto circular crosshairs must be emitted');
  assert.equal(resA.stats.dimensionCount, 4);
  assert.ok(resA.stats.hatchLines > 5);
  assert.ok(resA.stats.fillPolygons > 0);
  assert.equal(resA.stats.bomRows, 2);
});

test('Issue #3360: PDF supports ISO A4/ANSI sizes, portrait/landscape, first-angle, and 6-view sheets', () => {
  const breps = makeBracketPart();
  const six = projectSixViews(breps);
  const a4Portrait = renderPdf(six, {
    sheet: 'A4',
    orientation: 'portrait',
    projectionAngle: 'first-angle',
  });
  assertValidPdf14(a4Portrait.bytes, a4Portrait.text);
  assert.equal(a4Portrait.widthMm, 210);
  assert.equal(a4Portrait.heightMm, 297);
  assert.equal(a4Portrait.viewCount, 6);
  assert.ok(a4Portrait.text.includes('(FIRST ANGLE)'));

  const ansiB = renderPdf(projectBreps(breps, { view: 'top' }), {
    sheet: 'ANSI-B',
    scale: 1,
    titleBlock: false,
  });
  assertValidPdf14(ansiB.bytes, ansiB.text);
  assert.equal(ansiB.widthMm, SHEET_SIZES_MM['ANSI-B'].widthMm);
  assert.equal(ansiB.heightMm, SHEET_SIZES_MM['ANSI-B'].heightMm);
  assert.equal(ansiB.scaleLabel, '1:1');
  assert.equal(formatScaleLabel(0.5), '1:2');
  assert.equal(formatScaleLabel(2), '2:1');
  assert.ok(Object.isFrozen(SHEET_SIZES_MM));
  assert.ok(Object.isFrozen(STANDARD_SCALES));
});

test('Issue #3360: @barocss/cad-projection/dxf exports AC1015 layered drawing that roundtrips via parseDxf', () => {
  const breps = makeBracketPart();
  const four = projectFourViews(breps);

  const sheetInput: DrawingSheetInput = {
    projection: four,
    titleBlock: {
      title: 'Mounting Plate',
      partNumber: 'BCS-PLT-100',
      revision: 'A',
      material: 'AL 6061',
      massGrams: 82.4,
      organization: 'BaroCSS Labs',
      date: '2026-12-11',
    },
    dimensions: [
      { kind: 'linear', viewId: 'top', p1: [0, 0], p2: [80, 0], axis: 'horizontal', offset: -10 },
      { kind: 'diameter', viewId: 'top', center: [60, 25], radius: 8 },
    ],
    sectionHatches: [
      {
        viewId: 'front',
        loops: [[[0, 0], [80, 0], [80, 10], [0, 10]]],
        angleDeg: 45,
        spacingMm: 2.5,
      },
    ],
    bom: [
      { item: 1, partNumber: 'BCS-PLT-100', description: 'Plate', quantity: 1, massGrams: 82.4 },
    ],
  };

  const dxfA = exportDrawingDxf(sheetInput, { sheet: 'A3', version: 'AC1015' });
  const dxfB = exportDrawingDxf(sheetInput, { sheet: 'A3', version: 'AC1015' });

  assert.equal(dxfA.contract, DXF_DRAWING_EXPORTER_VERSION);
  assert.equal(dxfA.version, 'AC1015');
  assert.equal(dxfA.text, dxfB.text, 'DXF output must be deterministic');
  assert.deepEqual(dxfA.bytes, dxfB.bytes);
  assert.ok(Object.isFrozen(DRAWING_DXF_LAYER_NAMES));
  assert.ok(Object.isFrozen(DRAWING_DXF_LAYERS));
  assert.ok(Object.isFrozen(DRAWING_DXF_LINETYPES));

  // Every canonical CAD layer must be populated
  for (const layer of DRAWING_DXF_LAYER_NAMES) {
    assert.ok(dxfA.layerCounts[layer] > 0, `expected entities on layer ${layer}, got ${dxfA.layerCounts[layer]}`);
  }

  // Roundtrip parse via @barocss/cad parseDxf (strict mode!)
  const parsed = parseDxf(dxfA.text, { strict: true });
  assert.equal(parsed.warnings.length, 0, `unexpected parseDxf warnings: ${JSON.stringify(parsed.warnings)}`);
  assert.equal(parsed.report.acadVersion, 'AC1015');
  assert.equal(parsed.report.units, 'mm');

  // Verify every canonical layer exists in parsed layer table and entity counts match
  const parsedLayerNames = new Set((parsed.document.layers ?? []).map(l => l.name));
  for (const layer of DRAWING_DXF_LAYER_NAMES) {
    assert.ok(parsedLayerNames.has(layer), `parsed DXF missing layer ${layer}`);
  }
  const parsedCounts: Record<DrawingDxfLayerName, number> = {
    VISIBLE: 0,
    HIDDEN: 0,
    CENTER: 0,
    DIM: 0,
    SECTION_HATCH: 0,
    BORDER: 0,
  };
  for (const e of parsed.document.entities) {
    const layer = e.layer as DrawingDxfLayerName | undefined;
    if (layer && layer in parsedCounts) parsedCounts[layer]++;
  }
  assert.deepEqual(parsedCounts, dxfA.layerCounts, 'roundtrip parsed entity counts per layer must match exported counts');

  // Verify sheet bounding box parity (within border margin)
  assert.ok(parsed.report.extents);
  assert.ok(Math.abs(parsed.report.extents.min[0] - 10) < 1e-4);
  assert.ok(Math.abs(parsed.report.extents.min[1] - 10) < 1e-4);
  assert.ok(Math.abs(parsed.report.extents.max[0] - 410) < 1e-4);
  assert.ok(Math.abs(parsed.report.extents.max[1] - 287) < 1e-4);
});

test('Issue #3360: DXF R12 (AC1009) and 1:1 model mode roundtrip cleanly with exact model bounding box', () => {
  const breps = makeBracketPart();
  const topView = projectBreps(breps, { view: 'top' });

  // 1:1 model mode (CNC/CAM workflow)
  const modelDxf = exportDrawingDxf(topView, {
    mode: 'model',
    version: 'AC1015',
    hiddenLines: false,
    autoCenterlines: false,
  });
  assert.equal(modelDxf.scale, 1);
  assert.equal(modelDxf.layerCounts.BORDER, 0);
  assert.ok(modelDxf.layerCounts.VISIBLE > 0);
  const parsedModel = parseDxf(modelDxf.text, { strict: true });
  assert.ok(parsedModel.report.extents);
  const extW = parsedModel.report.extents.max[0] - parsedModel.report.extents.min[0];
  const extH = parsedModel.report.extents.max[1] - parsedModel.report.extents.min[1];
  assert.ok(Math.abs(extW - 80) < 1e-3, `expected 80 mm model width, got ${extW}`);
  assert.ok(Math.abs(extH - 50) < 1e-3, `expected 50 mm model height, got ${extH}`);

  // DXF R12 (AC1009) four-view with isometric ellipses -> polyline approximation
  const four = projectFourViews(breps);
  const r12 = exportDrawingDxf(
    {
      projection: four,
      sectionHatches: [
        { viewId: 'front', loops: [[[0, 0], [80, 0], [80, 10], [0, 10]]], angleDeg: 45, spacingMm: 3 },
      ],
    },
    { version: 'AC1009', sheet: 'A3', r12ChordTolerance: 0.05 },
  );
  assert.equal(r12.version, 'AC1009');
  assert.ok(r12.report.r12);
  const parsedR12 = parseDxf(r12.text, { strict: true });
  assert.equal(parsedR12.report.acadVersion, 'AC1009');
  assert.ok(parsedR12.document.entities.length > 30);
});

test('Issue #3360: toggleable title block metadata (partNumber, material, mass, author, organization, scale, projection)', () => {
  const breps = makeBracketPart();
  const topView = projectBreps(breps, { view: 'top' });

  const fullPdf = renderPdf(topView, {
    titleBlock: {
      title: 'Bracket Plate',
      partNumber: 'PN-42',
      material: 'Ti-6Al-4V',
      massGrams: 142.5,
      author: 'J. Park',
      organization: 'BaroCSS Labs',
    },
  });
  assertValidPdf14(fullPdf.bytes, fullPdf.text);
  assert.ok(fullPdf.text.includes('(BaroCSS Labs)'));
  assert.ok(fullPdf.text.includes('(142.5 g)'));
  assert.ok(fullPdf.text.includes('(THIRD ANGLE)'));

  const strippedOpts = {
    titleBlock: {
      title: 'Minimal Sheet',
      partNumber: 'PN-42',
      material: 'Ti-6Al-4V',
      massGrams: 142.5,
      author: 'J. Park',
      organization: 'BaroCSS Labs',
      fields: {
        partNumber: false,
        material: false,
        mass: false,
        author: false,
        organization: false,
        scale: false,
        projection: false,
      },
    },
  };
  const strippedPdf = renderPdf(topView, strippedOpts);
  assertValidPdf14(strippedPdf.bytes, strippedPdf.text);
  assert.equal(strippedPdf.text.includes('(BaroCSS Labs)'), false);
  assert.equal(strippedPdf.text.includes('(142.5 g)'), false);
  assert.equal(strippedPdf.text.includes('(THIRD ANGLE)'), false);
  assert.equal(strippedPdf.text.includes('(DRAWN BY)'), false);

  const strippedDxf = exportDrawingDxf(topView, strippedOpts);
  assert.equal(strippedDxf.text.includes('BaroCSS Labs'), false);
  assert.equal(strippedDxf.text.includes('142.5 g'), false);
  assert.equal(strippedDxf.text.includes('THIRD ANGLE'), false);
  const parsed = parseDxf(strippedDxf.text, { strict: true });
  assert.equal(parsed.warnings.length, 0);
});

test('Issue #3360: pdf.ts, dxf.ts, and sheet-layout.ts contain zero node:* imports (browser/Worker safe)', () => {
  const srcDir = resolve(process.cwd(), 'src');
  for (const file of ['sheet-layout.ts', 'pdf.ts', 'dxf.ts']) {
    const content = readFileSync(resolve(srcDir, file), 'utf8');
    assert.equal(
      /(?:from\s+['"]node:|import\s*\(\s*['"]node:|require\s*\(\s*['"]node:)/.test(content),
      false,
      `${file} must not import node:*`,
    );
  }
});

test('Issue #3371: renderEngineeringReportPdf produces deterministic single-page and 2-page verification PDF 1.4 reports', () => {
  const breps = makeBracketPart();
  const four = projectFourViews(breps);

  const reportInput = {
    title: 'Bracket Verification Report',
    part: {
      partName: 'Mounting Bracket',
      partNumber: 'BRK-204',
      revision: 'C',
      material: 'Aluminum 6061-T6',
      massGrams: 112.4,
      volumeMm3: 41629.6,
      boundingBoxMm: [80, 50, 10] as const,
      date: '2026-12-11',
      digest: 'sha256:abcdef0123456789',
    },
    boundaryConditions: [
      { kind: 'constraint' as const, label: 'Base Bolt Face', detail: 'Fixed Ux=Uy=Uz=0 on -X face' },
      { kind: 'load' as const, label: 'Tip Shear', detail: 'Fz = -250 N distributed on +X face' },
    ],
    fea: {
      maxVonMisesMPa: 64.2,
      yieldStrengthMPa: 276,
      minSafetyFactor: 4.3,
      maxDisplacementMM: 0.0412,
      converged: true,
      iterations: 48,
    },
    thermal: {
      minTempC: 25.0,
      maxTempC: 48.6,
      meanTempC: 36.2,
      maxHeatFluxWPerM2: 5000,
      converged: true,
      mode: 'steady' as const,
    },
    dfm: {
      process: '3-Axis CNC',
      manufacturable: true,
      minWallMM: 3.5,
      draftIssues: 0,
      undercuts: 0,
      estimatedUnitCostUsd: 18.4,
      recommendations: ['Standard 3-axis machining with 2 setups.'],
    },
    notes: ['Verified deterministically via @barocss/cad-projection/pdf.'],
  };

  // 1-page report (without orthographic views)
  const r1a = renderEngineeringReportPdf(reportInput);
  const r1b = renderEngineeringReportPdf(reportInput);
  assert.equal(r1a.contract, ENGINEERING_REPORT_PDF_VERSION);
  assert.equal(r1a.pageCount, 1);
  assert.equal(r1a.overallStatus, 'PASS');
  assert.ok(r1a.passCount >= 4);
  assert.equal(r1a.failCount, 0);
  assertValidPdf14(r1a.bytes, r1a.text);
  assert.deepEqual(r1a.bytes, r1b.bytes, 'engineering report PDF must be byte-deterministic');
  assert.deepEqual(renderEngineeringReportPdfBytes(reportInput), r1a.bytes);
  assert.match(r1a.text, /\/Count 1/);
  assert.match(r1a.text, /\(Part No\.: BRK-204\)/);
  assert.match(r1a.text, /\(PASS\)/);

  // 2-page report (Page 1 verification scorecard + Page 2 vector HLR 4-view drawing)
  const r2 = renderEngineeringReportPdf({
    ...reportInput,
    views: four,
  });
  assert.equal(r2.pageCount, 2);
  assertValidPdf14(r2.bytes, r2.text);
  assert.match(r2.text, /\/Count 2/);
  assert.ok(r2.byteLength > r1a.byteLength + 500, '2-page report with HLR views should be substantially larger');

  // FAIL status propagation when FoS < 1.0
  const rFail = renderEngineeringReportPdf({
    ...reportInput,
    fea: { ...reportInput.fea, maxVonMisesMPa: 310, minSafetyFactor: 0.89 },
  });
  assert.equal(rFail.overallStatus, 'FAIL');
  assert.ok(rFail.failCount >= 1);
  assertValidPdf14(rFail.bytes, rFail.text);
  assert.match(rFail.text, /\(FAIL\)/);
});

test('Issue #3382: displayUnit="in" and customFields format imperial dimensions, DXF $INSUNITS, title blocks, and engineering reports cleanly', () => {
  // Build an exact 2.000 in x 1.000 in x 0.500 in block (50.8 x 25.4 x 12.7 mm) with a Ø0.500 in bore (r = 6.35 mm):
  const part = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'outline', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50.8, 25.4] },
      { id: 'plate', kind: 'extrude', sketch: 'outline', height: 12.7 },
      { id: 'bore', kind: 'hole', target: 'plate', center: [25.4, 12.7], radius: 6.35 },
    ],
  });
  const breps = part.outputs.map(o => o.brep);
  const four = projectFourViews(breps);
  const customFields = [
    { label: 'Finish', value: 'Anodize Clear' },
    { label: 'Tolerance', value: '+/-0.005 in' },
    { label: 'Project', value: 'PRISM-A1' },
    { label: 'Checked By', value: 'QA-BOT' },
    { label: 'Heat Treat', value: 'T6' },
  ] as const;

  const sheetInput: DrawingSheetInput = {
    projection: four,
    displayUnit: 'in',
    titleBlock: {
      title: 'Imperial Mounting Block',
      partNumber: 'IMP-200',
      revision: 'C',
      author: 'SDK Team',
      date: '2026-12-11',
      material: 'AL 6061-T6',
      massGrams: 453.59237, // exact 1.000 lb
      customFields,
    },
    dimensions: [
      { kind: 'linear', viewId: 'top', p1: [0, 0], p2: [50.8, 0], axis: 'horizontal', offset: -8 },
      { kind: 'linear', viewId: 'top', p1: [0, 0], p2: [0, 25.4], axis: 'vertical', offset: -8 },
      { kind: 'diameter', viewId: 'top', center: [25.4, 12.7], radius: 6.35, angleDeg: 45 },
      { kind: 'radius', viewId: 'top', center: [25.4, 12.7], radius: 6.35, angleDeg: 135 },
    ],
    bom: [
      { item: 1, partNumber: 'IMP-200', description: 'Imperial Block', material: '6061-T6', quantity: 1, massGrams: 453.6 },
    ],
  };

  // 1. Imperial PDF drawing sheet with 2-row custom title block + BOM non-overlap check:
  const pdf = renderPdf(sheetInput, { sheet: 'ANSI-B', orientation: 'landscape' });
  assertValidPdf14(pdf.bytes, pdf.text);
  assert.equal(pdf.layout.displayUnit, 'in');
  assert.ok(pdf.layout.titleBlockRect && pdf.layout.bomRect);
  assert.ok(
    pdf.layout.titleBlockRect.height > 34,
    `custom fields should expand title block height (got ${pdf.layout.titleBlockRect.height})`,
  );
  assert.ok(
    pdf.layout.bomRect.y >= pdf.layout.titleBlockRect.y + pdf.layout.titleBlockRect.height,
    'BOM table must stay cleanly above expanded title block',
  );
  assert.ok(
    pdf.layout.drawingRect.y >= pdf.layout.bomRect.y + pdf.layout.bomRect.height,
    'Drawing view region must stay cleanly above BOTH expanded title block and BOM table',
  );
  assert.match(pdf.text, /\(MASS \\\(lb\\\)\)/, 'Imperial BOM header must report MASS (lb)');
  assert.match(pdf.text, /\(in\)/, 'Title block UNITS must default to "in"');
  assert.match(pdf.text, /\(1\.000 lb\)/, 'Title block mass must format in pounds');
  assert.match(pdf.text, /\(2\)/, '50.8 mm linear dimension must render as 2 in');
  assert.match(pdf.text, /\(\\3300\.5\)/, '12.7 mm diameter must render as Ø0.5 in');
  assert.match(pdf.text, /\(R0\.25\)/, '6.35 mm radius must render as R0.25 in');
  assert.match(pdf.text, /\(FINISH\)/);
  assert.match(pdf.text, /\(Anodize Clear\)/);
  assert.match(pdf.text, /\(PROJECT\)/);
  assert.match(pdf.text, /\(PRISM-A1\)/);
  assert.match(pdf.text, /\(HEAT TREAT\)/);

  // 2. Imperial DXF sheet & model export: $INSUNITS=1 (in) + scaled inch coordinates + inch dimension text:
  const dxfSheet = exportDrawingDxf(sheetInput, { sheet: 'ANSI-B', orientation: 'landscape' });
  assert.equal(dxfSheet.dxfDocument.units, 'in');
  assert.match(dxfSheet.text, /\$INSUNITS\n 70\n1\n/);
  const parsedSheet = parseDxf(dxfSheet.text, { strict: true });
  assert.equal(parsedSheet.warnings.length, 0);
  assert.equal(parsedSheet.report.units, 'in');
  assert.ok(dxfSheet.text.includes('Anodize Clear'));
  assert.ok(dxfSheet.text.includes('PRISM-A1'));
  assert.ok(dxfSheet.text.includes('1.000 lb'));

  const topView = four.views.find(v => v.id === 'top')!;
  const topOnly = { ...four, views: [topView] };
  const dxfModel = exportDrawingDxf(topOnly, { mode: 'model', displayUnit: 'in', autoCenterlines: false });
  assert.equal(dxfModel.dxfDocument.units, 'in');
  const xs: number[] = [];
  for (const e of dxfModel.dxfDocument.entities) {
    if (e.layer !== 'VISIBLE') continue;
    if (e.type === 'line') xs.push(e.a[0], e.b[0]);
    if (e.type === 'lwpolyline') for (const p of e.points) xs.push(p[0]);
  }
  const widthIn = Math.max(...xs) - Math.min(...xs);
  assert.ok(Math.abs(widthIn - 2.0) < 1e-4, `imperial DXF model width must be 2.000 in (got ${widthIn})`);

  // 3. Imperial 2-page Engineering Report PDF with custom fields forwarded to Page 2:
  const report = renderEngineeringReportPdf(
    {
      part: {
        partName: 'Imperial Mounting Block',
        partNumber: 'IMP-200',
        revision: 'C',
        material: 'AL 6061-T6',
        massGrams: 453.59237,
        volumeMm3: 16387.064, // exact 1.000 in^3
        boundingBoxMm: [50.8, 25.4, 12.7],
        customFields: [{ label: 'Project', value: 'PRISM-A1' }, { label: 'Finish', value: 'Anodize Clear' }],
      },
      fea: { maxVonMisesMPa: 62.5, yieldStrengthMPa: 276, minSafetyFactor: 4.42, maxDisplacementMM: 0.254, converged: true },
      dfm: { process: 'CNC Milling', manufacturable: true, minWallMM: 3.175, undercuts: 0 },
      views: four,
    },
    { sheetSize: 'ANSI-A', displayUnit: 'in' },
  );
  assertValidPdf14(report.bytes, report.text);
  assert.equal(report.pageCount, 2);
  assert.match(report.text, /\(1\. PART METADATA & MASS PROPERTIES \\\(IN\\\)\)/);
  assert.match(report.text, /\(Mass: 1\.000 lb\)/);
  assert.match(report.text, /\(Volume: 1\.000 in3\)/);
  assert.match(report.text, /\(Envelope: 2\.000 x 1\.000 x 0\.500 in\)/);
  assert.match(report.text, /\(0\.01000 in\)/);
  assert.match(report.text, /\(Min wall 0\.125 in\)/);
  assert.match(report.text, /\(Project: PRISM-A1\)/);
  assert.match(report.text, /\(PROJECT\)/, 'Page 2 title block must receive forwarded customFields');
});

test('#3371 AP242 semantic PMI renders GD&T Feature Control Frames, datum tags, and non-overlapping PMI schedule on PDF sheets', () => {
  const plate = makeBracketPart()[0];
  const geoms = plate.faces.map(f => ({ face: f, geom: faceGeometry(f) }));
  const bottom = geoms.find(g => g.geom.kind === 'plane' && Math.abs(g.geom.n[2] + 1) < 1e-6)!;
  const left = geoms.find(g => g.geom.kind === 'plane' && Math.abs(g.geom.n[0] + 1) < 1e-6)!;
  const bore = geoms.find(g => g.geom.kind === 'cylinder')!;
  const bottomName = bottom.face.name ?? bottom.face.id;
  const leftName = left.face.name ?? left.face.id;
  const boreName = bore.face.name ?? bore.face.id;

  const step = exportStep(plate, {
    name: 'PMI Flange',
    timestamp: '2026-12-11T00:00:00',
    semanticPmi: {
      datums: [
        { label: 'A', targetFaceId: bottomName },
        { label: 'B', targetFaceId: leftName },
      ],
      tolerances: [
        { name: 'Base Flatness', kind: 'flatness', toleranceMM: 0.05, targetFaceId: bottomName },
        { name: 'Side Perp', kind: 'perpendicularity', toleranceMM: 0.08, datumRefs: ['A'], targetFaceId: leftName },
        { name: 'Bore Position', kind: 'position', toleranceMM: 0.12, diameterZone: true, materialCondition: 'MMC', datumRefs: ['A', 'B'], targetFaceId: boreName },
      ],
      dimensions: [
        { name: 'Center Bore', kind: 'diameter', nominalMM: 16.0, plusToleranceMM: 0.05, minusToleranceMM: 0.02, targetFaceId: boreName },
      ],
      material: { name: 'Aluminum 6061-T6', densityKgPerM3: 2700 },
    },
  });

  const imported = importStepWithReport(step);
  const pmiFromStep = drawingPmiFromStepSemanticReport(imported.semanticPmi);
  assert.equal(pmiFromStep.length, 6);

  // Add view-anchored on-drawing datum + FCF callouts on top of the STEP-derived PMI schedule
  const pmiWithAnchors = pmiFromStep.map((item, idx) =>
    idx === 0
      ? { ...item, viewId: 'front', anchor: [0, 0] as const, leaderOffset: [-18, -10] as const }
      : idx === 4
        ? { ...item, viewId: 'top', anchor: [0, 0] as const, leaderOffset: [20, 14] as const }
        : item,
  );

  const four = projectFourViews([imported.brep]);
  const pdf = renderPdf(
    {
      projection: four,
      titleBlock: { title: 'PMI Flange Bracket', partNumber: 'PMI-3371', material: imported.semanticPmi.material?.name },
      pmi: pmiWithAnchors,
    },
    { sheet: 'A3', orientation: 'landscape' },
  );

  assertValidPdf14(pdf.bytes, pdf.text);
  assert.equal(pdf.stats.pmiCount, 6);
  assert.ok(pdf.layout.pmiTableRect && pdf.layout.titleBlockRect);
  assert.ok(
    pdf.layout.pmiTableRect.x + pdf.layout.pmiTableRect.width <= pdf.layout.titleBlockRect.x,
    'PMI table on bottom-left must not overlap title block on bottom-right',
  );
  assert.ok(
    pdf.layout.drawingRect.y >= pdf.layout.pmiTableRect.y + pdf.layout.pmiTableRect.height,
    'Drawing view region must stay cleanly above PMI schedule table',
  );
  assert.match(pdf.text, /\(PMI \/ GD&T\)/);
  assert.match(pdf.text, /\(DATUM A\)/);
  assert.match(pdf.text, /\(Base Flatness\)/);
  assert.match(pdf.text, /\(Bore Position\)/);
  assert.match(pdf.text, /\(A \| B\)/);

  // Full ISO 10303-242 roundtrip conformance parity on SVG drawing sheet too (100% lossless fields)
  const svg = renderDrawingSheetSvg(
    {
      projection: four,
      titleBlock: { title: 'PMI Flange Bracket', partNumber: 'PMI-3371', material: imported.semanticPmi.material?.name },
      pmi: pmiWithAnchors,
    },
    { sheet: 'A3', orientation: 'landscape' },
  );
  assert.match(svg, /data-role="pmi"/);
  assert.match(svg, /DATUM A/);
  assert.match(svg, /DATUM B/);
  assert.match(svg, /Base Flatness/);
  assert.match(svg, /Side Perp/);
  assert.match(svg, /Bore Position/);
  assert.match(svg, /A \| B/);
  assert.match(svg, /Center Bore/);
  assert.match(svg, /16 \+0\.05\/-0\.02/);

  // Exact lossless field parity check on drawingPmiFromStepSemanticReport output
  const datums = pmiFromStep.filter(p => p.kind === 'datum');
  const gdts = pmiFromStep.filter(p => p.kind === 'gdt');
  const dims = pmiFromStep.filter(p => p.kind === 'dimension');
  assert.deepEqual(datums.map(d => d.label), ['A', 'B']);
  assert.deepEqual(gdts.map(g => [g.name, g.gdtKind, g.toleranceMM, g.datumRefs ?? []]), [
    ['Base Flatness', 'flatness', 0.05, []],
    ['Side Perp', 'perpendicularity', 0.08, ['A']],
    ['Bore Position', 'position', 0.12, ['A', 'B']],
  ]);
  assert.equal(gdts[2].diameterZone, true);
  assert.equal(gdts[2].materialCondition, 'MMC');
  assert.equal(dims.length, 1);
  assert.equal(dims[0].nominalMM, 16);
  assert.equal(dims[0].plusToleranceMM, 0.05);
  assert.equal(Math.abs(dims[0].minusToleranceMM ?? 0), 0.02);
});

test('#30978 fractional-inch dimension formatting (sheet-wide and per-dimension override) across SVG, PDF, and DXF', () => {
  // Direct formatter unit coverage across 16 / 32 / 64 denominators
  assert.equal(formatFractionalInches(9.525, 16), '3/8"');
  assert.equal(formatFractionalInches(26.9875, 16), '1-1/16"');
  assert.equal(formatFractionalInches(50.8, 16), '2"');
  assert.equal(formatFractionalInches(25.4 / 32 * 5, 32), '5/32"');
  assert.equal(formatFractionalInches(25.4 / 64 * 13, 64), '13/64"');
  assert.equal(formatFractionalInches(0, 16), '0"');
  assert.equal(formatDimensionLength(9.525, 'mm', 'fractional-inch', 16), '3/8"');
  assert.equal(formatDimensionLength(9.525, 'mm', 'decimal'), '9.53');

  const four = projectFourViews(makeBracketPart());
  // Sheet-wide fractional-inch with a single per-dimension decimal override & a 1/32" override
  const sheetInput: DrawingSheetInput = {
    projection: four,
    displayUnit: 'in',
    dimensionFormat: 'fractional-inch',
    fractionalDenominator: 16,
    titleBlock: { title: 'Fractional Inch Bracket', partNumber: 'FRAC-30978' },
    dimensions: [
      { kind: 'linear', viewId: 'front', p1: [0, 0], p2: [9.525, 0], axis: 'horizontal', offset: 8 }, // -> 3/8"
      { kind: 'linear', viewId: 'front', p1: [0, 0], p2: [26.9875, 0], axis: 'horizontal', offset: 16 }, // -> 1-1/16"
      { kind: 'linear', viewId: 'front', p1: [0, 0], p2: [50.8, 0], axis: 'horizontal', offset: 24, format: 'decimal' }, // per-dim decimal override -> 2
      { kind: 'diameter', viewId: 'top', center: [0, 0], radius: (25.4 / 32) * 5 / 2, fractionalDenominator: 32 }, // per-dim 32nds -> Ø5/32"
    ],
  };

  // 1. SVG Sheet + renderSvg
  const sheetSvg = renderDrawingSheetSvg(sheetInput, { sheet: 'A3', orientation: 'landscape' });
  assert.match(sheetSvg, />3\/8&quot;</);
  assert.match(sheetSvg, />1-1\/16&quot;</);
  assert.match(sheetSvg, />2</);
  assert.match(sheetSvg, />Ø5\/32&quot;</);

  const quickSvg = renderSvg(four, {
    displayUnit: 'in',
    dimensionFormat: 'fractional-inch',
    fractionalDenominator: 16,
    dimensions: [
      { kind: 'linear', viewId: 'front', p1: [0, 0], p2: [9.525, 0], axis: 'horizontal', offset: 8 },
    ],
  });
  assert.match(quickSvg, />3\/8&quot;</);

  // 2. Vector PDF
  const pdf = renderPdf(sheetInput, { sheet: 'A3', orientation: 'landscape' });
  assertValidPdf14(pdf.bytes, pdf.text);
  assert.match(pdf.text, /\(3\/8"\)/);
  assert.match(pdf.text, /\(1-1\/16"\)/);
  assert.match(pdf.text, /\(2\)/);
  assert.match(pdf.text, /5\/32"\)/);

  // 3. 2D DXF
  const dxfDoc = buildDrawingDxfDocument(sheetInput, { sheet: 'A3', orientation: 'landscape' });
  const dxf = exportDrawingDxf(sheetInput, { sheet: 'A3', orientation: 'landscape' });
  const parsed = parseDxf(dxf.text, { strict: true });
  assert.equal(parsed.warnings.length, 0);
  const dimTexts = dxfDoc.dxfDocument.entities
    .filter((e): e is Extract<typeof e, { type: 'text' }> => e.type === 'text' && e.layer === 'DIM')
    .map(e => e.text);
  assert.ok(dimTexts.includes('3/8"'), `DXF missing 3/8", got ${JSON.stringify(dimTexts)}`);
  assert.ok(dimTexts.includes('1-1/16"'), `DXF missing 1-1/16", got ${JSON.stringify(dimTexts)}`);
  assert.ok(dimTexts.includes('2'), `DXF missing decimal override 2, got ${JSON.stringify(dimTexts)}`);
  assert.ok(dimTexts.includes('Ø5/32"'), `DXF missing Ø5/32", got ${JSON.stringify(dimTexts)}`);
  assert.ok(dxf.text.includes('3/8"') && dxf.text.includes('1-1/16"'));
});

test('#31005 width-wrapped multi-line drawing notes (maxWidthMm) render consistently across SVG, Vector PDF, and DXF MTEXT', () => {
  const noteText = 'NOTES:\n1. BREAK ALL SHARP EDGES 0.5 MM MAX AND DEBURR ALL HOLES.\n2. ANODIZE TYPE III HARD COAT CLEAR PER MIL-A-8625.';
  const wrapped = wrapDrawingNoteLines(noteText, 40, 3.0);
  assert.ok(wrapped.length >= 5, `expected multi-line wrapping at maxWidthMm=40, got ${wrapped.length}: ${JSON.stringify(wrapped)}`);
  assert.equal(wrapped[0], 'NOTES:');
  // Every wrapped line must stay within maxWidthMm character capacity
  const maxChars = Math.floor(40 / (3.0 * 0.58));
  for (const line of wrapped) {
    assert.ok(line.length <= maxChars, `line "${line}" exceeds maxChars=${maxChars}`);
  }

  // Unwrapped preserves explicit newlines only
  assert.equal(wrapDrawingNoteLines(noteText).length, 3);

  const four = projectFourViews(makeBracketPart());
  const sheetInput: DrawingSheetInput = {
    projection: four,
    titleBlock: { title: 'Wrapped Notes Bracket', partNumber: 'NOTE-31005' },
    notes: [
      {
        id: 'general_notes',
        position: [18, 60],
        text: noteText,
        maxWidthMm: 40,
        textHeightMm: 3.0,
        bold: false,
      },
    ],
  };

  // 1. SVG renders <g data-role="notes"> with exact wrapped <tspan> count
  const svg = renderDrawingSheetSvg(sheetInput, { sheet: 'A3', orientation: 'landscape' });
  assert.match(svg, /data-role="notes"/);
  assert.match(svg, /data-note-id="general_notes"/);
  assert.match(svg, /data-max-width-mm="40"/);
  assert.match(svg, new RegExp(`data-line-count="${wrapped.length}"`));
  assert.match(svg, />NOTES:</);
  assert.match(svg, /MIL-A-8625\./);

  // 2. Vector PDF renders every wrapped line cleanly
  const pdf = renderPdf(sheetInput, { sheet: 'A3', orientation: 'landscape' });
  assertValidPdf14(pdf.bytes, pdf.text);
  assert.match(pdf.text, /\(NOTES:\)/);
  assert.match(pdf.text, /MIL-A-8625\./);

  // 3. 2D DXF emits native MTEXT entity with \P line breaks and roundtrips cleanly via parseDxf(strict)
  const dxfDoc = buildDrawingDxfDocument(sheetInput, { sheet: 'A3', orientation: 'landscape' });
  const mtexts = dxfDoc.dxfDocument.entities.filter(e => e.type === 'mtext');
  assert.equal(mtexts.length, 1);
  assert.equal(mtexts[0].text, wrapped.join('\n'));

  const dxf = exportDrawingDxf(sheetInput, { sheet: 'A3', orientation: 'landscape' });
  assert.match(dxf.text, /\nMTEXT\n/);
  assert.ok(dxf.text.includes('\\P'), 'DXF MTEXT must encode wrapped line breaks as \\P');
  const parsed = parseDxf(dxf.text, { strict: true });
  assert.equal(parsed.warnings.length, 0);
});

test('Wave 14 (#4942): projected circular arcs and shop-annotation arcs export in DXF degrees (codes 50/51), never raw radians', () => {
  // Build a plate with a 90° filleted corner (radius 10 mm) so orthographic projection produces exact 90° circular arcs.
  const filleted = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'b0', kind: 'extrude', sketch: 's0', height: 12 },
      { id: 'f0', kind: 'fillet', target: 'b0', edges: ['b0.side0|b0.side1'], radius: 10 },
    ],
  });
  const proj = projectFourViews(filleted.outputs.map(o => o.brep));
  const dxfDoc = buildDrawingDxfDocument({ projection: proj, titleBlock: { title: 'Fillet Arc Degree Check' } });
  const arcEntities = dxfDoc.dxfDocument.entities.filter(
    (e): e is Extract<typeof dxfDoc.dxfDocument.entities[number], { type: 'arc' }> => e.type === 'arc',
  );
  assert.ok(arcEntities.length >= 1, 'expected at least one projected DXF ARC entity for the 90° corner fillet');
  for (const arc of arcEntities) {
    const rawSweep = ((arc.end - arc.start) % 360 + 360) % 360;
    assert.ok(
      Math.abs(rawSweep - 90) < 1.0,
      `expected 90° DXF arc sweep (degrees), got ${rawSweep.toFixed(4)}° (start=${arc.start}, end=${arc.end})`,
    );
  }
  const dxf = exportDrawingDxf({ projection: proj, titleBlock: { title: 'Fillet Arc Degree Check' } });
  const parsed = parseDxf(dxf.text, { strict: true });
  assert.equal(parsed.warnings.length, 0);
  // Also verify raw ASCII DXF ARC group codes 50/51 carry degrees (~90° sweep), never radians (~1.57°).
  const arcBlocks = dxf.text.split(/\r?\n\s*0\r?\nARC\r?\n/).slice(1);
  assert.ok(arcBlocks.length >= 1, 'expected raw ARC block in exported DXF text');
  for (const block of arcBlocks) {
    const m50 = /\r?\n\s*50\r?\n([^\r\n]+)/.exec(block);
    const m51 = /\r?\n\s*51\r?\n([^\r\n]+)/.exec(block);
    assert.ok(m50 && m51, 'ARC block must contain group codes 50 and 51');
    const sweepDeg = ((Number(m51[1]) - Number(m50[1])) % 360 + 360) % 360;
    assert.ok(Math.abs(sweepDeg - 90) < 1.0, `raw DXF ARC codes 50/51 sweep must be ~90°, got ${sweepDeg.toFixed(4)}°`);
  }
});

test('#5436: renderPdf encodes Hangul/CJK title block, notes, and BOM via Type0 UniKS-UTF16-H CID fonts without "?" loss and tracks substitutedChars', () => {
  const proj = projectFourViews(makeBracketPart());

  // 1) Pure ASCII control: no CJK font objects emitted, zero substitutedChars
  const asciiPdf = renderPdf({
    projection: proj,
    titleBlock: { title: 'BRACKET_EN', partNumber: 'DRW-01', author: 'Kim', organization: 'BaroCSS' },
  });
  assertValidPdf14(asciiPdf.bytes, asciiPdf.text);
  assert.equal(asciiPdf.stats.substitutedChars, 0);
  assert.ok(!asciiPdf.text.includes('/UniKS-UTF16-H'), 'pure ASCII sheet must not emit unnecessary CJK font objects');

  // 2) Korean Hangul in title block, notes, and BOM: zero '?' loss, Type0 CID fonts + UTF-16BE hex
  const koPdf = renderPdf({
    projection: proj,
    sheetSize: 'A3',
    orientation: 'landscape',
    scale: '1:1',
    projectionAngle: 'third-angle',
    titleBlock: {
      title: '브래킷_한글도면',
      partNumber: 'DRW-한글-01',
      author: '홍길동',
      organization: '바로설계팀',
    },
    notes: [{ id: 'n1', position: [30, 40], text: '일반공차 ISO 2768-mK / 열처리' }],
    bom: [
      { item: 1, partNumber: 'BRK-01', description: '상단 브래킷', material: '알루미늄 6061', quantity: 2, massGrams: 42.5 },
    ],
  });
  assertValidPdf14(koPdf.bytes, koPdf.text);
  assert.equal(koPdf.stats.substitutedChars, 0, 'Hangul text must produce zero substitutedChars');
  assert.ok(!koPdf.text.includes('???'), 'Hangul text must never be corrupted into literal "???"');
  assert.ok(koPdf.text.includes('/Subtype /Type0'), 'must declare Type0 composite font');
  assert.ok(koPdf.text.includes('/Encoding /UniKS-UTF16-H'), 'must use predefined UniKS-UTF16-H CMap');
  assert.ok(koPdf.text.includes('/Ordering (Korea1)'), 'must declare Adobe-Korea1 CIDSystemInfo');
  // '브래킷' = U+BE0C U+B798 U+D0B7
  assert.ok(koPdf.text.includes('<BE0CB798D0B7>'), 'content stream must contain exact UTF-16BE hex for Hangul');
  // /Info /Title = '브래킷_한글도면' with UTF-16BE BOM
  assert.ok(
    koPdf.text.includes('/Title <FEFFBE0CB798D0B7005FD55CAE00B3C4BA74>'),
    '/Info /Title must preserve Hangul via UTF-16BE BOM hex string',
  );

  // 3) Genuinely unsupported non-WinAnsi non-CJK glyph (emoji) reports substitutedChars > 0
  const emojiPdf = renderPdf({
    projection: proj,
    titleBlock: { title: 'Part 🚀' },
  });
  assertValidPdf14(emojiPdf.bytes, emojiPdf.text);
  assert.ok(emojiPdf.stats.substitutedChars >= 1, `expected substitutedChars >= 1 for astral emoji, got ${emojiPdf.stats.substitutedChars}`);
});
