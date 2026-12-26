import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  booleanAnalytic,
  evaluateCadPart,
  extrudeProfileWithHoles,
  projectBrepHiddenLines,
} from '@barocss/cad';
import { parseDxf } from '@barocss/cad/io';
import {
  compileSectionViewCallouts,
  composeSectionDrawingSheet,
  createAlignedSectionView,
  createAuxiliaryView,
  createBrokenOutSectionView,
  createSteppedSectionView,
  exportDrawingDxf,
  projectFourViews,
  renderDrawingSheetSvg,
  renderPdf,
  sampleClosedSpline2D,
  VIEWS,
} from '../src/index.js';

function makeCircleSegments(cx: number, cy: number, r: number, sides = 16, reverse = false): { kind: 'line'; start: [number, number] }[] {
  const segs: { kind: 'line'; start: [number, number] }[] = [];
  for (let i = 0; i < sides; i++) {
    const idx = reverse ? (sides - i) % sides : i;
    const a = (2 * Math.PI * idx) / sides;
    segs.push({ kind: 'line', start: [cx + r * Math.cos(a), cy + r * Math.sin(a)] });
  }
  return segs;
}

function makePrismCylinder(
  cx: number,
  cy: number,
  r: number,
  from: number,
  height: number,
  id: string,
  sides = 16,
): ReturnType<typeof extrudeProfileWithHoles> {
  return extrudeProfileWithHoles({
    id,
    outer: makeCircleSegments(cx, cy, r, sides, false),
    from,
    height,
  });
}

function makeInclinedWedge(): ReturnType<typeof extrudeProfileWithHoles> {
  return extrudeProfileWithHoles({
    id: 'inclined-wedge',
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [60, 0] },
      { kind: 'line', start: [60, 15] },
      { kind: 'line', start: [35, 40] },
      { kind: 'line', start: [0, 40] },
    ],
    from: 0,
    height: 30,
  });
}

function makeOffsetBorePlate(): ReturnType<typeof extrudeProfileWithHoles> {
  return extrudeProfileWithHoles({
    id: 'stepped-plate',
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [100, 0] },
      { kind: 'line', start: [100, 60] },
      { kind: 'line', start: [0, 60] },
    ],
    holes: [
      makeCircleSegments(25, 20, 6, 16, true),
      makeCircleSegments(75, 42, 6, 16, true),
    ],
    from: 0,
    height: 20,
  });
}

function makeAlignedFlange(): ReturnType<typeof extrudeProfileWithHoles> {
  const rad = (45 * Math.PI) / 180;
  return extrudeProfileWithHoles({
    id: 'flange-disc',
    outer: makeCircleSegments(0, 0, 40, 24, false),
    holes: [
      makeCircleSegments(0, 0, 10, 16, true),
      makeCircleSegments(-26, 0, 4, 12, true),
      makeCircleSegments(26 * Math.cos(rad), 26 * Math.sin(rad), 4, 12, true),
    ],
    from: 0,
    height: 18,
  });
}

function makeBlindBoreBlock(): ReturnType<typeof booleanAnalytic> {
  const block = extrudeProfileWithHoles({
    id: 'blind-bore-block',
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [80, 0] },
      { kind: 'line', start: [80, 40] },
      { kind: 'line', start: [0, 40] },
    ],
    from: 0,
    height: 50,
  });
  const blindBore = makePrismCylinder(40, 20, 8, 18, 36, 'blind-bore', 16);
  return booleanAnalytic(block, blindBore, 'difference');
}

function visibleCount(proj: { readonly edges: readonly { readonly pieces: readonly { readonly visible: boolean }[] }[] }): number {
  let n = 0;
  for (const e of proj.edges) for (const p of e.pieces) if (p.visible) n++;
  return n;
}

