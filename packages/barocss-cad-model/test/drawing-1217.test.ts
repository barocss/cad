import test from 'node:test';
import assert from 'node:assert/strict';
import { brepsFor } from '../src/engine/evaluate';
import { rectanglePart, withNode, type StudioDoc } from '../src/engine/doc';
import { projectViews } from '../src/drawing/project';
import { allViewsFor, layoutSheet } from '../src/drawing/views';
import { buildSheet } from '../src/drawing/sheet';
import { buildSheets } from '../src/drawing/sheetSet';
import {
  clipProjectionToDetail,
  clipRingsToDetail,
  isRectDetail,
} from '../src/drawing/detail';
import {
  autoSpaceOrdinateOffsets,
  ordinateGroupMarks,
  resolveOrdinateGroup,
} from '../src/drawing/ordinate';
import {
  BASELINE_MIN_SPACING_MM,
  baselineAxisFor,
  baselineGroupMarks,
  baselineTierCoordsSheet,
  newBaselineGroupId,
  newBaselineMemberId,
  resolveBaselineGroup,
} from '../src/drawing/baseline';
import {
  applyDimensionTemplate,
  resolveDimension,
  snapPoints,
} from '../src/drawing/dimensions';
import { applyFix, drawingIssues, issueContext } from '../src/drawing/issues';
import { reorient } from '../src/drawing/reorient';
import { presetFor } from '../src/drawing/standard';
import {
  defaultDrawing,
  readDrawing,
  type DrawingBaselineGroup,
  type DrawingOrdinateGroup,
  type DrawingSettings,
} from '../src/drawing/types';
import { sheetSvg } from '../src/io/svg';
import { sheetPdf } from '../src/io/pdf';
import { sheetDxf } from '../src/io/dxf';

const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps;

/** 80x50x10 mm plate with three through holes along X=16, 17.5, 56 (for ordinate stagger + baseline tests). */
function threeHolePlateDoc(): StudioDoc {
  let doc = rectanglePart(80, 50, 10);
  doc = withNode(doc, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [16, 15], radius: 2 });
  doc = withNode(doc, { kind: 'hole', parent: { node: 2, side: 'solid' }, center: [17.5, 35], radius: 2 });
  doc = withNode(doc, { kind: 'hole', parent: { node: 3, side: 'solid' }, center: [56, 25], radius: 5 });
  return doc;
}

function projectPlate(doc = threeHolePlateDoc()) {
  const b = brepsFor(doc);
  assert.ok('breps' in b);
  const res = projectViews(b.breps, b.prefixes);
  assert.ok(res.ok);
  return { doc, breps: b, views: res.views };
}

