import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createFlow } from './flow-helper.mjs';

const pins = [
  'apps/cad-studio/test/qualify-818-sections-views-annotations-browser.mjs',
  'apps/cad-studio/src/ui/drawing/DatumTargetsEditor.tsx',
  'apps/cad-studio/src/ui/DrawingWorkspace.tsx',
  'apps/cad-studio/src/viewport/sectionView.ts',
];

const oracleSource = String.raw`
import json
import re
import sys

payload = json.load(sys.stdin)
before_doc = payload['beforeDoc']
after_doc = payload['afterOpenDoc']
before_ann = payload['beforeAnnotations']
after_ann = payload['afterAnnotations']
svg1_before = payload['svg1Before']
svg1_after = payload['svg1After']
svg2_before = payload['svg2Before']
svg2_after = payload['svg2After']
dxf_before = payload['dxfBefore']
dxf_after = payload['dxfAfter']

# 1. Geometry comparison: nodes, parameters, view placement boxes, section cuts, detail crop
assert before_doc['parameters'] == after_doc['parameters'], 'Parameters differ after fresh Open'
assert before_doc['nodes'] == after_doc['nodes'], 'Geometry nodes differ after fresh Open'
before_drawing = before_doc['drawing']
after_drawing = after_doc['drawing']
assert before_drawing['views'] == after_drawing['views'], 'Drawing view list differs after fresh Open'
assert before_drawing.get('sections') == after_drawing.get('sections'), 'Sections differ after fresh Open'
assert before_drawing.get('details') == after_drawing.get('details'), 'Details differ after fresh Open'

def extract_svg_geometry(svg):
    paths = re.findall(r'<path\b[^>]*\bd="([^"]+)"', svg)
    circles = re.findall(r'<circle\b[^>]*>', svg)
    rects = re.findall(r'<rect\b[^>]*>', svg)
    return {'paths': paths, 'circleCount': len(circles), 'rectCount': len(rects)}

assert extract_svg_geometry(svg1_before) == extract_svg_geometry(svg1_after), 'Sheet 1 SVG geometry differs after fresh Open'
assert extract_svg_geometry(svg2_before) == extract_svg_geometry(svg2_after), 'Sheet 2 SVG geometry differs after fresh Open'

# 2. Text comparison: standard, title, datum/target text, SVG <text> & DXF text entities
assert before_drawing.get('standard') == after_drawing.get('standard'), 'Standard differs after fresh Open'
assert before_drawing.get('title') == after_drawing.get('title'), 'Title differs after fresh Open'

def extract_svg_texts(svg):
    return sorted(t.strip() for t in re.findall(r'<text\b[^>]*>(.*?)</text>', svg, re.S))

texts1_before = extract_svg_texts(svg1_before)
texts1_after = extract_svg_texts(svg1_after)
texts2_before = extract_svg_texts(svg2_before)
texts2_after = extract_svg_texts(svg2_after)
assert texts1_before == texts1_after, f'Sheet 1 SVG texts differ: {texts1_before} vs {texts1_after}'
assert texts2_before == texts2_after, f'Sheet 2 SVG texts differ: {texts2_before} vs {texts2_after}'
assert any('A2' in t for t in texts1_after), 'Sheet 1 SVG missing target A2 text'
assert any('B2' in t for t in texts2_after), 'Sheet 2 SVG missing target B2 text'
assert 'DIMETRIC' in texts2_after, 'Sheet 2 SVG missing DIMETRIC label'

def extract_dxf_text_tokens(dxf):
    lines = [l.strip() for l in dxf.splitlines()]
    return [lines[i + 1] for i in range(len(lines) - 1) if lines[i] == '1']

assert extract_dxf_text_tokens(dxf_before) == extract_dxf_text_tokens(dxf_after), 'DXF text entities differ after fresh Open'

# 3. Reference ownership & ID uniqueness comparison
assert before_drawing.get('datums') == after_drawing.get('datums'), 'Datums ownership differs after fresh Open'
assert before_drawing.get('datumTargets') == after_drawing.get('datumTargets'), 'Datum target ownership differs after fresh Open'
assert before_drawing.get('sheets') == after_drawing.get('sheets'), 'Multi-sheet ownership differs after fresh Open'
assert before_ann == after_ann, '3D modelAnnotations ownership differs after fresh Open'

datums = after_drawing.get('datums', [])
targets = after_drawing.get('datumTargets', [])
assert len(datums) == 2
assert datums[0]['letter'] == 'A' and datums[0]['view'] == 'top' and 'face' in datums[0]
assert datums[1]['letter'] == 'B' and datums[1]['view'] == 'right' and 'face' in datums[1]
assert len({d['id'] for d in datums}) == len(datums)
assert len(targets) == 2
assert targets[0]['letter'] == 'A' and targets[0]['number'] == 2 and targets[0]['view'] == 'top'
assert targets[0].get('moveable') is True
assert targets[0]['point']['endpoint'] in ('min', 'max') and targets[0]['point']['edge']
assert targets[1]['letter'] == 'B' and targets[1]['number'] == 2 and targets[1]['view'] == 'right'
assert targets[1]['kind'] == 'line' and 'line' in targets[1]
assert len({t['id'] for t in targets}) == len(targets)

print(json.dumps({
    'status': 'PASS',
    'sheet1TextCount': len(texts1_after),
    'sheet2TextCount': len(texts2_after),
    'sheet1PathCount': len(extract_svg_geometry(svg1_after)['paths']),
    'sheet2PathCount': len(extract_svg_geometry(svg2_after)['paths']),
    'datumLetters': [d['letter'] for d in datums],
    'targetIds': [t['id'] for t in targets],
}))
`;