test('Auxiliary View auto-detects inclined 45° planar face and emits true-shape projection + viewing arrow', () => {
  const wedge = makeInclinedWedge();
  const aux = createAuxiliaryView([wedge], {
    label: 'A',
    parentViewId: 'top',
    parentView: VIEWS.top,
  });

  assert.equal(aux.view.id, 'aux-A');
  assert.equal(aux.label, 'A');
  assert.ok(Math.abs(Math.abs(aux.normal[0]) - Math.SQRT1_2) < 1e-3, `Expected |nx|≈0.707, got ${aux.normal[0]}`);
  assert.ok(Math.abs(Math.abs(aux.normal[1]) - Math.SQRT1_2) < 1e-3, `Expected |ny|≈0.707, got ${aux.normal[1]}`);
  assert.ok(Math.abs(aux.normal[2]) < 1e-3, `Expected |nz|≈0, got ${aux.normal[2]}`);
  assert.ok(visibleCount(aux.view.projection) > 0, 'Auxiliary view should contain visible HLR edges');
  assert.ok(aux.callout && aux.callout.kind === 'auxiliary-arrow', 'Expected auxiliary viewing-direction arrow callout');
  assert.equal(aux.callout.label, 'A');
});

test('Stepped (Offset) Section View slices across two offset bores with ISO 128 hatching and cutting-plane callout', () => {
  const plate = makeOffsetBorePlate();
  const stepped = createSteppedSectionView([plate], {
    label: 'A',
    parentViewId: 'top',
    parentView: VIEWS.top,
    path: [
      [-5, 20],
      [50, 20],
      [50, 42],
      [105, 42],
    ],
    material: 'steel',
  });

  assert.equal(stepped.view.id, 'section-A-A');
  assert.equal(stepped.segmentCount, 2);
  assert.ok(visibleCount(stepped.view.projection) > 0, 'Stepped section should have visible HLR edges');
  assert.ok(stepped.hatches.length >= 2, `Expected >=2 ISO 128 hatch regions across stepped cut, got ${stepped.hatches.length}`);
  assert.equal(stepped.callout.kind, 'stepped-section');
  assert.equal(stepped.callout.label, 'A');

  const spanX = stepped.view.projection.max[0] - stepped.view.projection.min[0];
  assert.ok(Math.abs(spanX - 100) < 1.0, `Expected full 100 mm plate width in stepped section, got ${spanX}`);
});

test('Aligned (Revolved) Section View unfolds bent radial arm to true radial length with ISO 128 hatching', () => {
  const flange = makeAlignedFlange();
  const aligned = createAlignedSectionView([flange], {
    label: 'B',
    parentViewId: 'top',
    parentView: VIEWS.top,
    pivot: [0, 0],
    armA: [-45, 0],
    armB: [32, 32],
    material: 'aluminum',
  });

  assert.equal(aligned.view.id, 'section-B-B');
  assert.ok(Math.abs(aligned.bendAngleDeg - 135) < 1e-2, `Expected 135° bend angle, got ${aligned.bendAngleDeg}`);
  assert.ok(visibleCount(aligned.view.projection) > 0, 'Aligned section should have visible HLR edges');
  assert.ok(aligned.hatches.length >= 2, `Expected >=2 hatch regions across both revolved arms, got ${aligned.hatches.length}`);
  assert.equal(aligned.callout.kind, 'aligned-section');

  const spanX = aligned.view.projection.max[0] - aligned.view.projection.min[0];
  assert.ok(Math.abs(spanX - 80) < 1.5, `Expected unfolded ~80 mm radial diameter span, got ${spanX}`);
});

test('Broken-Out Local Section View exposes internal blind bore via closed spline cavity + ISO 128 hatch', () => {
  const block = makeBlindBoreBlock();
  const frontView = VIEWS.front;
  const spline = sampleClosedSpline2D([
    [22, 12],
    [58, 12],
    [60, 46],
    [20, 46],
  ], 5);
  assert.ok(spline.length >= 16, 'Catmull-Rom closed spline should subdivide smoothly');

  const broken = createBrokenOutSectionView([block], {
    id: 'front-broken',
    view: frontView,
    boundaryPoints: [
      [22, 12],
      [58, 12],
      [60, 46],
      [20, 46],
    ],
    depthMm: 20,
    material: 'brass',
  });

  assert.equal(broken.view.id, 'front-broken');
  assert.ok(visibleCount(broken.view.projection) > 0, 'Broken-out view should have visible HLR edges');
  assert.ok(broken.hatches.length >= 1, `Expected ISO 128 hatch on broken-out cavity floor, got ${broken.hatches.length}`);
  assert.equal(broken.callout.kind, 'broken-out-boundary');
});

