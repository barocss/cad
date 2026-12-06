import test from 'node:test';
import assert from 'node:assert/strict';
import { brepsFor } from '../src/engine/evaluate';
import { rectanglePart, withNode, type StudioDoc } from '../src/engine/doc';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { projectViews } from '../src/drawing/project';
import { layoutSheet } from '../src/drawing/views';
import { buildSheet, type Mark } from '../src/drawing/sheet';
import {
  previewDrawingBreakInterval,
  suggestBreak,
} from '../src/drawing/breaks';
import {
  applyFeatureSafeBreakProposal,
  breakPreviewBandsOnSheet,
  proposeFeatureSafeBreak,
} from '../src/drawing/breakPreview';
import { defaultDrawing, type DrawingSettings, type DrawingViews } from '../src/drawing/types';
import { sheetSvg } from '../src/io/svg';
import { sheetDxf } from '../src/io/dxf';

const META = { title: 'Long Bar 500x40x20', date: '2026-12-06' };
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps;

function threeHoleBarDoc(): StudioDoc {
  // Exact #783 / #1670 fixture: 500 × 40 × 20 mm stock with through Ø16 holes at (40,20), (250,20), (460,20).
  let doc = rectanglePart(500, 40, 20);
  doc = withNode(doc, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [40, 20], radius: 8 });
  doc = withNode(doc, { kind: 'hole', parent: { node: 2, side: 'solid' }, center: [250, 20], radius: 8 });
  doc = withNode(doc, { kind: 'hole', parent: { node: 3, side: 'solid' }, center: [460, 20], radius: 8 });
  return doc;
}

function denseHolesBarDoc(): StudioDoc {
  // Negative control: Ø24 holes spaced every 42 mm along X=40..460 leave no usable clear break span.
  let doc = rectanglePart(500, 40, 20);
  let parentNode = 1;
  for (let x = 40; x <= 460; x += 42) {
    doc = withNode(doc, { kind: 'hole', parent: { node: parentNode, side: 'solid' }, center: [x, 20], radius: 12 });
    parentNode++;
  }
  return doc;
}

function viewsOf(doc: StudioDoc): DrawingViews {
  const b = brepsFor(doc);
  assert.ok('breps' in b, JSON.stringify(b));
  const r = projectViews(b.breps, b.prefixes);
  assert.ok(r.ok, JSON.stringify(!r.ok && r.error));
  return r.views;
}

function settingsWithOverall500Dim(views: DrawingViews): DrawingSettings {
  const topEdge = views.front.edges.find(
    e => e.kind === 'line' && e.ends && near(e.ends[0][2], 20) && near(e.ends[1][2], 20)
      && near(Math.abs(e.ends[0][0] - e.ends[1][0]), 500),
  );
  assert.ok(topEdge, 'expected Front view top 500 mm edge');
  return {
    ...defaultDrawing(),
    sheet: 'A3',
    scale: 0.5,
    views: ['front', 'top', 'right'],
    hiddenLines: true,
    dimensions: [{
      id: 'd-overall-500',
      view: 'front',
      kind: 'linear',
      a: { edge: topEdge.name, at: 'end', near: [0, 0, 20] },
      b: { edge: topEdge.name, at: 'end', near: [500, 0, 20] },
      orient: 'horizontal',
      place: [250, 42],
    }],
  };
}

test('#1670 previewDrawingBreakInterval normalizes/unions protected intervals and is permutation-invariant', () => {
  const leftHole = { from: 172, to: 188, source: 'hole-180' };
  const rightHole = { from: 292, to: 308, source: 'hole-300' };
  const reversedOverlap = { from: 186, to: 175, source: 'hole-180-dup' };

  const a = previewDrawingBreakInterval({
    axis: 'x',
    from: 80,
    to: 420,
    protectedIntervals: [leftHole, rightHole],
    marginMM: 2,
    minLengthMM: 10,
  });
  const b = previewDrawingBreakInterval({
    axis: 'x',
    from: 80,
    to: 420,
    protectedIntervals: [rightHole, leftHole],
    marginMM: 2,
    minLengthMM: 10,
  });
  const c = previewDrawingBreakInterval({
    axis: 'x',
    from: 80,
    to: 420,
    protectedIntervals: [rightHole, reversedOverlap, leftHole],
    marginMM: 2,
    minLengthMM: 10,
  });

  assert.equal(a.valid, true);
  assert.deepEqual(a.break, { axis: 'x', from: 310, to: 420 });
  assert.deepEqual(b.break, a.break, 'reordered inputs must pick identical interval [310, 420]');
  assert.deepEqual(c.break, a.break, 'overlapping reversed duplicates must union identically');
  assert.deepEqual(a.normalizedProtected, [{ from: 170, to: 190 }, { from: 290, to: 310 }]);
});