const f = await createFlow({
  name: 'qualify-818-sections-views-annotations',
  envFrozen: 'QUALIFY_818_SOURCE_FROZEN',
  output: process.argv[2],
  port: 5309,
  navigationTimeoutMs: 60000,
  initialFiles: pins,
  requiredFrozen: pins,
  oracleSource,
  qualification: 'Qualify #818 multi-sheet sections, rectangular detail views, pictorial views, standards, point/line datum target edits, regeneration recovery, and fresh-open geometry/text/ownership parity on Chrome Metal WebGPU (Vite port 5309).',
  limits: [
    'Single-part parametric stepped bracket with circular bore on Desktop Chrome Metal WebGPU (port 5309).',
    'Break intervals stay manual (#783 stays scoped to break-interval research); standards presets do not imply external certification.',
  ],
});

// Stepped bracket (W = 64 -> 80) with circular bore (center [16, 28], R = 6) so Front/Top/Right/Dimetric,
// removed Section B-B (front mid-plane Y = 28 through the bore), rectangular Detail C ([32, 40]),
// Face Datums A/B, overlapping corner point target A1->A2, and line target B1->B2 are all exercised.
const initialDoc = {
  format: 'barocss-cad-model',
  schema: 3,
  units: 'mm',
  parameters: { W: 64 },
  nextId: 2,
  nodes: [
    {
      id: 'n0',
      kind: 'sketch',
      profile: 'loop',
      segments: [
        { kind: 'line', start: [0, 0] },
        { kind: 'line', start: [{ parameter: 'W' }, 0] },
        { kind: 'line', start: [{ parameter: 'W' }, 40] },
        { kind: 'line', start: [32, 40] },
        { kind: 'line', start: [32, 56] },
        { kind: 'line', start: [0, 56] },
      ],
      holes: [[
        { kind: 'arc', start: [22, 28], center: [16, 28], direction: 'cw' },
        { kind: 'arc', start: [10, 28], center: [16, 28], direction: 'cw' },
      ]],
    },
    { id: 'n1', kind: 'extrude', sketch: 0, height: 20 },
  ],
  outputs: { b1: { node: 1, side: 'solid' } },
  drawing: {
    sheet: 'A4',
    projection: 'third',
    scale: 1,
    hidden: false,
    title: 'Qualify #818 Draft',
    views: ['front', 'top', 'right', 'dimetric'],
    dimensions: [],
    sheets: [{ id: 'S2', name: 'Secondary views', views: ['right', 'dimetric'] }],
  },
};