test('1:1 SVG, Vector PDF 1.4, and Layered DXF parity for section views and callouts', () => {
  const plate = makeOffsetBorePlate();
  const topProj = projectBrepHiddenLines([plate], VIEWS.top);
  const stepped = createSteppedSectionView([plate], {
    label: 'A',
    parentViewId: 'top',
    parentView: VIEWS.top,
    path: [
      [-5, 20],
      [50, 20],
      [50, 42],
      [105, 42],
    ],
    material: 'steel',
  });

  const sheet = composeSectionDrawingSheet(
    { views: [{ id: 'top', projection: topProj }], diagnostics: [] },
    { stepped: [stepped] },
  );

  const svg = renderDrawingSheetSvg(sheet, { sheet: 'A3', titleBlock: { title: 'STEPPED SECTION TEST' } });
  assert.ok(svg.includes('<svg'), 'Expected valid SVG');
  assert.ok(svg.includes('data-role="section-callouts"'), 'Expected section-callouts SVG group');
  assert.ok(svg.includes('>A<'), 'Expected section letter A in SVG');

  const pdf = renderPdf(sheet, { sheet: 'A3', titleBlock: { title: 'STEPPED SECTION TEST' } });
  assert.ok(pdf.text.startsWith('%PDF-1.4'), 'Expected PDF 1.4 header');
  assert.ok(pdf.text.includes('%%EOF'), 'Expected PDF EOF');
  assert.ok(pdf.stats.hatchLines > 0, 'Expected ISO 128 hatch lines in PDF');
  assert.ok(pdf.stats.visiblePaths > 0, 'Expected visible HLR paths in PDF');

  const dxf = exportDrawingDxf(sheet, { sheet: 'A3', titleBlock: { title: 'STEPPED SECTION TEST' } });
  const parsed = parseDxf(dxf.text);
  assert.ok(parsed.document.entities.length > 20, 'Expected substantial DXF entity count');
  const centerLines = parsed.document.entities.filter(e => e.layer === 'CENTER');
  assert.ok(centerLines.length > 0, 'Expected cutting-plane chain lines on CENTER DXF layer');

  const compiled = compileSectionViewCallouts(sheet.sectionCallouts, pdf.layout.views);
  assert.ok(compiled.lines.length >= 3, 'Expected chain + thick corner strokes');
  assert.equal(compiled.arrows.length, 2, 'Expected 2 viewing-direction arrows');
  assert.equal(compiled.labels.length, 2, 'Expected 2 section letter labels');
});

test('section-views.ts contains zero node:* imports or DOM globals', () => {
  const srcPath = path.resolve(process.cwd(), 'src/section-views.ts');
  const src = fs.readFileSync(srcPath, 'utf8');
  assert.ok(!src.includes('node:'), 'Library code must not import node:* modules');
  assert.ok(!/\b(window|document|HTMLElement)\b/.test(src), 'Library code must not reference DOM globals');
});