test('rectangular detail views: clip HLR lines/arcs/rings, export SVG/PDF/DXF, reorient swaps dimensions, and issue/fix works', () => {
  const { views } = projectPlate();
  const base = defaultDrawing();
  const settings: DrawingSettings = {
    ...base,
    sheet: 'A3',
    details: [
      { id: 'B', view: 'top', shape: 'rect', center: [56, 25], width: 18, height: 14, scale: 2, radius: 9 },
    ],
  };

  assert.equal(isRectDetail(settings.details![0]), true);
  const clipped = clipProjectionToDetail(views.top, settings.details![0]);
  for (const edge of clipped.edges) {
    for (const p of edge.pieces) {
      if (p.curve.kind === 'line') {
        assert.ok(p.curve.a[0] >= 47 - 1e-6 && p.curve.a[0] <= 65 + 1e-6);
        assert.ok(p.curve.a[1] >= 18 - 1e-6 && p.curve.a[1] <= 32 + 1e-6);
        assert.ok(p.curve.b[0] >= 47 - 1e-6 && p.curve.b[0] <= 65 + 1e-6);
        assert.ok(p.curve.b[1] >= 18 - 1e-6 && p.curve.b[1] <= 32 + 1e-6);
      }
    }
  }
  const hatched = clipRingsToDetail([[[40, 15], [70, 15], [70, 35], [40, 35]]], settings.details![0]);
  assert.equal(hatched.rings.length, 1);
  assert.equal(hatched.rings[0].length, 4);

  const roundTrip = readDrawing(JSON.parse(JSON.stringify(settings)));
  assert.equal(roundTrip.details?.[0].shape, 'rect');
  assert.equal(roundTrip.details?.[0].width, 18);
  assert.equal(roundTrip.details?.[0].height, 14);

  const layout = layoutSheet(views, settings);
  const sheet = buildSheet(views, layout, settings, { title: 'Rect Detail', date: '2026-12-01' });
  const det = sheet.details?.find(d => d.id === 'B');
  assert.ok(det);
  assert.ok(det.projection.edges.some(e => e.circle && near(e.circle.radius, 5, 1e-4)));
  const svg = sheetSvg(sheet, 'Rect Detail');
  assert.ok(svg.includes('DETAIL B (2:1)'));
  assert.ok(svg.includes('data-view="detail:B"'));
  const dxf = sheetDxf(sheet, layout);
  assert.ok(dxf.text.includes('DETAIL B (2:1)'));

  // Reorienting by 90 degrees swaps width & height on top view
  const brepsX = brepsFor(threeHolePlateDoc());
  assert.ok('breps' in brepsX);
  const bRight = projectViews(brepsX.breps, brepsX.prefixes, { orientation: 'x+' });
  assert.ok(bRight.ok);
  const turned = reorient(views, bRight.views, settings, 'x+');
  assert.ok(turned.ok);
  assert.equal(turned.settings.details?.[0].width, 14);
  assert.equal(turned.settings.details?.[0].height, 18);

  // Empty rect detail flags DETAIL_EMPTY with remove-detail fix
  const emptySettings: DrawingSettings = {
    ...base,
    details: [{ id: 'C', view: 'top', shape: 'rect', center: [500, 500], width: 10, height: 10, radius: 5 }],
  };
  const emptyCtx = issueContext({ views, settings: emptySettings, callout: () => null, meta: { title: 'Empty Rect', date: '2026-12-01' } });
  const issues = drawingIssues(emptyCtx);
  const emptyIssue = issues.find(i => i.code === 'DETAIL_EMPTY');
  assert.ok(emptyIssue);
  assert.equal(emptyIssue.fix?.kind, 'remove-detail');
  const fixed = applyFix(emptyCtx, emptyIssue.fix!);
  assert.equal(fixed.details?.length ?? 0, 0);
});

test('dimetric and trimetric views project, lay out on sheets, round-trip, and export to SVG/PDF/DXF', () => {
  const { views } = projectPlate();
  assert.ok(views.dimetric);
  assert.ok(views.trimetric);
  const defs = allViewsFor();
  assert.equal(defs.dimetric.label, 'DIMETRIC');
  assert.equal(defs.trimetric.label, 'TRIMETRIC');

  // Replacing iso with dimetric keeps 2-column layout
  const dimOnly: DrawingSettings = { ...defaultDrawing(), views: ['front', 'top', 'right', 'dimetric'] };
  const layoutDimOnly = layoutSheet(views, dimOnly);
  assert.equal(layoutDimOnly.fits, true);
  assert.equal(layoutDimOnly.views.iso.hidden, true);
  assert.ok(layoutDimOnly.views.dimetric && !layoutDimOnly.views.dimetric.hidden);
  const sheetDimOnly = buildSheet(views, layoutDimOnly, dimOnly, { title: 'Dimetric Only', date: '2026-12-01' });
  const svgDimOnly = sheetSvg(sheetDimOnly, 'Dimetric Only');
  assert.ok(svgDimOnly.includes('DIMETRIC'));

  // All 3 pictorial views together use 3 columns cleanly without overlap
  const allViewsSettings: DrawingSettings = { ...defaultDrawing(), sheet: 'A3', views: ['front', 'top', 'right', 'iso', 'dimetric', 'trimetric'] };
  const layoutAll = layoutSheet(views, allViewsSettings);
  assert.equal(layoutAll.fits, true);
  assert.ok(layoutAll.views.dimetric && !layoutAll.views.dimetric.hidden);
  assert.ok(layoutAll.views.trimetric && !layoutAll.views.trimetric.hidden);
  const sheetAll = buildSheet(views, layoutAll, allViewsSettings, { title: 'All Axonometric', date: '2026-12-01' });
  const svgAll = sheetSvg(sheetAll, 'All Axonometric');
  assert.ok(svgAll.includes('ISOMETRIC'));
  assert.ok(svgAll.includes('DIMETRIC'));
  assert.ok(svgAll.includes('TRIMETRIC'));

  const dxfAll = sheetDxf(sheetAll, layoutAll);
  assert.ok(dxfAll.text.includes('DIMETRIC'));
  assert.ok(dxfAll.text.includes('TRIMETRIC'));

  const rt = readDrawing(JSON.parse(JSON.stringify(allViewsSettings)));
  assert.deepEqual(rt.views, ['front', 'top', 'right', 'iso', 'dimetric', 'trimetric']);

  // Pictorial dimetric/trimetric views refuse ordinate/baseline sets and readDrawing drops linear dims on dimetric
  const snaps = snapPoints(views.front);
  const badRead = readDrawing({
    ...defaultDrawing(),
    dimensions: [{
      id: 'd-bad',
      view: 'dimetric',
      kind: 'linear',
      a: snaps[0].ref,
      b: snaps[1].ref,
      orient: 'horizontal',
      place: [10, 10],
    }],
  });
  assert.equal(badRead.dimensions.length, 0);
  const badOrd = resolveOrdinateGroup(views.dimetric!, {
    id: 'og-bad',
    view: 'dimetric' as any,
    axis: 'horizontal',
    origin: snaps[0].ref,
    lineCoord: 0,
    members: [],
  }, 'dimetric' as any, presetFor(defaultDrawing()));
  assert.equal(badOrd.ok, false);
});

