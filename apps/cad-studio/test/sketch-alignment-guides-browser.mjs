import assert from 'node:assert/strict';
import { createFlow } from './flow-helper.mjs';

const pins = [
  'apps/cad-studio/test/sketch-alignment-guides-browser.mjs',
  'apps/cad-studio/src/sketch/sketchAlignmentGuides.ts',
  'apps/cad-studio/src/sketch/useSketchAlignmentGuides.ts',
  'apps/cad-studio/src/viewport/AlignmentGuideMarks.tsx',
  'apps/cad-studio/src/viewport/sketchOverlay.tsx',
  'apps/cad-studio/src/viewport/sketchPointDrag.ts',
  'apps/cad-studio/src/viewport/viewportPointerInput.ts',
];

const f = await createFlow({
  name: 'sketch-alignment-guides',
  output: process.argv[2],
  envFrozen: 'ISSUE1327_SOURCE_FROZEN',
  initialFiles: pins,
  requiredFrozen: pins,
  qualification: 'Infer live H, V, and dual H+V sketch alignment guides from centers, midpoints, and endpoints with preference toggle and vertex drag.',
  limits: ['XY sketch with odd-width rectangle midpoint (X=6.5), circle center (24,16), and closed aligned triangle/quad in desktop Chrome WebGPU.'],
  snapshotExtra: () => ({
    alignmentGuides: document.querySelectorAll('.vp-overlay .sk-alignment-guides').length,
    alignmentAxes: document.querySelector('.vp-overlay .sk-alignment-guides')?.getAttribute('data-alignment-axes') ?? null,
    preference: window.localStorage.getItem('studio.sketch-alignment-guides'),
  }),
  inspectorSource: `
import { readFileSync } from 'node:fs';
const doc = JSON.parse(readFileSync(process.argv[2], 'utf8'));
console.log(JSON.stringify({ nodes: doc.nodes.length, kinds: doc.nodes.map(n => n.kind) }));
`,
});

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const point = (index, axis) => f.sketchPanel().getByLabel(`Point ${index} ${axis}`, { exact: true });
const enterSketch = () => f.page.getByRole('navigation', { name: 'Tools', exact: true }).getByRole('button', { name: 'Sketch', exact: true });
const alignmentOverlay = () => f.page.locator('.vp-overlay .sk-alignment-guides');
const guidePrefButton = () => f.sketchPanel().locator('[data-sketch-preference="sketchAlignmentGuides"]');

const extractSketchPoints = node => [
  ...(Array.isArray(node.points) ? node.points : []),
  ...(Array.isArray(node.outline?.points) ? node.outline.points : []),
  ...(Array.isArray(node.regions) ? node.regions.flatMap(loop => loop.map(seg => seg.start).filter(Boolean)) : []),
];

async function measurePxPerMm() {
  const a = await f.screenOf([0, 0]);
  const b = await f.screenOf([10, 0]);
  return Math.hypot(b[0] - a[0], b[1] - a[1]) / 10;
}

async function moveWorld([x, y]) {
  const s = await f.screenOf([x, y]);
  await f.page.mouse.move(s[0], s[1], { steps: 3 });
}

