import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const studioRoot = resolve(dirname(new URL(import.meta.url).pathname), '..');
const pwDir = process.env.PW_DIR || '/Users/user/.cache/barocss-playwright/node_modules/playwright';
const pwReq = createRequire(join(pwDir, 'package.json'));
const { chromium } = pwReq('playwright');
const chromePath = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const port = Number(process.env.CAD_E2E_PORT || 5272);
const shotDir = process.env.CAD_E2E_SHOT_DIR || '';
if (shotDir) mkdirSync(shotDir, { recursive: true });

function buildVerificationDoc() {
  return {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: {},
    nodes: [
      { kind: 'sketch', profile: 'rectangle', min: [-18, -14], max: [18, 14], id: 'n0' },
      { kind: 'extrude', sketch: 0, from: 20, height: 10, id: 'n1' },
      { kind: 'chamfer', parent: { node: 1, side: 'solid' }, edges: ['n1.side0|n1.top'], distance: 3, id: 'n2' },
      { kind: 'fillet', parent: { node: 2, side: 'solid' }, edges: ['n1.side2|n1.top'], radius: 3, id: 'n3' },
      { kind: 'sketch', profile: 'rectangle', min: [-14, -10], max: [14, 10], id: 'n4' },
      { kind: 'extrude', sketch: 4, from: 4, height: 10, id: 'n5' },
      { kind: 'sketch', profile: 'rectangle', min: [-8, -6], max: [8, 6], id: 'n6' },
      { kind: 'extrude', sketch: 6, from: -8, height: 7, id: 'n7' },
      { kind: 'sketch', profile: 'rectangle', min: [-44, -22], max: [-28, -6], id: 'n8' },
      { kind: 'extrude', sketch: 8, from: 0, height: 12, id: 'n9' },
      { kind: 'sketch', profile: 'rectangle', min: [30, 10], max: [46, 26], id: 'n10' },
      { kind: 'extrude', sketch: 10, from: 0, height: 12, id: 'n11' },
    ],
    outputs: {
      b3: { node: 3, side: 'solid' },
      b5: { node: 5, side: 'solid' },
      b7: { node: 7, side: 'solid' },
      b9: { node: 9, side: 'solid' },
      b11: { node: 11, side: 'solid' },
    },
    nextId: 12,
    bodies: {
      b3: { name: 'Plate', color: '#58789e' },
      b5: { name: 'Lower Bracket', color: '#3b9b8f' },
      b7: { name: 'Inner Core', color: '#e07a5f', hidden: true },
      b9: { name: 'Side Block A', color: '#7b8cde' },
      b11: { name: 'Side Block B', color: '#a3be8c' },
    },
  };
}

const tempDir = mkdtempSync(join(tmpdir(), 'cad-1339-e2e-'));
const sceneDoc = buildVerificationDoc();
const sceneFile = join(tempDir, 'selection-1339.bcad');
writeFileSync(sceneFile, JSON.stringify(sceneDoc));

const externalUrl = process.env.CAD_E2E_URL || '';
let server = null;
let url = externalUrl;
if (!url) {
  console.error('[e2e] starting vite on port', port);
  const { createServer } = await import('vite');
  server = await createServer({
    root: studioRoot,
    configFile: join(studioRoot, 'vite.config.ts'),
    server: { host: '127.0.0.1', port, strictPort: true },
    logLevel: 'silent',
  });
  await server.listen();
  url = `http://127.0.0.1:${port}/?backend=webgpu`;
}
console.error('[e2e] connecting Chrome WebGPU to', url);

const browser = await chromium.launch({
  executablePath: chromePath,
  headless: true,
  timeout: 60000,
  args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'],
});

const consoleErrors = [];
const pageErrors = [];