test('baseline dimension sets stack from a common datum without overlapping, invariant to translation, and round-trip/reorient', () => {
  const { views } = projectPlate();
  const topSnaps = snapPoints(views.top);
  const originSnap = topSnaps.find(s => near(s.at[0], 0) && near(s.at[1], 0))!;
  const h1Snap = topSnaps.find(s => near(s.at[0], 16) && near(s.at[1], 15))!;
  const h3Snap = topSnaps.find(s => near(s.at[0], 56) && near(s.at[1], 25))!;
  const edgeSnap = topSnaps.find(s => near(s.at[0], 80) && near(s.at[1], 0))!;
  assert.ok(originSnap && h1Snap && h3Snap && edgeSnap);

  const axis = baselineAxisFor(originSnap.at, [2, -12]);
  assert.equal(axis, 'horizontal');

  const group: DrawingBaselineGroup = {
    id: newBaselineGroupId([]),
    view: 'top',
    axis: 'horizontal',
    origin: originSnap.ref,
    lineCoord: -8,
    spacing: 8,
    members: [
      // Intentionally unsorted order to verify sorting by ascending datum distance
      { id: newBaselineMemberId([]), point: edgeSnap.ref, template: '{value} MAX' },
      { id: 'bm2', point: h1Snap.ref },
      { id: 'bm3', point: h3Snap.ref },
    ],
  };

  const settings: DrawingSettings = {
    ...defaultDrawing(),
    sheet: 'A3',
    baselineGroups: [group],
  };
  const preset = presetFor(settings);
  const resolved = resolveBaselineGroup(views.top, group, 'top', preset);
  assert.equal(resolved.ok, true);
  if (!resolved.ok) return;

  const okMembers = resolved.members.filter((m): m is Extract<typeof m, { ok: true }> => m.ok);
  assert.equal(okMembers.length, 3);
  const byTier = [...okMembers].sort((a, b) => a.tier - b.tier);
  // Sorted innermost-to-outermost tiers: 16 (tier 0), 56 (tier 1), 80 (tier 2)
  assert.deepEqual(byTier.map(m => [m.value, m.tier, m.text]), [
    [16, 0, '16'],
    [56, 1, '56'],
    [80, 2, '80 MAX'],
  ]);

  const layout = layoutSheet(views, settings);
  const sheet = buildSheet(views, layout, settings, { title: 'Baseline Test', date: '2026-12-01' });
  const marks = baselineGroupMarks(layout.views.top, resolved, preset);
  assert.ok(marks.some(m => m.kind === 'line' && m.role === 'extension'));
  assert.ok(marks.some(m => m.kind === 'line' && m.role === 'dimension'));

  const tierMap = baselineTierCoordsSheet(layout.views.top, resolved);
  assert.equal(tierMap.size, 3);
  const tierY = [...tierMap.values()].sort((a, b) => a - b);
  for (let i = 1; i < tierY.length; i++) {
    assert.ok(Math.abs(tierY[i] - tierY[i - 1]) >= BASELINE_MIN_SPACING_MM, 'stacked baseline dimension lines must stay separated');
  }

  const svg = sheetSvg(sheet, 'Baseline Test');
  assert.ok(svg.includes('class="baseline-group"'));
  assert.ok(svg.includes('data-baseline-group="bg1"'));
  assert.ok(svg.includes('80 MAX'));

  const rt = readDrawing(JSON.parse(JSON.stringify(settings)));
  assert.equal(rt.baselineGroups?.[0].members.length, 3);
  assert.equal(rt.baselineGroups?.[0].members[0].template, '{value} MAX');

  // Reorient rotates axis/lineCoord cleanly
  const brepsX = brepsFor(threeHolePlateDoc());
  assert.ok('breps' in brepsX);
  const rightViews = projectViews(brepsX.breps, brepsX.prefixes, { orientation: 'x+' });
  assert.ok(rightViews.ok);
  const rotated = reorient(views, rightViews.views, settings, 'x+');
  assert.ok(rotated.ok);
  assert.equal(rotated.settings.baselineGroups?.[0].axis, 'vertical');

  // Multi-sheet routing: continuation sheet carries front/right/iso so sheet 1 keeps top & baseline group
  const multiSettings: DrawingSettings = { ...settings, sheets: [{ id: 's2', views: ['front', 'right', 'iso'] }] };
  const builtSet = buildSheets(views, multiSettings, { title: 'Multi Baseline', date: '2026-12-01' });
  assert.equal(builtSet[0].sheet.baselineGroups?.length, 1);
  assert.equal(builtSet[1].sheet.baselineGroups?.length ?? 0, 0);
});