const button = name => f.page.getByRole('button', { name, exact: true });
const input = name => f.page.getByLabel(name, { exact: true });
const tab = name => f.page.getByRole('tab', { name, exact: true });
const inspectorTab = name => f.page.getByRole('tablist', { name: 'Drawing inspector' }).getByRole('tab', { name: new RegExp(`^${name}`) });

async function enterDraw() {
  await button('Draw').click();
  await f.page.locator('svg[aria-label="Drawing sheet"] g.view').first().waitFor({ timeout: 30000 });
}

async function enterDesign() {
  await button('Design').click();
  await f.page.locator('.viewport[data-renderer="webgpu"]').waitFor({ timeout: 30000 });
  await f.ready();
}

async function clickViewAt(view, u, v) {
  const pt = await f.page.evaluate(([vw, x, y]) => window.__studioDrawingAt?.(vw, x, y) ?? null, [view, u, v]);
  assert.ok(pt, `screen coordinate for ${view} (${u}, ${v}) must exist`);
  await f.page.mouse.click(pt.x, pt.y);
  await f.page.waitForTimeout(100);
}

async function openSectionDetails(selector) {
  const d = f.page.locator(`details[aria-label="${selector}"]`);
  if ((await d.getAttribute('open')) === null) await d.locator('summary').click();
  return d;
}

async function exportText(buttonLabel, outName) {
  await inspectorTab('Export').click();
  const [download] = await Promise.all([f.page.waitForEvent('download'), button(buttonLabel).click()]);
  const path = join(f.output, outName);
  await download.saveAs(path);
  return readFile(path, 'utf8');
}