const saveShot = async (page, fileName) => {
  if (!shotDir) return;
  await page.screenshot({ path: join(shotDir, fileName) });
};

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  page.on('dialog', d => d.accept());
  page.on('console', msg => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', err => pageErrors.push(String(err)));

  await page.goto(url, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => Boolean(window.__studioDoc && window.__studioScreenOf && window.__studioViewer), null, { timeout: 30000 });
  const backend = await page.getAttribute('.viewport', 'data-renderer');
  assert.equal(backend, 'webgpu', `expected Chrome Metal WebGPU backend, got ${backend}`);

  await page.evaluate(() => { window.__e2ePrevDoc = window.__studioDoc; });
  await page.setInputFiles('input[aria-label="Model file"]', sceneFile);
  await page.waitForFunction(
    () => window.__studioDoc !== window.__e2ePrevDoc
      && window.__studioFresh === true
      && window.__studioBodies?.()?.bodies?.length === 5,
    null,
    { timeout: 30000 },
  );

  await page.keyboard.press('f');
  await page.waitForTimeout(400);

  // 1) Select Sharp Edges (default 30 deg -> includes 45 deg chamfer & 90 deg corners, excludes curved tangent seams; then 60 deg narrows it)
  const selectDialog = page.getByRole('dialog', { name: 'Select menu' });
  const openSelectMenu = async () => {
    if (!(await selectDialog.isVisible())) {
      await page.getByRole('button', { name: 'Select menu' }).click();
      await selectDialog.waitFor({ state: 'visible' });
    }
  };
  const selectBodyPlate = async () => {
    await openSelectMenu();
    await selectDialog.getByRole('button', { name: 'Bodies', exact: true }).click();
    const platePt = await page.evaluate(() => window.__studioScreenOf([0, 0, 30]));
    assert.ok(platePt);
    await page.mouse.click(platePt[0], platePt[1]);
    await page.waitForFunction(() => window.__studioSelection?.selection?.bodies?.includes(0), null, { timeout: 5000 });
  };
  await selectBodyPlate();

  await openSelectMenu();
  const angleInput = selectDialog.getByLabel('Sharp edge dihedral angle threshold');
  assert.equal(await angleInput.inputValue(), '30');

  await selectDialog.getByRole('button', { name: 'Select Sharp Edges' }).click();
  await page.waitForFunction(() => (window.__studioSelection?.selection?.edges?.length ?? 0) > 10, null, { timeout: 5000 });
  const edges30 = await page.evaluate(() => window.__studioSelection.selection.edges.length);
  await page.waitForTimeout(250);
  await saveShot(page, 'shot-1-sharp-edges-30deg.png');

  // Re-target Plate body and test 60 deg threshold dropping 45 deg chamfer seams
  await selectBodyPlate();
  await openSelectMenu();
  await angleInput.fill('60');
  await selectDialog.getByRole('button', { name: 'Select Sharp Edges' }).click();
  await page.waitForFunction(
    prev => {
      const len = window.__studioSelection?.selection?.edges?.length ?? 0;
      return len > 0 && len < prev;
    },
    edges30,
    { timeout: 5000 },
  );
  const edges60 = await page.evaluate(() => window.__studioSelection.selection.edges.length);
  assert.ok(edges60 > 0 && edges60 < edges30, `60 deg (${edges60}) must select fewer sharp edges than 30 deg (${edges30})`);

  // Restore Pick filter to All and close Select menu before Select Other test
  await selectDialog.getByRole('button', { name: 'All', exact: true }).click();

  // Close Select menu and switch to Top view for vertical Select Other ray through Plate -> Lower Bracket -> hidden Inner Core
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  await page.locator('.views').getByRole('button', { name: 'Top', exact: true }).click();
  await page.waitForTimeout(350);

  const stackPt = await page.evaluate(() => window.__studioScreenOf([0, 0, 30]));
  assert.ok(stackPt && Number.isFinite(stackPt[0]));

  // 2a) Right-click -> Select Other... -> hover occluded face & select occluded Lower Bracket (body 1)
  await page.mouse.click(stackPt[0], stackPt[1], { button: 'right' });
  const selectOtherCtxBtn = page.getByRole('menuitem', { name: /Select Other/i });
  await selectOtherCtxBtn.waitFor({ state: 'visible', timeout: 5000 });
  await selectOtherCtxBtn.click();

  const selectOtherMenu = page.getByRole('menu', { name: 'Select Other' });
  await selectOtherMenu.waitFor({ state: 'visible', timeout: 5000 });
  const bracketRow = selectOtherMenu.locator('[role="menuitem"]', { hasText: 'Lower Bracket' }).first();
  await bracketRow.waitFor({ state: 'visible' });
  await bracketRow.hover();
  await page.waitForSelector('.vp-overlay .select-other-preview');
  await page.waitForTimeout(200);
  await saveShot(page, 'shot-2-select-other-occluded.png');

  await bracketRow.click();
  await page.waitForFunction(
    () => window.__studioSelection?.selection?.faces?.some(f => f.body === 1),
    null,
    { timeout: 5000 },
  );

  // 2b) Hold-click (>= 450 ms) opens Select Other & restores/selects hidden Inner Core (body 2)
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  await page.mouse.move(stackPt[0], stackPt[1]);
  await page.mouse.down({ button: 'left' });
  await selectOtherMenu.waitFor({ state: 'visible', timeout: 3000 });
  await page.mouse.up({ button: 'left' });
  await page.waitForTimeout(100);
  assert.equal(await selectOtherMenu.isVisible(), true, 'Select Other menu must remain open after hold-click release');

  const coreRow = selectOtherMenu.locator('[role="menuitem"]', { hasText: 'Inner Core' }).first();
  await coreRow.waitFor({ state: 'visible' });
  await coreRow.click();
  await page.waitForFunction(
    () => window.__studioSelection?.selection?.faces?.some(f => f.body === 2),
    null,
    { timeout: 5000 },
  );

  // 3) Freehand Lasso Selection (replace, Shift-add, Alt-remove) in Iso view
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  await page.locator('.views').getByRole('button', { name: 'Iso', exact: true }).click();
  await page.waitForTimeout(200);
  await page.keyboard.press('f');
  await page.waitForTimeout(400);

  await page.getByRole('button', { name: 'Select menu' }).click();
  await selectDialog.waitFor({ state: 'visible' });
  await selectDialog.getByRole('button', { name: 'Freehand Lasso' }).click();
  assert.equal(await page.getAttribute('.viewport', 'data-drag-select-mode'), 'lasso');
  await page.keyboard.press('Escape');
  await selectDialog.waitFor({ state: 'hidden' });

  const loopForBody = async (corners) => {
    const canvasBox = await page.locator('canvas.vp-canvas').boundingBox();
    assert.ok(canvasBox);
    const pts = await page.evaluate(arr => arr.map(p => window.__studioScreenOf(p)), corners);
    assert.ok(pts.every(p => p && Number.isFinite(p[0]) && Number.isFinite(p[1])));
    const pad = 16;
    const minX = Math.min(...pts.map(p => p[0])) - pad;
    const maxX = Math.max(...pts.map(p => p[0])) + pad;
    const minY = Math.min(...pts.map(p => p[1])) - pad;
    const maxY = Math.max(...pts.map(p => p[1])) + pad;
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const rx = (maxX - minX) * 0.62;
    const ry = (maxY - minY) * 0.62;
    const loop = [];
    for (let i = 0; i <= 14; i++) {
      const a = (i / 14) * Math.PI * 2;
      const px = Math.max(canvasBox.x + 120, Math.min(canvasBox.x + canvasBox.width - 20, cx + rx * Math.cos(a)));
      const py = Math.max(canvasBox.y + 20, Math.min(canvasBox.y + canvasBox.height - 90, cy + ry * Math.sin(a)));
      loop.push([px, py]);
    }
    return loop;
  };

  const cornersA = [[-44, -22, 0], [-28, -22, 0], [-28, -6, 0], [-44, -6, 0], [-44, -22, 12], [-28, -22, 12], [-28, -6, 12], [-44, -6, 12]];
  const cornersB = [[30, 10, 0], [46, 10, 0], [46, 26, 0], [30, 26, 0], [30, 10, 12], [46, 10, 12], [46, 26, 12], [30, 26, 12]];
  const loopA = await loopForBody(cornersA);
  const loopB = await loopForBody(cornersB);

  const lassoPoly = page.locator('.vp-overlay .lasso');
  const drawLasso = async (loop, { shift = false, alt = false, capture = '' } = {}) => {
    const startEl = await page.evaluate(([x, y]) => {
      const el = document.elementFromPoint(x, y);
      return { tag: el?.tagName, cls: el?.className, x, y };
    }, loop[0]);
    if (shift) await page.keyboard.down('Shift');
    if (alt) await page.keyboard.down('Alt');
    await page.mouse.move(loop[0][0], loop[0][1]);
    await page.mouse.down({ button: 'left' });
    for (let i = 1; i < loop.length; i++) {
      await page.mouse.move(loop[i][0], loop[i][1], { steps: 2 });
    }
    try {
      await lassoPoly.waitFor({ state: 'attached', timeout: 4000 });
    } catch (err) {
      const overlayHtml = await page.evaluate(() => document.querySelector('.vp-overlay')?.innerHTML || '');
      throw new Error(`Lasso polygon did not attach (startEl=${JSON.stringify(startEl)}, overlayLen=${overlayHtml.length}): ${err}`);
    }
    if (capture) {
      await page.waitForTimeout(100);
      await saveShot(page, capture);
    }
    await page.mouse.up({ button: 'left' });
    if (alt) await page.keyboard.up('Alt');
    if (shift) await page.keyboard.up('Shift');
    await lassoPoly.waitFor({ state: 'detached', timeout: 3000 });
  };

  // Replace lasso selects Side Block A (body 3)
  await drawLasso(loopA, { capture: 'shot-3-lasso-polygon.png' });
  await page.waitForFunction(
    () => JSON.stringify(window.__studioSelection?.selection?.bodies) === '[3]',
    null,
    { timeout: 5000 },
  );

  // Shift-add lasso adds Side Block B (bodies [3, 4])
  await drawLasso(loopB, { shift: true });
  await page.waitForFunction(
    () => {
      const b = window.__studioSelection?.selection?.bodies ?? [];
      return b.includes(3) && b.includes(4) && b.length === 2;
    },
    null,
    { timeout: 5000 },
  );

  // Alt-remove lasso removes Side Block A (leaving only [4])
  await drawLasso(loopA, { alt: true });
  await page.waitForFunction(
    () => JSON.stringify(window.__studioSelection?.selection?.bodies) === '[4]',
    null,
    { timeout: 5000 },
  );

  assert.deepEqual(consoleErrors, [], `Expected zero console errors, got: ${consoleErrors.join('; ')}`);
  assert.deepEqual(pageErrors, [], `Expected zero page errors, got: ${pageErrors.join('; ')}`);
  console.log(JSON.stringify({ ok: true, port, backend, edges30, edges60 }));
} finally {
  await browser.close().catch(() => {});
  await server?.close().catch(() => {});
  rmSync(tempDir, { recursive: true, force: true });
}