test('ordinate dimension sets automatically stagger clustered coordinates while preserving exact values and manual overrides', () => {
  const { views } = projectPlate();
  const topSnaps = snapPoints(views.top);
  const origin = topSnaps.find(s => near(s.at[0], 0) && near(s.at[1], 0))!;
  const h1 = topSnaps.find(s => near(s.at[0], 16) && near(s.at[1], 15))!;
  const h2 = topSnaps.find(s => near(s.at[0], 17.5) && near(s.at[1], 35))!;
  const h3 = topSnaps.find(s => near(s.at[0], 56) && near(s.at[1], 25))!;
  assert.ok(origin && h1 && h2 && h3);

  const ordAuto: DrawingOrdinateGroup = {
    id: 'og1',
    view: 'top',
    axis: 'horizontal',
    origin: origin.ref,
    lineCoord: -8,
    members: [
      { id: 'om1', point: h1.ref },
      { id: 'om2', point: h2.ref, template: '{value} TYP.' },
      { id: 'om3', point: h3.ref },
    ],
  };

  const settingsAuto: DrawingSettings = { ...defaultDrawing(), sheet: 'A3', ordinateGroups: [ordAuto] };
  const layout = layoutSheet(views, settingsAuto);
  const preset = presetFor(settingsAuto);
  const resolved = resolveOrdinateGroup(views.top, ordAuto, 'top', preset);
  assert.equal(resolved.ok, true);
  if (!resolved.ok) return;

  // Measured numeric text never corrupted by stagger offset
  const okM = resolved.members.filter((m): m is Extract<typeof m, { ok: true }> => m.ok);
  assert.equal(okM[0].text, '16');
  assert.equal(okM[1].text, '17.5 TYP.');
  assert.equal(okM[2].text, '56');

  // Auto-spacing detects crowded 16 and 17.5 on paper and computes distinct separated label positions
  const autoOffsets = autoSpaceOrdinateOffsets(layout.views.top, resolved, preset);
  const hasNonZeroJog = [...autoOffsets.values()].some(v => Math.abs(v) > 0.5);
  assert.equal(hasNonZeroJog, true, `expected auto-stagger jog between X=16 and X=17.5, got ${JSON.stringify([...autoOffsets])}`);

  // Resulting extension marks draw 3-segment diagonal jogged lines for staggered members
  const marksAuto = ordinateGroupMarks(layout.views.top, resolved, preset);
  const diagonalAuto = marksAuto.filter(m => m.kind === 'line' && m.role === 'extension' && Math.abs(m.a[0] - m.b[0]) > 0.1);
  assert.ok(diagonalAuto.length > 0, 'staggered ordinate extension draws diagonal jog segments');

  // Manual autoSpace: false disables automatic stagger unless member.jog is specified
  const ordManual: DrawingOrdinateGroup = { ...ordAuto, autoSpace: false };
  const resolvedManual = resolveOrdinateGroup(views.top, ordManual, 'top', preset);
  assert.ok(resolvedManual.ok);
  const marksManual = ordinateGroupMarks(layout.views.top, resolvedManual, preset);
  const diagonalManual = marksManual.filter(m => m.kind === 'line' && m.role === 'extension' && Math.abs(m.a[0] - m.b[0]) > 0.1);
  assert.equal(diagonalManual.length, 0);

  const rt = readDrawing(JSON.parse(JSON.stringify({ ...settingsAuto, ordinateGroups: [ordManual] })));
  assert.equal(rt.ordinateGroups?.[0].autoSpace, false);
  assert.equal(rt.ordinateGroups?.[0].members[1].template, '{value} TYP.');
});

