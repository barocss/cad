import assert from 'node:assert/strict';
import test from 'node:test';
import {
  extrudeProfileWithHoles,
  projectBrepHiddenLines,
} from '@barocss/cad';
import { parseDxf } from '@barocss/cad/io';
import {
  composeSectionDrawingSheet,
  createSteppedSectionView,
  exportDrawingDxf,
  generateSectionHatchSegments,
  renderDrawingSheetSvg,
  renderPdf,
  VIEWS,
} from '../src/index.js';

function makeHollowTube40x40x20() {
  return extrudeProfileWithHoles({
    id: 'hollow-tube-40x40x20',
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [40, 0] },
      { kind: 'line', start: [40, 40] },
      { kind: 'line', start: [0, 40] },
    ],
    holes: [
      [
        { kind: 'line', start: [8, 8] },
        { kind: 'line', start: [8, 32] },
        { kind: 'line', start: [32, 32] },
        { kind: 'line', start: [32, 8] },
      ],
    ],
    from: 0,
    height: 20,
  });
}

function makeSolidBlock40x40x20() {
  return extrudeProfileWithHoles({
    id: 'solid-block-40x40x20',
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [40, 0] },
      { kind: 'line', start: [40, 40] },
      { kind: 'line', start: [0, 40] },
    ],
    from: 0,
    height: 20,
  });
}

function totalHatchLength(hatches: readonly { readonly loops: readonly (readonly (readonly [number, number])[])[]; readonly holes?: readonly (readonly (readonly [number, number])[])[] }[]): number {
  let total = 0;
  for (const h of hatches) {
    const allLoops = [...h.loops, ...(h.holes ?? [])];
    const segs = generateSectionHatchSegments(allLoops, { angleDeg: 45, spacingMm: 2 });
    for (const s of segs) {
      total += Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]);
    }
  }
  return total;
}

test('#4992 sv_extractCutPlaneHatches does not duplicate inner hole loops across DXF, SVG, and PDF', () => {
  const hollow = makeHollowTube40x40x20();
  const solid = makeSolidBlock40x40x20();

  const hollowSection = createSteppedSectionView([hollow], {
    label: 'A',
    parentViewId: 'front',
    parentView: VIEWS.front,
    path: [
      [-5, 10],
      [45, 10],
    ],
    material: 'steel',
    angleDeg: 45,
    spacingMm: 2,
  });

  const solidSection = createSteppedSectionView([solid], {
    label: 'A',
    parentViewId: 'front',
    parentView: VIEWS.front,
    path: [
      [-5, 10],
      [45, 10],
    ],
    material: 'steel',
    angleDeg: 45,
    spacingMm: 2,
  });

  // Cut plane hatch must put only outer loops in `loops` and inner holes in `holes`.
  assert.equal(hollowSection.hatches.length, 1, 'Expected 1 cut-plane hatch for hollow tube');
  assert.equal(hollowSection.hatches[0].loops.length, 1, 'Expected 1 outer loop in hatch.loops');
  assert.equal(hollowSection.hatches[0].holes?.length, 1, 'Expected 1 inner hole loop in hatch.holes');

  // DXF HATCH entity must have 2 loops (1 outer + 1 hole), NOT 3 (duplicated hole).
  const frontProj = projectBrepHiddenLines([hollow], VIEWS.front);
  const hollowSheet = composeSectionDrawingSheet(
    { views: [{ id: 'front', projection: frontProj }], diagnostics: [] },
    { stepped: [hollowSection] },
  );
  const dxf = exportDrawingDxf(hollowSheet, { sheet: 'A3', titleBlock: { title: 'HOLLOW TUBE SECTION' } });
  const parsed = parseDxf(dxf.text);
  const dxfHatches = parsed.document.entities.filter(e => e.type === 'hatch' && e.layer === 'SECTION_HATCH');
  assert.equal(dxfHatches.length, 1, 'Expected 1 DXF HATCH entity on SECTION_HATCH layer');
  assert.equal(dxfHatches[0].loops.length, 2, 'Expected 2 DXF hatch loops (1 outer + 1 hole), not 3');

  // Even-odd parity hatch segment length for hollow tube (40^2 - 24^2 = 1024 mm^2) must match ~0.64x solid (1600 mm^2).
  const hollowLen = totalHatchLength(hollowSection.hatches);
  const solidLen = totalHatchLength(solidSection.hatches);
  assert.ok(solidLen > 0, 'Expected positive hatch length for solid block');
  assert.ok(hollowLen < solidLen, `Expected hollow hatch length (${hollowLen}) < solid (${solidLen})`);
  const ratio = hollowLen / solidLen;
  const expectedAreaRatio = (40 * 40 - 24 * 24) / (40 * 40); // 1024 / 1600 = 0.64
  assert.ok(
    Math.abs(ratio - expectedAreaRatio) < 0.05,
    `Expected hollow/solid hatch length ratio ~${expectedAreaRatio.toFixed(3)}, got ${ratio.toFixed(3)}`,
  );

  // Smoke-check SVG & PDF rendering on the hollow section sheet.
  const svg = renderDrawingSheetSvg(hollowSheet, { sheet: 'A3', titleBlock: { title: 'HOLLOW TUBE SECTION' } });
  assert.ok(svg.includes('<svg'), 'Expected valid SVG');
  const pdf = renderPdf(hollowSheet, { sheet: 'A3', titleBlock: { title: 'HOLLOW TUBE SECTION' } });
  assert.ok(pdf.stats.hatchLines > 0, 'Expected clipped hatch lines in PDF');
});
