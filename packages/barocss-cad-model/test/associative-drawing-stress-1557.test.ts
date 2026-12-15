import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FLANGE_DRAWING_VARIANTS,
  buildFlangeDrawingStudioDoc,
  runAssociativeDrawingStressSuite,
} from '../src/app/associativeDrawingStress';
import { evaluateDoc } from '../src/engine/evaluate';
import { rectanglePart, withNode } from '../src/engine/doc';
import { drawingInputs } from '../src/chat/drawing';
import { autoDimensions } from '../src/drawing/auto';
import { defaultDrawing } from '../src/drawing/types';
import { issueContext } from '../src/drawing/issues';
import { textCorners } from '../src/drawing/text';

test('#1557 Associative 2D Drawing, Section A-A Hatching, GD&T FCF & ISO 128 DXF/SVG Parametric Stress Suite', () => {
  for (const v of FLANGE_DRAWING_VARIANTS) {
    const doc = buildFlangeDrawingStudioDoc(v);
    const evalRes = evaluateDoc(doc, 1, 8, false);
    assert.equal(evalRes.ok, true, `Flange variant ${v.rev} failed B-Rep eval`);
    if (evalRes.ok) {
      assert.ok(evalRes.bodies.length === 1 && (evalRes.bodies[0].volume ?? 0) > 0);
    }
  }

  const report = runAssociativeDrawingStressSuite();
  assert.equal(report.revisions.length, 5);
  assert.ok(report.associativeUpdateRate >= 0.98, `Associative update rate ${report.associativeUpdateRate}`);
  assert.equal(report.allSectionsHatched, true, `sec0=${JSON.stringify({ area: report.revisions[0].sectionAreaMM2, hatches: report.revisions[0].sectionHatchLineCount, iso: report.revisions[0].iso128DxfValid })}`);
  assert.equal(report.allIso128Compliant, true, `iso0=${report.revisions[0].iso128DxfValid}`);
  assert.equal(report.danglingNegativeDetected, true);
  assert.equal(report.qualified, true);

  // Confirm parametric 3D width/height changes reflected accurately in 2D dimensions & section area
  const revA = report.revisions[0];
  const revB = report.revisions[1];
  assert.ok(Math.abs(revA.measuredWidthMM - 110) < 0.05);
  assert.ok(Math.abs(revB.measuredWidthMM - 126) < 0.05);
  assert.ok(Math.abs(revB.measuredHeightMM - 30) < 0.05);
  assert.ok(revB.sectionAreaMM2 > revA.sectionAreaMM2);
});

test('#4192 patterned 4-hole bracket avoids duplicate Auto-Dim hole positions and clears Section A-A cutting arrows', () => {
  // NEMA-17 48×48×6 plate with center pilot bore + 4× symmetric M3.5 circular pattern about [24, 24]
  let doc = rectanglePart(48, 48, 6);
  doc = withNode(doc, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [24, 24], radius: 11.1 });
  doc = withNode(doc, { kind: 'hole', parent: { node: 2, side: 'solid' }, center: [8.5, 8.5], radius: 1.75, pattern: { count: 4, about: [24, 24] } });

  const baseSettings = defaultDrawing();
  const baseInput = drawingInputs(doc, baseSettings);
  assert.ok(typeof baseInput !== 'string', String(baseInput));
  const baseCtx = issueContext(baseInput);
  const auto = autoDimensions(baseCtx.views, baseCtx.layout, baseSettings, baseCtx.callout, [], [], baseCtx.locationOwner);
  // Patterned 4-hole square bolt circle deduplicates aligned X/Y coordinates: 6 unique hole positions (not 10)
  assert.equal(auto.report.added.holePositions, 6, `expected 6 unique hole positions, got ${auto.report.added.holePositions}`);

  // Activate Section A-A across the plate center and verify cutting-plane arrow/label avoids TOP left dimensions
  const withSection = {
    ...baseSettings,
    dimensions: auto.dimensions,
    sections: [{ id: 'A', view: 'front' as const, at: 24 }],
  };
  const secInput = drawingInputs(doc, withSection);
  assert.ok(typeof secInput !== 'string', String(secInput));
  const secCtx = issueContext(secInput);
  const cutGroup = secCtx.sheet.groups.find(g => g.role === 'section' && g.view === 'top');
  assert.ok(cutGroup, 'expected Section A-A cutting plane group on top view');
  const leftLabels = cutGroup.marks.filter((m): m is Extract<typeof m, { kind: 'text' }> => m.kind === 'text' && m.anchor === 'end');
  assert.equal(leftLabels.length, 1, 'expected left cutting-plane label A');
  const labelBox = (() => {
    const cs = textCorners(leftLabels[0].at, leftLabels[0].text, leftLabels[0].size, leftLabels[0].anchor, leftLabels[0].angle);
    return [Math.min(...cs.map(c => c[0])), Math.min(...cs.map(c => c[1])), Math.max(...cs.map(c => c[0])), Math.max(...cs.map(c => c[1]))] as const;
  })();
  const topDimTexts = secCtx.sheet.groups
    .filter(g => g.role === 'dimension' && g.view === 'top')
    .flatMap(g => g.marks.filter((m): m is Extract<typeof m, { kind: 'text' }> => m.kind === 'text'));
  for (const dt of topDimTexts) {
    const cs = textCorners(dt.at, dt.text, dt.size, dt.anchor, dt.angle);
    const bx0 = Math.min(...cs.map(c => c[0])), by0 = Math.min(...cs.map(c => c[1]));
    const bx1 = Math.max(...cs.map(c => c[0])), by1 = Math.max(...cs.map(c => c[1]));
    const overlaps = !(labelBox[2] < bx0 || bx1 < labelBox[0] || labelBox[3] < by0 || by1 < labelBox[1]);
    assert.equal(overlaps, false, `Section A-A label ${leftLabels[0].text} overlaps TOP dimension "${dt.text}"`);
  }
});