test('#1670 zero-margin boundary precision never overruns protected range (100.0006 mm and exact 100 mm control)', () => {
  // Full internal precision: exact 100.0006 with zero overrun
  const exact = previewDrawingBreakInterval({
    axis: 'x',
    from: 0,
    to: 200,
    protectedIntervals: [{ from: 100.0006, to: 200 }],
    marginMM: 0,
    minLengthMM: 10,
  });
  assert.equal(exact.valid, true);
  assert.ok(exact.break && exact.break.to <= 100.0006, `got ${exact.break?.to}`);
  assert.equal(exact.break.to, 100.0006);

  // With 0.001 mm rounding step: MUST round INWARD to 100.000 (never outward to 100.001)
  const rounded = previewDrawingBreakInterval({
    axis: 'x',
    from: 0,
    to: 200,
    protectedIntervals: [{ from: 100.0006, to: 200 }],
    marginMM: 0,
    minLengthMM: 10,
    roundStepMM: 0.001,
  });
  assert.equal(rounded.valid, true);
  assert.ok(rounded.break && rounded.break.to <= 100.0006, `rounded end ${rounded.break?.to} overran 100.0006`);
  assert.equal(rounded.break.to, 100);

  // Aligned 100 mm control stays exact
  const aligned = previewDrawingBreakInterval({
    axis: 'x',
    from: 0,
    to: 200,
    protectedIntervals: [{ from: 100, to: 200 }],
    marginMM: 0,
    minLengthMM: 10,
    roundStepMM: 0.001,
  });
  assert.equal(aligned.valid, true);
  assert.deepEqual(aligned.break, { axis: 'x', from: 0, to: 100 });
});