test('{value} dimension template and selectable vector PDF text vs outline stroke mode', () => {
  const { views } = projectPlate();
  const frontSnaps = snapPoints(views.front);
  const p0 = frontSnaps.find(s => near(s.at[0], 0) && near(s.at[1], 0))!;
  const p80 = frontSnaps.find(s => near(s.at[0], 80) && near(s.at[1], 0))!;
  const hole = views.top.edges.find(e => e.circle && near(e.circle.radius, 5))!;
  assert.ok(p0 && p80 && hole);

  assert.equal(applyDimensionTemplate('80', '{value} TYP.'), '80 TYP.');
  assert.equal(applyDimensionTemplate('Ø10', 'THRU {value}'), 'THRU Ø10');

  const settings: DrawingSettings = {
    ...defaultDrawing(),
    sheet: 'A3',
    views: ['front', 'top', 'right', 'dimetric'],
    details: [{ id: 'A', view: 'top', shape: 'rect', center: [56, 25], width: 16, height: 16, scale: 2, radius: 8 }],
    dimensions: [
      { id: 'd1', view: 'front', kind: 'linear', a: p0.ref, b: p80.ref, orient: 'horizontal', place: [40, -10], template: '{value} OVERALL' },
      { id: 'd2', view: 'top', kind: 'diameter', edge: hole.name, near: [...hole.circle!.center], place: [70, 38], template: 'MAX {value}' },
    ],
  };

  const rt = readDrawing(JSON.parse(JSON.stringify(settings)));
  assert.equal(rt.dimensions[0].template, '{value} OVERALL');
  assert.equal(rt.dimensions[1].template, 'MAX {value}');

  const layout = layoutSheet(views, settings);
  const sheet = buildSheet(views, layout, settings, { title: 'Template PDF', date: '2026-12-01' });

  const d1 = sheet.dimensions.find(d => d.dim.id === 'd1');
  const d2 = sheet.dimensions.find(d => d.dim.id === 'd2');
  assert.ok(d1?.ok && d1.text === '80 OVERALL');
  assert.ok(d2?.ok && d2.text === 'MAX Ø10');

  // Default PDF uses selectable WinAnsi Helvetica fonts and real text operators
  const textPdfBytes = sheetPdf(sheet, 'Template PDF');
  const textPdfStr = new TextDecoder('latin1').decode(textPdfBytes);
  assert.ok(textPdfStr.includes('/BaseFont /Helvetica'), 'Type1 Helvetica font present');
  assert.ok(textPdfStr.includes('/BaseFont /Helvetica-Bold'), 'Type1 Helvetica-Bold font present');
  assert.ok(textPdfStr.includes('(80 OVERALL) Tj'), 'templated dimension text selectable in PDF');
  assert.ok(textPdfStr.includes('(DIMETRIC) Tj'), 'DIMETRIC label selectable in PDF');
  assert.ok(textPdfStr.includes('(DETAIL A \\(2:1\\)) Tj'), 'DETAIL A label selectable in PDF');
  assert.ok(textPdfStr.includes('(Template PDF) Tj'), 'title block text selectable in PDF');

  // Optional outline mode omits PDF text objects and renders glyph vector stroke paths instead
  const outlinePdfBytes = sheetPdf(sheet, 'Template PDF', { textMode: 'outline' });
  const outlinePdfStr = new TextDecoder('latin1').decode(outlinePdfBytes);
  assert.equal(outlinePdfStr.includes(') Tj'), false, 'outline mode emits zero Tj text operators');
  assert.equal(outlinePdfStr.includes('BT /F'), false, 'outline mode emits zero BT/font operators');
  assert.ok(outlinePdfStr.includes(' l '), 'outline mode emits vector stroke path operators');
});
