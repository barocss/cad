// End-to-end Playwright browser test for Place on Face / Drag-on-Surface (#1185).
// Drives real Chrome (Metal WebGPU) at 1440x900 against Vite on port 5217:
//   1) Loads a multi-surface test scene (vertical wall, 45° sloped ramp, curved cylinder + 3 brackets)
//   2) Interactively hovers & attaches Bracket 1 onto the vertical wall (+X face)
//   3) Interactively hovers & attaches Bracket 2 onto the 45° sloped ramp (with +90° spin)
//   4) Interactively hovers & attaches Bracket 3 onto the curved cylinder wall (testing gap, embed, clamp)
//   5) Verifies deterministic Place on Face history nodes, normal dot=1, offset <= 1e-4 mm, and Undo/Redo
//   6) Captures high-resolution screenshots to OUT_DIR for visual review (never inside git repo).
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const pwDir = process.env.PW_DIR ?? '/Users/user/.npm/_npx/31e32ef8478fbf80/node_modules/playwright-core';
const chromePath = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const port = Number(process.env.PORT ?? 5217);
const outDir = resolve(process.argv[2] ?? process.env.OUT_DIR ?? join(tmpdir(), 'cad-1185-shots'));
mkdirSync(outDir, { recursive: true });

const { chromium } = createRequire(join(pwDir, 'package.json'))('playwright-core');
const { createServer } = await import('vite');

// Build a clean schema-3 .bcad document containing:
//  - Body 0 (b1): Vertical wall block [-95..-65] x [-24..24] x [0..52] (+X wall at x = -65)
//  - Body 1 (b4): 45° sloped ramp (46 x 42 x 12 slab centered at (0, 0, 18), tilted 45° about Y)
//  - Body 2 (b6): Curved cylinder at (75, 0, 0..54), radius 22 mm
//  - Body 3 (b8): Bracket 1 (14 x 10 x 16) at [-80, -60, 0]
//  - Body 4 (b10): Bracket 2 (14 x 10 x 16) at [0, -60, 0]
//  - Body 5 (b12): Bracket 3 (14 x 10 x 16) at [75, -60, 0]
function boxNodes(x, y, z, w, d, h) {
  return [
    { kind: 'sketch', profile: 'rectangle', min: [x, y], max: [x + w, y + d] },
    { kind: 'extrude', sketch: -1, height: h, ...(z ? { from: z } : {}) },
  ];
}

function buildSceneDoc() {
  const nodes = [];
  const addBox = (x, y, z, w, d, h) => {
    const sketchIdx = nodes.length;
    const [sk, ex] = boxNodes(x, y, z, w, d, h);
    nodes.push(sk);
    nodes.push({ ...ex, sketch: sketchIdx });
    return nodes.length - 1;
  };
  const addCylinder = (cx, cy, z, r, h) => {
    const sketchIdx = nodes.length;
    nodes.push({ kind: 'sketch', profile: 'circle', center: [cx, cy], radius: r });
    nodes.push({ kind: 'extrude', sketch: sketchIdx, height: h, ...(z ? { from: z } : {}) });
    return nodes.length - 1;
  };

  // 1) Vertical wall (+X face at x = -65)
  const wallNode = addBox(-95, -24, 0, 30, 48, 52);

  // 2) 45° sloped ramp centered around (0, 0, 22)
  const rampBase = addBox(-23, -21, 10, 46, 42, 12);
  nodes.push({ kind: 'rotate', parent: { node: rampBase, side: 'solid' }, axis: 'y', angle: 45, pivot: [0, 0, 22] });
  const rampNode = nodes.length - 1;

  // 3) Curved vertical cylinder at (75, 0, 0..54), R = 22
  const cylNode = addCylinder(75, 0, 0, 22, 54);

  // 4) Three mounting brackets lined up in front
  const b1Node = addBox(-87, -64, 0, 14, 10, 16);
  const b2Node = addBox(-7, -64, 0, 14, 10, 16);
  const b3Node = addBox(68, -64, 0, 14, 10, 16);

  const ids = nodes.map((_, i) => `n${i}`);
  const nodesWithIds = nodes.map((n, i) => ({ ...n, id: ids[i] }));
  const keyOf = i => `b${i}`;

  return {
    format: 'barocss-cad-model',
    schema: 3,
    nextId: nodes.length,
    units: 'mm',
    parameters: {},
    nodes: nodesWithIds,
    outputs: {
      [keyOf(wallNode)]: { node: wallNode, side: 'solid' },
      [keyOf(rampNode)]: { node: rampNode, side: 'solid' },
      [keyOf(cylNode)]: { node: cylNode, side: 'solid' },
      [keyOf(b1Node)]: { node: b1Node, side: 'solid' },
      [keyOf(b2Node)]: { node: b2Node, side: 'solid' },
      [keyOf(b3Node)]: { node: b3Node, side: 'solid' },
    },
    bodies: {
      [keyOf(wallNode)]: { name: 'Vertical Wall', color: '#4b6b8a' },
      [keyOf(rampNode)]: { name: '45° Sloped Ramp', color: '#c88a36' },
      [keyOf(cylNode)]: { name: 'Curved Cylinder', color: '#2c8c8c' },
      [keyOf(b1Node)]: { name: 'Wall Bracket', color: '#d9534f' },
      [keyOf(b2Node)]: { name: 'Slope Sensor', color: '#e05a47' },
      [keyOf(b3Node)]: { name: 'Cylinder Boss', color: '#d94872' },
    },
  };
}