test('#1670 / #783 500×40×20 three-hole bar: safe break preserves all 3 Ø16 holes and 500 mm dimension in SVG, DXF, and .bcad round-trip', async () => {
  const doc = threeHoleBarDoc();
  const views = viewsOf(doc);
  const baseSettings = settingsWithOverall500Dim(views);
  const beforeJson = JSON.stringify(baseSettings);

  // Manual default Add break (middle third) remains unchanged for backward compatibility
  assert.deepEqual(suggestBreak(views as never), { axis: 'x', from: 167, to: 333 });

  // Feature-safe break preview is read-only and considers Front + Top (Right looks along X)
  const proposal = proposeFeatureSafeBreak(views, baseSettings, { revision: 'rev-1' });
  assert.equal(JSON.stringify(baseSettings), beforeJson, 'preview must not mutate settings');
  assert.equal(proposal.valid, true, proposal.reason);
  assert.ok(proposal.break);
  assert.equal(proposal.break.axis, 'x');
  assert.deepEqual(proposal.viewsConsidered, ['front', 'top']);
  // Must stay strictly clear of X=40 hole ([32, 48]), X=250 hole ([242, 258]), and X=460 hole ([452, 468])
  const clearOf = (lo: number, hi: number) => proposal.break!.to <= lo || proposal.break!.from >= hi;
  assert.ok(clearOf(32, 48), `cut ${proposal.break.from}..${proposal.break.to} hit hole X=40`);
  assert.ok(clearOf(242, 258), `cut ${proposal.break.from}..${proposal.break.to} hit hole X=250`);
  assert.ok(clearOf(452, 468), `cut ${proposal.break.from}..${proposal.break.to} hit hole X=460`);

  // Sheet preview bands cover Front and Top on the unchanged layout
  const baseLayout = layoutSheet(views, baseSettings);
  const bands = breakPreviewBandsOnSheet(views, baseLayout, proposal);
  assert.deepEqual(bands.map(b => b.view), ['front', 'top']);

  // Stale revision apply is explicitly refused with zero mutation
  const stale = applyFeatureSafeBreakProposal(baseSettings, proposal, 'rev-2');
  assert.equal(stale.ok, false);
  assert.match(stale.reason, /revision/i);

  // Valid apply returns new settings with the safe break
  const applied = applyFeatureSafeBreakProposal(baseSettings, proposal, 'rev-1');
  assert.equal(applied.ok, true);
  if (!applied.ok) return;
  assert.equal(JSON.stringify(baseSettings), beforeJson, 'baseSettings remains untouched (Undoable)');
  assert.deepEqual(applied.settings.breaks, [proposal.break]);

  // Independent sheet / SVG / DXF verification after Apply vs default middle-third break
  const safeLayout = layoutSheet(views, applied.settings);
  const safeSheet = buildSheet(views, safeLayout, applied.settings, META);
  const safeTopGroup = safeSheet.groups.find(g => g.role === 'view' && g.view === 'top')!;
  const safeHoleArcs = safeTopGroup.marks.filter(
    (m): m is Extract<Mark, { kind: 'arc' }> => m.kind === 'arc' && m.pen === 'visible' && near(Math.hypot(m.u[0], m.u[1]), 4, 0.05),
  );
  // 3 complete Ø16 holes (each split into 2 half-arcs or 1 full arc): distinct centers at 3 X positions
  const uniqueCenters = [...new Set(safeHoleArcs.map(a => Math.round(a.center[0] * 10) / 10))];
  assert.equal(uniqueCenters.length, 3, `expected all 3 Ø16 hole centers in Top view, got ${JSON.stringify(uniqueCenters)}`);

  // Compare against default middle-third (167..333) which loses the middle X=250 hole
  const defaultSettings: DrawingSettings = { ...baseSettings, breaks: [{ axis: 'x', from: 167, to: 333 }] };
  const defaultLayout = layoutSheet(views, defaultSettings);
  const defaultSheet = buildSheet(views, defaultLayout, defaultSettings, META);
  const defaultTopGroup = defaultSheet.groups.find(g => g.role === 'view' && g.view === 'top')!;
  const defaultHoleArcs = defaultTopGroup.marks.filter(
    (m): m is Extract<Mark, { kind: 'arc' }> => m.kind === 'arc' && m.pen === 'visible' && near(Math.hypot(m.u[0], m.u[1]), 4, 0.05),
  );
  const defaultCenters = [...new Set(defaultHoleArcs.map(a => Math.round(a.center[0] * 10) / 10))];
  assert.equal(defaultCenters.length, 2, 'baseline middle-third break hides the middle hole');

  // Overall 500 mm dimension still reads 500 while paper width shrinks and Right stays 20 mm
  const overallDim = safeSheet.dimensions.find(d => d.dim.id === 'd-overall-500')!;
  assert.ok(overallDim.ok && near(overallDim.value, 500) && overallDim.text === '500');
  const wholeW = baseLayout.views.front.box[2] - baseLayout.views.front.box[0];
  const brokenW = safeLayout.views.front.box[2] - safeLayout.views.front.box[0];
  const rightW = safeLayout.views.right.box[2] - safeLayout.views.right.box[0];
  assert.ok(near(wholeW, 250, 0.1));
  assert.ok(brokenW < 180 && brokenW > 120, `expected shortened front view width, got ${brokenW}`);
  assert.ok(near(rightW, 20, 0.1), `expected unchanged right view width 20 mm, got ${rightW}`);

  // Independent SVG & DXF output checks
  const svg = sheetSvg(safeSheet, META.title);
  assert.ok(svg.includes('>500<'), 'SVG must retain 500 mm overall dimension text');
  const dxf = sheetDxf(safeSheet, safeLayout);
  const dxfText = new TextDecoder().decode(dxf.bytes);
  assert.ok(dxfText.includes('\n500\n') || dxfText.includes('500'), 'DXF must retain 500 mm dimension');
  const dxfArcOrCircleCount = (dxfText.match(/\n(?:ARC|CIRCLE)\n/g) ?? []).length;
  assert.ok(dxfArcOrCircleCount >= 6, `expected >= 6 hole half-arcs/circles in DXF for 3 Ø16 holes, got ${dxfArcOrCircleCount}`);

  // Native .bcad Save / fresh Open round-trip preserves the safe break and 500 mm dimension
  const savedDoc: StudioDoc = { ...doc, drawing: applied.settings };
  const encoded = encodeStudioFile(savedDoc);
  const reopened = await readStudioFile(encoded);
  assert.ok('doc' in reopened, 'error' in reopened ? reopened.error : '');
  if (!('doc' in reopened)) return;
  assert.deepEqual(reopened.doc.drawing?.breaks, [proposal.break]);
  assert.equal(reopened.doc.drawing?.dimensions?.length, 1);

  // Overlapping existing break is refused
  const overlap = applyFeatureSafeBreakProposal(applied.settings, proposal, 'rev-1');
  assert.equal(overlap.ok, false);
  assert.match(overlap.reason, /overlaps/i);
});

test('#1670 refuses when closely spaced features leave no usable break interval', () => {
  const denseDoc = denseHolesBarDoc();
  const views = viewsOf(denseDoc);
  const settings = settingsWithOverall500Dim(views);

  const proposal = proposeFeatureSafeBreak(views, settings, { revision: 'rev-dense' });
  assert.equal(proposal.valid, false);
  assert.equal(proposal.break, null);
  assert.ok(proposal.reason && proposal.reason.length > 0);

  const applied = applyFeatureSafeBreakProposal(settings, proposal, 'rev-dense');
  assert.equal(applied.ok, false);
});