test('#5162: composeSectionDrawingSheet merges brokenOut in place & computeSheetLayout/renderPdfBytes support >6 views on composed A3 sheets', () => {
  const part = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-40, -30], max: [40, 30] },
      { id: 'bx', kind: 'extrude', sketch: 'sk', height: 30 },
      { id: 'ch', kind: 'chamfer', target: 'bx', distance: 10, edges: ['bx.side1|bx.top'] },
      { id: 'h1', kind: 'hole', target: 'ch', face: 'bx.top', center: [-18, -10], radius: 6, throughAll: true },
    ],
  }).outputs[0].brep;

  const topView = { toward: [0, 0, -1] as [number, number, number], up: [0, 1, 0] as [number, number, number] };
  const frontViewYPos = { toward: [0, 1, 0] as [number, number, number], up: [0, 0, 1] as [number, number, number] };
  const frontViewYNeg = { toward: [0, -1, 0] as [number, number, number], up: [0, 0, 1] as [number, number, number] };
  const four = projectFourViews([part]);

  // 1. Exact #5162 repro: 4 base + aux + stepped + aligned + brokenOut (non-matching basis -> 8 views) renders PDF cleanly!
  const aux = createAuxiliaryView([part], { parentViewId: 'front', parentView: frontViewYPos, label: 'A' });
  const stepped = createSteppedSectionView([part], {
    label: 'B',
    parentViewId: 'top',
    parentView: topView,
    path: [[-45, -10], [0, -10], [0, 12], [45, 12]],
  });
  const aligned = createAlignedSectionView([part], {
    label: 'C',
    parentViewId: 'top',
    parentView: topView,
    armA: [-42, -10],
    pivot: [0, 0],
    armB: [32, 26],
  });
  const brokenOutExtra = createBrokenOutSectionView([part], {
    view: frontViewYPos,
    boundaryPoints: [[-30, 5], [-5, 5], [-5, 25], [-30, 25]],
    depthMm: 15,
  });

  const sheet8 = composeSectionDrawingSheet(four, {
    auxiliary: [aux],
    stepped: [stepped],
    aligned: [aligned],
    brokenOut: [brokenOutExtra],
  });
  assert.equal(sheet8.projection.views.length, 8);
  const pdf8 = renderPdf(sheet8, { sheet: 'A3', titleBlock: { title: '8-VIEW COMPOSED SHEET' } });
  assert.equal(pdf8.layout.views.length, 8);
  assert.ok(pdf8.bytes.byteLength > 2000);
  // Verify non-overlapping view cells
  for (let i = 0; i < pdf8.layout.views.length; i++) {
    for (let j = i + 1; j < pdf8.layout.views.length; j++) {
      const a = pdf8.layout.views[i].cell;
      const b = pdf8.layout.views[j].cell;
      const overlapX = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      const overlapY = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
      assert.ok(overlapX <= 1e-6 || overlapY <= 1e-6, `Views ${i} and ${j} overlap`);
    }
  }

  // 2. Broken-out section matching base 'front' view basis (or parentViewId='front') replaces 'front' in place -> 7 views!
  const brokenOutMatchingBasis = createBrokenOutSectionView([part], {
    view: frontViewYNeg,
    boundaryPoints: [[-30, 5], [-5, 5], [-5, 25], [-30, 25]],
    depthMm: 15,
  });
  const sheet7 = composeSectionDrawingSheet(four, {
    auxiliary: [aux],
    stepped: [stepped],
    aligned: [aligned],
    brokenOut: [brokenOutMatchingBasis],
  });
  assert.equal(sheet7.projection.views.length, 7, 'brokenOut matching front basis must replace front in place');
  assert.ok(sheet7.projection.views.some(v => v.id === 'front'), 'preserved front view id');
  assert.ok(!sheet7.projection.views.some(v => v.id === 'broken-out'), 'no duplicate broken-out view cell');
  const boCallout = sheet7.sectionCallouts.find(c => c.kind === 'broken-out-boundary');
  assert.equal(boCallout?.viewId, 'front', 'broken-out callout remapped to replaced front view id');
  const pdf7 = renderPdf(sheet7, { sheet: 'A3' });
  assert.equal(pdf7.layout.views.length, 7);

  // 3. Explicit parentViewId also replaces in place even if view direction differs
  const brokenOutParentId = createBrokenOutSectionView([part], {
    parentViewId: 'front',
    view: frontViewYPos,
    boundaryPoints: [[-30, 5], [-5, 5], [-5, 25], [-30, 25]],
    depthMm: 15,
  });
  const sheetReplaced = composeSectionDrawingSheet(four, { brokenOut: [brokenOutParentId] });
  assert.equal(sheetReplaced.projection.views.length, 4);
  assert.equal(sheetReplaced.sectionCallouts[0]?.viewId, 'front');
});