await f.run(async () => {
  await f.newPage();
  const webgpu = await f.page.evaluate(async () => {
    const adapter = await navigator.gpu?.requestAdapter?.();
    return {
      url: location.href,
      port: location.port,
      renderer: document.querySelector('.viewport')?.getAttribute('data-renderer') ?? null,
      adapter: adapter ? {
        vendor: adapter.info?.vendor ?? '',
        architecture: adapter.info?.architecture ?? '',
        device: adapter.info?.device ?? '',
        description: adapter.info?.description ?? '',
      } : null,
    };
  });
  assert.equal(webgpu.port, '5309', 'Must serve on dedicated Vite port 5309');
  assert.equal(webgpu.renderer, 'webgpu', 'Viewport must run on WebGPU');
  assert.ok(webgpu.adapter, 'WebGPU adapter must be available in Chrome');
  f.report.observations.push({ webgpu });

  f.phase = '01 Design WebGPU 3D section view';
  await f.openFile({
    name: 'qualify-818-seed.bcad',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(initialDoc)),
  }, 2);
  await button('Section view').click();
  await f.page.waitForFunction(() => window.__studioSection?.()?.exact === true, null, { timeout: 15000 });
  const section3d = await f.page.evaluate(() => window.__studioSection());
  assert.equal(section3d.gpu, true, '3D Section view must execute on WebGPU');
  await f.snapshot('01-design-webgpu-section');
  await button('Section view').click();

  f.phase = '02 Enter Draw & verify multi-sheet datum owner checks';
  await enterDraw();
  await tab('Secondary views').click();
  await f.page.waitForFunction(() => [...document.querySelectorAll('svg[aria-label="Drawing sheet"] g.view[data-view]')].some(n => n.getAttribute('data-view') === 'dimetric'));
  const sheet2Views = await f.page.evaluate(() => [...document.querySelectorAll('svg[aria-label="Drawing sheet"] g.view[data-view]')].map(n => n.getAttribute('data-view')));
  assert.ok(sheet2Views.includes('right') && sheet2Views.includes('dimetric'), `Sheet 2 shows right and dimetric (got ${JSON.stringify(sheet2Views)})`);
  assert.ok(!sheet2Views.includes('front') && !sheet2Views.includes('top'), `Sheet 2 must not render front or top (got ${JSON.stringify(sheet2Views)})`);

  await tab('Sheet 1').click();
  await inspectorTab('Checks').click();
  await openSectionDetails('Datum features');
  await input('Datum annotation view').selectOption('top');
  const topFaces = await input('Datum face').locator('option').evaluateAll(opts => opts.map(o => o.value).filter(Boolean));
  assert.ok(topFaces.length > 0, 'Top view must expose selectable face for datum A');
  await input('Datum face').selectOption(topFaces[0]);
  const beforeDatumA = await f.doc();
  await f.page.getByRole('button', { name: /Add face datum/ }).click();
  await f.changed(beforeDatumA);

  await tab('Secondary views').click();
  await inspectorTab('Checks').click();
  await openSectionDetails('Datum features');
  await input('Datum annotation view').selectOption('top');
  assert.equal(await f.page.getByRole('button', { name: /Add face datum/ }).isDisabled(), true, 'Top datum stays blocked on Secondary views sheet');
  await input('Datum annotation view').selectOption('right');
  const rightFaces = await input('Datum face').locator('option').evaluateAll(opts => opts.map(o => o.value).filter(Boolean));
  assert.ok(rightFaces.length > 0, 'Right view must expose selectable face for datum B');
  await input('Datum face').selectOption(rightFaces[0]);
  const beforeDatumB = await f.doc();
  await f.page.getByRole('button', { name: /Add face datum/ }).click();
  await f.changed(beforeDatumB);

  f.phase = '03 Sheet 1 removed section B-B & rectangular Detail C';
  await tab('Sheet 1').click();
  await inspectorTab('Sheet').click();
  const beforeSectionB = await f.doc();
  await button('Add section').click();
  await f.changed(beforeSectionB);
  await f.page.waitForFunction(() => window.__studioDrawing()?.sections?.some(x => x.id === 'B' && x.edges > 0));
  const beforeRemovedB = await f.doc();
  await input('Section B kind').selectOption('removed');
  await f.changed(beforeRemovedB);
  await f.page.waitForFunction(() => window.__studioDrawing()?.apartSections?.some(x => x.id === 'B'));

  // Place Detail C around step corner (32, 40) on top view, then convert crop to Rect 16x12.
  await f.page.locator('svg[aria-label="Drawing sheet"]').focus();
  await f.page.keyboard.press('e');
  await button('Detail shape Rect').waitFor({ timeout: 5000 });
  const beforeDetailC = await f.doc();
  await clickViewAt('top', 32, 40);
  await clickViewAt('top', 40, 40);
  await f.changed(beforeDetailC);
  await f.page.waitForFunction(() => window.__studioDrawing()?.details?.some(x => x.id === 'C'));
  await button('Edit detail C crop').click();
  await button('Detail C shape rect').click();
  await input('Detail C width (model mm)').fill('16');
  await input('Detail C height (model mm)').fill('12');
  const beforeRectApply = await f.doc();
  await button('Apply detail C crop').click();
  await f.changed(beforeRectApply);
  await f.page.waitForFunction(() => window.__studioDrawing()?.details?.some(x => x.id === 'C' && x.edges > 0));

  // Exercise standards: set ASME first, inspect, then switch to ISO later after B2.
  const beforeAsme = await f.doc();
  await input('Drawing standard').selectOption('asme');
  await f.changed(beforeAsme);
  await f.snapshot('02-sheet1-section-rect-detail');

  f.phase = '04 Point datum target A1->A2 on overlapping corner & move symbol';
  await inspectorTab('Checks').click();
  const targetsDetails = await openSectionDetails('Datum targets');
  await input('Datum target kind').selectOption('point');
  const moveableDisclosure = targetsDetails.locator('details').filter({ hasText: 'Moveable symbol' }).first();
  if ((await moveableDisclosure.getAttribute('open')) === null) await moveableDisclosure.locator('summary').click();
  await input('New datum target moveable').check();
  await input('Add datum target').click();
  await clickViewAt('top', 64, 40);
  const overlapGroup = f.page.getByRole('group', { name: 'Overlapping endpoint choices' });
  await overlapGroup.waitFor({ timeout: 10000 });
  const choiceButtons = overlapGroup.getByRole('button');
  assert.ok((await choiceButtons.count()) >= 2, 'Overlapping corner (64, 36) must offer multiple endpoint choices');
  await choiceButtons.first().click();
  const beforePointA1 = await f.doc();
  await clickViewAt('top', 74, 42);
  await f.changed(beforePointA1);
  assert.equal(await overlapGroup.count(), 0, 'Choosing endpoint must clear overlapping choices');
  await inspectorTab('Checks').click();
  await openSectionDetails('Datum targets');

  const rowA1 = targetsDetails.locator('.dw-dim').first();
  await rowA1.getByLabel('Target A1 number', { exact: true }).fill('2');
  const beforeRelabelA2 = await f.doc();
  await rowA1.getByRole('button', { name: 'Apply target label', exact: true }).click();
  await f.changed(beforeRelabelA2);
  const rowA2 = targetsDetails.locator('.dw-dim').first();
  assert.ok((await rowA2.locator('button[data-target-id]').textContent()).includes('Target A2 · top · point'));
  await rowA2.getByRole('button', { name: 'Move symbol', exact: true }).click();
  const beforeMoveA2 = await f.doc();
  await clickViewAt('top', 76, 46);
  await f.changed(beforeMoveA2);

  f.phase = '05 Sheet 2 line datum target -> B2 (ASME phantom)';
  await tab('Secondary views').click();
  await inspectorTab('Checks').click();
  const s2Targets = await openSectionDetails('Datum targets');
  await input('Datum target kind').selectOption('line');
  await input('Add datum target').click();
  await clickViewAt('right', 16, 10);
  await clickViewAt('right', 42, 10);
  const beforeLineS2 = await f.doc();
  await clickViewAt('right', 46, 26);
  await f.changed(beforeLineS2);
  await inspectorTab('Checks').click();
  await openSectionDetails('Datum targets');

  // Confirm cross-sheet duplicate label refusal (trying to relabel Sheet 2 target -> A2 must refuse).
  const rowS2 = s2Targets.locator('.dw-dim').first();
  const docBeforeBadRelabel = await f.doc();
  await rowS2.locator('input[aria-label$=" letter"]').fill('A');
  await rowS2.locator('input[aria-label$=" number"]').fill('2');
  await rowS2.getByRole('button', { name: 'Apply target label', exact: true }).click();
  await f.page.locator('.dw-hint.warn').getByText(/unique IDs and letter-number pairs across all sheets/).waitFor({ timeout: 10000 });
  await f.same(docBeforeBadRelabel);

  // Valid relabel -> B2 and Move symbol.
  await rowS2.locator('input[aria-label$=" letter"]').fill('B');
  await rowS2.locator('input[aria-label$=" number"]').fill('2');
  const beforeRelabelB2 = await f.doc();
  await rowS2.getByRole('button', { name: 'Apply target label', exact: true }).click();
  await f.changed(beforeRelabelB2);
  const rowB2 = s2Targets.locator('.dw-dim').first();
  assert.ok((await rowB2.locator('button[data-target-id]').textContent()).includes('Target B2 · right · line'));
  await rowB2.getByRole('button', { name: 'Move symbol', exact: true }).click();
  const beforeMoveB2 = await f.doc();
  await clickViewAt('right', 48, 28);
  await f.changed(beforeMoveB2);
  await f.snapshot('03-sheet2-dimetric-line-target-asme');

  f.phase = '06 ISO standard + Model regeneration W=64->80 + overlapping Reselect';
  await tab('Sheet 1').click();
  await inspectorTab('Sheet').click();
  const beforeIso = await f.doc();
  await input('Drawing standard').selectOption('iso');
  await f.changed(beforeIso);

  await enterDesign();
  await f.setParameter('W', 80, '03b-regen-w80');
  await enterDraw();
  await tab('Sheet 1').click();
  await inspectorTab('Checks').click();
  await f.page.locator('.dw-issue[title="DATUM_TARGET_UNVERIFIED"]').waitFor({ timeout: 15000 });

  await button('Reselect endpoint for target A2').click();
  await clickViewAt('top', 80, 40);
  const reselectOverlap = f.page.getByRole('group', { name: 'Overlapping endpoint choices' });
  await reselectOverlap.waitFor({ timeout: 10000 });
  const beforeReselect = await f.doc();
  await reselectOverlap.getByRole('button').first().click();
  await f.changed(beforeReselect);
  await inspectorTab('Checks').click();
  await openSectionDetails('Datum targets');
  await f.page.waitForFunction(() => !!window.__studioDrawing?.() && !window.__studioDrawing().issues.some(i => i.code === 'DATUM_TARGET_UNVERIFIED'));
  assert.equal(await reselectOverlap.count(), 0, 'Reselect must clear Overlapping endpoint choices on commit');
  assert.equal(await f.page.locator('.dw-issue[title="DATUM_TARGET_UNVERIFIED"]').count(), 0, 'DATUM_TARGET_UNVERIFIED must clear after Reselect');

  // Verify Undo/Redo preserves recovered ownership
  const resolvedDoc = await f.doc();
  await f.undo();
  await f.changed(resolvedDoc);
  await f.redo();
  await f.same(resolvedDoc);
  await inspectorTab('Checks').click();
  await openSectionDetails('Datum targets');
  await f.page.waitForFunction(() => !!window.__studioDrawing?.() && !window.__studioDrawing().issues.some(i => i.code === 'DATUM_TARGET_UNVERIFIED'));
  await f.snapshot('04-sheet1-iso-reselected-after-regen');

  f.phase = '07 Export before Save, Native Save, Editable Fresh Open, Compare';
  const svg1Before = await exportText('Export SVG', 'sheet1-before.svg');
  const dxfBefore = await exportText('Export DXF', 'drawing-before.dxf');
  await tab('Secondary views').click();
  await f.page.waitForFunction(() => [...document.querySelectorAll('svg[aria-label="Drawing sheet"] g.view[data-view]')].some(n => n.getAttribute('data-view') === 'dimetric'));
  const svg2Before = await exportText('Export SVG', 'sheet2-before.svg');

  await enterDesign();
  const saved = await f.save('qualify-818-final');
  await enterDraw();
  await tab('Sheet 1').click();
  await f.page.waitForFunction(() => !!window.__studioAnnotations?.() && !!window.__studioDrawing?.());
  const beforeAnnotations = await f.page.evaluate(() => window.__studioAnnotations?.() ?? null);

  await f.freshOpen(saved.file, saved.doc, '05-fresh-open-design');
  await enterDraw();
  await tab('Sheet 1').click();
  await inspectorTab('Checks').click();
  await f.page.waitForFunction(() => !!window.__studioDrawing?.() && !window.__studioDrawing().issues.some(i => i.code === 'DATUM_TARGET_UNVERIFIED'));
  const afterAnnotations = await f.page.evaluate(() => window.__studioAnnotations?.() ?? null);
  await f.snapshot('05-fresh-open-sheet1');

  const svg1After = await exportText('Export SVG', 'sheet1-after.svg');
  const dxfAfter = await exportText('Export DXF', 'drawing-after.dxf');
  await tab('Secondary views').click();
  const svg2After = await exportText('Export SVG', 'sheet2-after.svg');
  await f.snapshot('06-fresh-open-sheet2');

  // Prove Fresh Open remains genuinely editable (add revision marker/title or edit detail scale, then undo back)
  await tab('Sheet 1').click();
  await inspectorTab('Sheet').click();
  const reopenDoc = await f.doc();
  await input('Revision').fill('A');
  await f.changed(reopenDoc);
  await f.undo();
  await f.same(reopenDoc);

  const oracle = await f.runOracle({
    beforeDoc: saved.doc,
    afterOpenDoc: reopenDoc,
    beforeAnnotations,
    afterAnnotations,
    svg1Before,
    svg1After,
    svg2Before,
    svg2After,
    dxfBefore,
    dxfAfter,
  }, 'qualify-818-compare');
  f.report.observations.push({ oracle, editableAfterFreshOpen: true });
});