await f.run(async () => {
  const newContext = f.browser.newContext.bind(f.browser);
  f.browser.newContext = async options => {
    const context = await newContext({ ...options, serviceWorkers: 'block' });
    const origin = new URL(f.server.resolvedUrls.local[0]).origin;
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.hostname === 'fonts.googleapis.com') return route.fulfill({ contentType: 'text/css', body: '' });
      return url.origin === origin ? route.continue() : route.abort();
    });
    return context;
  };

  await f.newPage();
  await f.ready();
  await button(f.page, 'New part').click();
  await f.ready();
  const empty = await f.doc();

  await enterSketch().click();
  await f.sketchPanel().waitFor();
  // Frame slightly wide so ~0.55 mm lies inside the 8 px alignment snap threshold while clearing 0.5 mm grid rounding.
  await f.frame([[-8, -8], [48, 36]]);
  let pxPerMm = await measurePxPerMm();
  for (let i = 0; i < 6 && pxPerMm > 11.5; i++) {
    const mid = await f.screenOf([16, 12]);
    await f.page.mouse.move(mid[0], mid[1]);
    await f.page.mouse.wheel(0, 160);
    await f.page.waitForTimeout(80);
    pxPerMm = await measurePxPerMm();
  }
  assert.ok(pxPerMm > 5 && pxPerMm <= 12.5, `unexpected zoom scale pxPerMm=${pxPerMm}`);

  f.phase = 'create reference rectangle (midpoint X=6.5, Y=4.5) and circle (center 24,16)';
  await f.tool('Rectangle', 'r');
  await f.worldClick([0, 0]);
  await f.worldClick([13, 9]);
  await f.tool('Circle', 'c');
  await f.worldClick([24, 16]);
  await f.worldClick([28, 16]);
  await f.tool('Line', 'l');
  assert.equal(await guidePrefButton().getAttribute('aria-pressed'), 'true');

  f.phase = 'hover anchors and verify live H, V, and dual H+V guides plus exact snapping';
  // Hover circle center (24,16) and rectangle top midpoint (6.5,9) to register alignment references.
  await moveWorld([24, 16]);
  await f.page.waitForTimeout(40);
  await moveWorld([6.5, 9]);
  await f.page.waitForTimeout(40);

  // Move to horizontal projection of circle center [16.2, 16 + offsetY] (~0.55 mm in Y -> grid1 would round 16.58 to 17, X=16.2 clears X=13 and X=20).
  const offsetY = Math.min(0.58, 5.5 / pxPerMm);
  assert.ok(offsetY > 0.5, `expected offsetY > 0.5 so grid rounds away from 16; got ${offsetY} at pxPerMm=${pxPerMm}`);
  await moveWorld([16.2, 16 + offsetY]);
  await alignmentOverlay().waitFor();
  assert.equal(await alignmentOverlay().getAttribute('data-alignment-axes'), 'h');
  assert.equal(await alignmentOverlay().getAttribute('data-alignment-point'), '16,16');
  assert.equal(
    await f.page.locator('.vp-overlay .sk-alignment-line[data-alignment-axis="h"][data-alignment-kind="centre"]').count(),
    1,
  );
  await f.snapshot('01-horizontal-circle-center-guide');

  // Move to vertical projection of rectangle top midpoint [6.5 + offsetX, 23.1] (clears Y=20 circle top).
  const offsetX = Math.min(0.28, 3 / pxPerMm);
  await moveWorld([6.5 + offsetX, 23.1]);
  await alignmentOverlay().waitFor();
  assert.equal(await alignmentOverlay().getAttribute('data-alignment-axes'), 'v');
  assert.equal(await alignmentOverlay().getAttribute('data-alignment-point'), '6.5,23');
  assert.equal(
    await f.page.locator('.vp-overlay .sk-alignment-line[data-alignment-axis="v"][data-alignment-kind="mid"]').count(),
    1,
  );
  await f.snapshot('02-vertical-midpoint-guide');

  // Move to dual H+V intersection of X=6.5 (midpoint) and Y=16 (circle center).
  await moveWorld([6.5 + offsetX, 16 + offsetY]);
  await alignmentOverlay().waitFor();
  assert.equal(await alignmentOverlay().getAttribute('data-alignment-axes'), 'hv');
  assert.equal(await alignmentOverlay().getAttribute('data-alignment-point'), '6.5,16');
  assert.equal((await f.page.locator('.vp-overlay .sk-alignment-label').textContent())?.trim(), 'H+V');
  await f.snapshot('03-dual-hv-intersection-guide');

  f.phase = 'Alt key temporarily bypasses alignment guides without mutating preference';
  await f.page.keyboard.down('Alt');
  await f.page.waitForFunction(() => document.querySelectorAll('.vp-overlay .sk-alignment-guides').length === 0);
  await f.page.keyboard.up('Alt');
  await alignmentOverlay().waitFor();
  assert.equal(await alignmentOverlay().getAttribute('data-alignment-axes'), 'hv');

  f.phase = 'place Line polygon using dual H+V intersection and aligned coordinates';
  await f.worldClick([6.5 + offsetX, 16 + offsetY]);
  await point(1, 'X').waitFor();
  assert.equal(Number(await point(1, 'X').inputValue()), 6.5);
  assert.equal(Number(await point(1, 'Y').inputValue()), 16);

  // Second vertex horizontally aligned with circle center (Y=16) at X=16; third vertex at [16, 25]; close at [6.5, 16].
  await f.worldClick([16.1, 16 + offsetY]);
  assert.equal(Number(await point(2, 'X').inputValue()), 16);
  assert.equal(Number(await point(2, 'Y').inputValue()), 16);
  await f.worldClick([16, 25]);
  await f.worldClick([6.5, 25]);
  await f.worldClick([6.5, 16]);
  await f.snapshot('04-aligned-closed-profile');

  f.phase = 'direct endpoint snap retains higher priority than alignment guides';
  await f.tool('Select', 's');
  await f.tool('Line', 'l');
  await moveWorld([6.5 + offsetX, 16 + offsetY]);
  await f.page.locator('.vp-overlay .sk-osnap').filter({ hasText: 'End' }).waitFor();
  assert.equal(await alignmentOverlay().count(), 0);

  f.phase = 'toggle sketchAlignmentGuides OFF, verify fallback and localStorage persistence';
  await moveWorld([36.2, 16 + offsetY]);
  await alignmentOverlay().waitFor();
  assert.equal(await alignmentOverlay().getAttribute('data-alignment-axes'), 'h');
  assert.equal(await alignmentOverlay().getAttribute('data-alignment-point'), '36,16');
  await guidePrefButton().click();
  await f.page.waitForFunction(() => document.querySelectorAll('.vp-overlay .sk-alignment-guides').length === 0);
  assert.equal(await guidePrefButton().getAttribute('aria-pressed'), 'false');
  assert.equal(
    await f.page.evaluate(() => window.localStorage.getItem('studio.sketch-alignment-guides')),
    'off',
  );
  // With alignment guides OFF at the same pointer coordinate [36.2, 16 + offsetY], grid1 places [36, 17].
  await f.worldClick([36.2, 16 + offsetY]);
  await point(1, 'X').waitFor();
  assert.equal(Number(await point(1, 'X').inputValue()), 36);
  assert.equal(Number(await point(1, 'Y').inputValue()), 17);
  // Undo that stray test point so the clean aligned shapes remain.
  await button(f.page, 'Undo').click();
  assert.equal(await point(1, 'X').count(), 0);
  await f.same(empty);

  f.phase = 're-enable via Display menu before finishing aligned sketch';
  await button(f.page, 'Display and previews').click();
  const displayToggle = f.page.getByRole('button', { name: 'Sketch alignment guides', exact: true });
  await displayToggle.waitFor();
  assert.equal(await displayToggle.getAttribute('aria-pressed'), 'false');
  await displayToggle.click();
  assert.equal(await displayToggle.getAttribute('aria-pressed'), 'true');
  assert.equal(
    await f.page.evaluate(() => window.localStorage.getItem('studio.sketch-alignment-guides')),
    'on',
  );
  // Close display popover.
  await button(f.page, 'Display and previews').click();
  await displayToggle.waitFor({ state: 'hidden' });

  f.phase = 'finish sketch 1, verify aligned coordinates, extrude, and undo/redo';
  const finished = await f.finishSketch('05-finished-sketch');
  const sketches = finished.doc.nodes.filter(n => n.kind === 'sketch');
  assert.ok(sketches.length >= 1);
  const allPoints = sketches.flatMap(extractSketchPoints);
  assert.ok(allPoints.some(p => Math.abs(p[0] - 6.5) < 1e-6 && Math.abs(p[1] - 16) < 1e-6), `missing [6.5,16] in ${JSON.stringify(allPoints)}`);

  await f.openExtrudeHud();
  const extruded = await f.applyExtrude({ distance: 4, previous: finished.doc, label: '06-extruded' });
  const liveBodies = await f.bodies();
  assert.ok(liveBodies.bodies.length >= 1 && liveBodies.bodies[0].volume > 0);
  await f.undo();
  await f.same(finished.doc);
  await f.redo();
  await f.same(extruded.doc);

  f.phase = 'vertex drag alignment in Select mode on single-outline sketch with construction circle center';
  await button(f.page, 'New part').click();
  await f.ready();
  await enterSketch().click();
  await f.sketchPanel().waitFor();
  await f.frame([[-8, -8], [48, 36]]);
  let dragPxPerMm = await measurePxPerMm();
  for (let i = 0; i < 6 && dragPxPerMm > 11.5; i++) {
    const mid = await f.screenOf([16, 12]);
    await f.page.mouse.move(mid[0], mid[1]);
    await f.page.mouse.wheel(0, 160);
    await f.page.waitForTimeout(80);
    dragPxPerMm = await measurePxPerMm();
  }
  const dragOffsetX = Math.min(0.58, 5.5 / dragPxPerMm);
  assert.ok(dragOffsetX > 0.5, `expected dragOffsetX > 0.5; got ${dragOffsetX} at pxPerMm=${dragPxPerMm}`);

  await f.tool('Circle', 'c');
  await f.page.keyboard.press('x');
  await f.worldClick([24, 16]);
  await f.worldClick([28, 16]);
  await f.page.keyboard.press('x');
  await f.tool('Line', 'l');
  await f.worldClick([6, 16]);
  await f.worldClick([16, 16]);
  await f.worldClick([16, 25]);
  await f.worldClick([6, 25]);
  await f.worldClick([6, 16]);
  await f.tool('Select', 's');

  await f.worldClick([16, 25]);
  await f.page.locator('.vp-overlay .sk-pick-point.on[data-sketch-entity="point:2"]').waitFor();
  await moveWorld([24, 16]);
  await f.page.waitForTimeout(40);
  const vStart = await f.screenOf([16, 25]);
  const vEnd = await f.screenOf([24 + dragOffsetX, 28]);
  await f.page.mouse.move(vStart[0], vStart[1], { steps: 3 });
  await f.page.mouse.down();
  await f.page.mouse.move(vEnd[0], vEnd[1], { steps: 6 });
  await alignmentOverlay().waitFor();
  assert.equal(await alignmentOverlay().getAttribute('data-alignment-axes'), 'v');
  assert.equal(
    await f.page.locator('.vp-overlay .sk-alignment-line[data-alignment-axis="v"][data-alignment-kind="centre"]').count(),
    1,
  );
  await f.snapshot('07-vertex-drag-alignment-guide');
  await f.page.mouse.up();
  await f.page.waitForFunction(() => document.querySelectorAll('.vp-overlay .sk-alignment-guides').length === 0);
  const dragFinished = await f.finishSketch('08-drag-finished-sketch');
  const dragPoints = dragFinished.doc.nodes
    .filter(n => n.kind === 'sketch')
    .flatMap(extractSketchPoints);
  assert.ok(dragPoints.some(p => Math.abs(p[0] - 24) < 1e-6 && Math.abs(p[1] - 28) < 1e-6), `missing dragged vertex [24,28] in ${JSON.stringify(dragPoints)}`);

  f.phase = 'persist sketchAlignmentGuides OFF across reload';
  await button(f.page, 'New part').click();
  await f.ready();
  await enterSketch().click();
  await f.sketchPanel().waitFor();
  await guidePrefButton().click();
  assert.equal(await guidePrefButton().getAttribute('aria-pressed'), 'false');
  await f.page.reload({ waitUntil: 'domcontentloaded' });
  await f.ready();
  await enterSketch().click();
  await f.sketchPanel().waitFor();
  assert.equal(await guidePrefButton().getAttribute('aria-pressed'), 'false');
  await guidePrefButton().click();
  assert.equal(await guidePrefButton().getAttribute('aria-pressed'), 'true');
});