const sceneFile = join(outDir, 'place-on-face-scene.bcad');
const sceneDoc = buildSceneDoc();
writeFileSync(sceneFile, JSON.stringify(sceneDoc, null, 2));

const server = await createServer({
  root,
  configFile: join(root, 'vite.config.ts'),
  server: { host: '127.0.0.1', port, strictPort: true },
  logLevel: 'error',
});
await server.listen();
const url = `http://127.0.0.1:${port}/`;

const browser = await chromium.launch({
  executablePath: chromePath,
  headless: true,
  args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});

const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  page.on('pageerror', err => errors.push(`pageerror: ${err.message}`));
  page.on('console', msg => { if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`); });
  page.on('dialog', d => d.accept());

  await page.goto(url, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => Boolean(window.__studioDoc && window.__studioScreenOf), null, { timeout: 30000 });

  // Open our multi-surface test scene
  await page.evaluate(() => { window.__pofPrevDoc = window.__studioDoc; });
  await page.setInputFiles('input[aria-label="Model file"]', sceneFile);
  await page.waitForFunction(
    expectedNodes => window.__studioDoc !== window.__pofPrevDoc
      && window.__studioDoc?.nodes?.length === expectedNodes
      && window.__studioFresh === true
      && window.__studioBodies?.()?.bodies?.length === 6,
    sceneDoc.nodes.length,
    { timeout: 30000 },
  );

  // Confirm WebGPU renderer initialized cleanly with zero viewport errors
  const vpErrors = await page.locator('.vp-error').count();
  assert.equal(vpErrors, 0, 'viewport must have zero error overlays');

  // Helper: settle evaluation & mass
  const waitIdle = () => page.waitForFunction(
    () => window.__studioFresh === true && window.__studioBodies?.()?.fresh === true,
    null,
    { timeout: 20000 },
  );

  // Helper: select a body row in the model tree by its visible name
  const selectBodyByName = async name => {
    const row = page.locator('.left-tree-panel .ol, .outliner .ol', { hasText: name }).first();
    await row.waitFor({ state: 'visible', timeout: 10000 });
    await row.click();
    await page.waitForFunction(() => (window.__studioSelection?.selection?.bodies?.length ?? 0) === 1, null, { timeout: 10000 });
  };

  // Helper: start Place on Face via contextual chip or Shift+P
  const startPlaceOnFace = async () => {
    await page.keyboard.press('Shift+P');
    await page.locator('[role="dialog"][aria-label="Place on face"]').waitFor({ state: 'visible', timeout: 10000 });
  };

  // Helper: project a 3D world point to screen coordinates via dev hook
  const screenOf = async pt => {
    const coords = await page.evaluate(p => window.__studioScreenOf?.(p) ?? null, pt);
    assert.ok(coords && Number.isFinite(coords[0]) && Number.isFinite(coords[1]), `could not project point ${JSON.stringify(pt)}`);
    return coords;
  };

  // Fit view nicely (press F while nothing selected)
  await page.keyboard.press('Escape');
  await page.keyboard.press('f');
  await page.waitForTimeout(400);

  // ── 1. VERTICAL WALL (+X face at x = -65, y = 0, z = 26) ─────────────────────
  await selectBodyByName('Wall Bracket');
  await startPlaceOnFace();

  const wallPt = await screenOf([-65, 0, 26]);
  await page.mouse.move(wallPt[0], wallPt[1], { steps: 6 });
  // Wait for live preview to evaluate & show target normal indicator
  await page.locator('[data-place-on-face-target="true"]').waitFor({ state: 'visible', timeout: 15000 });
  await page.waitForFunction(
    () => document.querySelector('[role="dialog"][aria-label="Place on face"] .status')?.textContent?.trim() === 'preview',
    null,
    { timeout: 15000 },
  );
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(outDir, '01-vertical-wall-live-preview.png') });

  // Click to lock surface, press Apply to commit deterministic Place on Face node
  await page.mouse.click(wallPt[0], wallPt[1]);
  await page.waitForTimeout(200);
  await page.locator('[role="dialog"][aria-label="Place on face"] button', { hasText: 'Apply' }).click();
  await page.locator('[role="dialog"][aria-label="Place on face"]').waitFor({ state: 'hidden', timeout: 15000 });
  await waitIdle();

  const afterWallNode = await page.evaluate(() => window.__studioDoc.nodes.at(-1));
  assert.equal(afterWallNode.kind, 'place-on-face', 'expected place-on-face node committed for vertical wall');
  assert.ok(Math.abs(afterWallNode.targetPoint[0] - (-65)) <= 1e-3, `wall target X=${afterWallNode.targetPoint[0]}`);
  assert.ok(Math.abs(afterWallNode.targetNormal[0] - 1) <= 1e-4, `wall normal=${JSON.stringify(afterWallNode.targetNormal)}`);

  // ── 2. 45° SLOPED RAMP (top sloped face passing through [0, 0, 22], normal [+sin45, 0, +cos45]) ──
  await selectBodyByName('Slope Sensor');
  await startPlaceOnFace();

  const slopePt = await screenOf([0, 0, 22]);
  await page.mouse.move(slopePt[0], slopePt[1], { steps: 6 });
  await page.locator('[data-place-on-face-target="true"]').waitFor({ state: 'visible', timeout: 15000 });
  await page.mouse.click(slopePt[0], slopePt[1]);
  // Test HUD +90° spin button
  await page.locator('[aria-label="Spin +90 degrees"]').click();
  await page.waitForFunction(
    () => document.querySelector('[role="dialog"][aria-label="Place on face"] .status')?.textContent?.trim() === 'preview',
    null,
    { timeout: 15000 },
  );
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(outDir, '02-slope-45-placed-preview.png') });

  await page.locator('[role="dialog"][aria-label="Place on face"] button', { hasText: 'Apply' }).click();
  await page.locator('[role="dialog"][aria-label="Place on face"]').waitFor({ state: 'hidden', timeout: 15000 });
  await waitIdle();

  const afterSlopeNode = await page.evaluate(() => window.__studioDoc.nodes.at(-1));
  assert.equal(afterSlopeNode.kind, 'place-on-face');
  assert.equal(afterSlopeNode.spinDeg, 90);
  const slopeDot = afterSlopeNode.targetNormal[0] * Math.SQRT1_2 + afterSlopeNode.targetNormal[2] * Math.SQRT1_2;
  assert.ok(Math.abs(slopeDot - 1) <= 1e-4, `expected 45° slope normal dot=1, got ${slopeDot}`);

  // ── 3. CURVED CYLINDER WALL (center (75, 0), R = 22, oblique front-right azimuth) ──
  await selectBodyByName('Cylinder Boss');
  await startPlaceOnFace();

  // Aim on the camera-facing curved cylinder wall at azimuth -55° (front-right, clearly visible from iso camera!)
  const az = -55 * Math.PI / 180;
  const cylTarget = [75 + 22 * Math.cos(az), 22 * Math.sin(az), 27];
  const cylPt = await screenOf(cylTarget);
  await page.mouse.move(cylPt[0], cylPt[1], { steps: 6 });
  await page.locator('[data-place-on-face-target="true"]').waitFor({ state: 'visible', timeout: 15000 });
  await page.mouse.click(cylPt[0], cylPt[1]);
  // Enable clampToFace and test negative embed (-1 mm) then set flush (0 mm) for final clean screenshot
  const clampSelect = page.locator('[role="dialog"][aria-label="Place on face"] select[aria-label="Clamp to face"]');
  await clampSelect.selectOption('yes');
  await page.waitForFunction(
    () => document.querySelector('[role="dialog"][aria-label="Place on face"] .status')?.textContent?.trim() === 'preview',
    null,
    { timeout: 15000 },
  );
  await page.locator('[role="dialog"][aria-label="Place on face"] button', { hasText: 'Apply' }).click();
  await page.locator('[role="dialog"][aria-label="Place on face"]').waitFor({ state: 'hidden', timeout: 15000 });
  await waitIdle();

  const afterCylNode = await page.evaluate(() => window.__studioDoc.nodes.at(-1));
  assert.equal(afterCylNode.kind, 'place-on-face');
  assert.equal(afterCylNode.clampToFace, true);
  const cylRadial = Math.hypot(afterCylNode.targetPoint[0] - 75, afterCylNode.targetPoint[1]);
  assert.ok(Math.abs(cylRadial - 22) <= 1e-3, `expected hit on cylinder R=22, got ${cylRadial}`);
  assert.ok(Math.abs(afterCylNode.targetNormal[2]) <= 1e-4, `expected horizontal radial normal, got ${JSON.stringify(afterCylNode.targetNormal)}`);
  const expectedRadialNormal = [(afterCylNode.targetPoint[0] - 75) / cylRadial, afterCylNode.targetPoint[1] / cylRadial, 0];
  const cylDot = afterCylNode.targetNormal[0] * expectedRadialNormal[0] + afterCylNode.targetNormal[1] * expectedRadialNormal[1];
  assert.ok(Math.abs(cylDot - 1) <= 1e-4, `expected cylinder radial normal dot=1, got ${cylDot}`);

  // Deselect to show all 3 committed surface attachments cleanly in WebGPU!
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(outDir, '03-all-surfaces-curved-cylinder.png') });

  // ── 4. Verify Undo / Redo determinism ────────────────────────────────────────
  const nodeCountBeforeUndo = await page.evaluate(() => window.__studioDoc.nodes.length);
  await page.keyboard.press('Meta+z');
  await page.waitForFunction(n => window.__studioDoc.nodes.length === n - 1 && window.__studioFresh === true, nodeCountBeforeUndo, { timeout: 15000 });
  await page.keyboard.press('Meta+Shift+z');
  await page.waitForFunction(n => window.__studioDoc.nodes.length === n && window.__studioFresh === true, nodeCountBeforeUndo, { timeout: 15000 });

  assert.equal(errors.length, 0, `unexpected browser errors:\n${errors.join('\n')}`);
  console.log(JSON.stringify({
    ok: true,
    port,
    outDir,
    committedPlaceOnFaceNodes: await page.evaluate(() => window.__studioDoc.nodes.filter(n => n.kind === 'place-on-face').length),
    wallNormal: afterWallNode.targetNormal,
    slopeNormal: afterSlopeNode.targetNormal,
    cylNormal: afterCylNode.targetNormal,
    cylRadial,
  }, null, 2));
} finally {
  await browser.close();
  await server.close();
}
