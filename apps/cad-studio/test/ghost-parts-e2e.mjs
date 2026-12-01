import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const root = resolve(dirname(new URL(import.meta.url).pathname), '..');
const pwDir = '/Users/user/.npm/_npx/31e32ef8478fbf80/node_modules/playwright-core';
const chromePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const { chromium } = createRequire(join(pwDir, 'package.json'))('playwright-core');
const { createServer } = await import('vite');

const port = Number(process.env.CAD_E2E_PORT || 5228);
const shotDir = process.env.CAD_E2E_SHOT_DIR || '';
if (shotDir) mkdirSync(shotDir, { recursive: true });

function buildEnclosureSceneDoc() {
  return {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: {},
    nodes: [
      { kind: 'sketch', profile: 'rectangle', min: [-38, -28], max: [38, 28], id: 'n0' },
      { kind: 'extrude', sketch: 0, height: 34, id: 'n1' },
      { kind: 'sketch', profile: 'rectangle', min: [-22, -14], max: [22, 14], id: 'n2' },
      { kind: 'extrude', sketch: 2, from: 5, height: 9, id: 'n3' },
    ],
    outputs: {
      b1: { node: 1, side: 'solid' },
      b3: { node: 3, side: 'solid' },
    },
    bodies: {
      b1: { name: 'Housing Cover', color: '#4f6d8c' },
      b3: { name: 'Interior PCB', color: '#2a9d8f' },
    },
    nextId: 4,
    instances: [
      {
        id: 'p1',
        name: 'Core Module',
        position: [0, 0, 14],
        rotation: [0, 0, 0],
        doc: {
          format: 'barocss-cad-model',
          schema: 3,
          units: 'mm',
          parameters: {},
          nodes: [
            { kind: 'sketch', profile: 'rectangle', min: [-8, -6], max: [8, 6], id: 'n0' },
            { kind: 'extrude', sketch: 0, from: 0, height: 8, id: 'n1' },
          ],
          outputs: { b1: { node: 1, side: 'solid' } },
          bodies: { b1: { name: 'Regulator Block', color: '#e76f51' } },
          nextId: 2,
        },
      },
    ],
  };
}

const tempDir = mkdtempSync(join(tmpdir(), 'cad-ghost-1211-'));
const sceneFile = join(tempDir, 'enclosure-assembly.bcad');
writeFileSync(sceneFile, JSON.stringify(buildEnclosureSceneDoc()));

const server = await createServer({
  root,
  configFile: join(root, 'vite.config.ts'),
  server: { host: '127.0.0.1', port, strictPort: true },
  logLevel: 'silent',
});
await server.listen();
const url = `http://127.0.0.1:${port}/?backend=webgpu`;

const browser = await chromium.launch({
  executablePath: chromePath,
  headless: true,
  args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
});

const consoleErrors = [];
const pageErrors = [];

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  page.on('dialog', d => d.accept());
  page.on('console', msg => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', err => pageErrors.push(String(err)));

  await page.goto(url, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => Boolean(window.__studioDoc && window.__studioScreenOf && window.__studioViewer), null, { timeout: 30000 });

  const isWebGpu = await page.evaluate(() => Boolean(window.__studioViewer));
  assert.equal(isWebGpu, true, 'Chrome Metal WebGPU viewer must initialize');

  await page.evaluate(() => { window.__ghostPrevDoc = window.__studioDoc; });
  await page.setInputFiles('input[aria-label="Model file"]', sceneFile);
  await page.waitForFunction(
    () => window.__studioDoc !== window.__ghostPrevDoc
      && window.__studioDoc?.bodies?.b1?.name === 'Housing Cover'
      && window.__studioFresh === true
      && window.__studioBodies?.()?.bodies?.length === 2,
    null,
    { timeout: 30000 },
  );

  // Fit enclosure in view and wait for render frame
  await page.keyboard.press('f');
  await page.waitForTimeout(450);

  // 1. Initially clicking center of housing top surface picks Housing Cover (body 0 face or body)
  const topHitPt = await page.evaluate(() => window.__studioScreenOf([0, 0, 34]));
  assert.ok(topHitPt && Number.isFinite(topHitPt[0]), 'Housing top projection must succeed');
  await page.mouse.click(topHitPt[0], topHitPt[1]);
  await page.waitForFunction(
    () => {
      const sel = window.__studioSelection?.selection;
      return sel?.bodies?.includes(0) || sel?.faces?.some(f => f.body === 0) || sel?.edges?.some(e => e.body === 0);
    },
    null,
    { timeout: 10000 },
  );

  // 2. Toggle Ghost pass-through and set Per-Body Opacity to 30% in Inspector
  const ghostCheckbox = page.locator('input[aria-label="Ghost pass-through"]');
  await ghostCheckbox.check();
  await page.waitForFunction(() => window.__studioDoc?.bodies?.b1?.ghost === true, null, { timeout: 5000 });

  const opacitySlider = page.locator('input[aria-label="Body opacity"]');
  await opacitySlider.evaluate(el => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(el, '30');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.waitForFunction(() => Math.abs((window.__studioDoc?.bodies?.b1?.opacity ?? 1) - 0.3) < 0.01, null, { timeout: 5000 });

  // Clear selection first, then click THROUGH the translucent 30% Housing Cover onto the Interior PCB (body 1)
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  const innerPcbPt = await page.evaluate(() => window.__studioScreenOf([15, 0, 14]));
  assert.ok(innerPcbPt && Number.isFinite(innerPcbPt[0]));
  await page.mouse.move(innerPcbPt[0], innerPcbPt[1]);
  await page.waitForTimeout(150);
  await page.mouse.click(innerPcbPt[0], innerPcbPt[1]);
  await page.waitForFunction(
    () => window.__studioSelection?.selection?.bodies?.includes(1)
      || (window.__studioSelection?.selection?.faces ?? []).some(f => f.body === 1),
    null,
    { timeout: 10000 },
  );
  await page.waitForTimeout(350);

  // Verify Ghosted Housing Cover is still included in Viewer scene as pickTransparent & !pickable
  const ghostMeshState = await page.evaluate(() => {
    const meshes = window.__studioViewer?.meshList ?? [];
    const ghosted = meshes.find(m => m.geometry?.topology === 'triangles' && !m.pickable && m.pickTransparent && m.visible);
    return ghosted ? { opacity: ghosted.material.opacity, pickable: ghosted.pickable, pickTransparent: ghosted.pickTransparent, visible: ghosted.visible } : null;
  });
  assert.ok(ghostMeshState && Math.abs(ghostMeshState.opacity - 0.3) < 0.02, `Expected 0.3 ghost mesh opacity, got ${JSON.stringify(ghostMeshState)}`);

  // Ensure Outliner row for Housing Cover shows ghost state & 30% badge cleanly
  const outlinerHtml = await page.locator('.outliner, .left-tree-panel').first().innerHTML();
  assert.match(outlinerHtml, /30%/);
  assert.match(outlinerHtml, /ghost-obj/);

  if (shotDir) {
    await page.screenshot({ path: join(shotDir, '01-ghost-pass-through-interior-selected.png') });
  }

  // 3. Isolate Interior PCB with Wireframe Context for Housing Cover
  const displayBtn = page.locator('button[aria-label="Display and previews"]');
  await displayBtn.click();
  await page.locator('select[aria-label="Isolate context"]').selectOption('wireframe');
  await page.locator('button[aria-label="Isolate selection"]').click();
  await displayBtn.click();
  await page.waitForTimeout(350);

  const wireContextState = await page.evaluate(() => {
    const meshes = window.__studioViewer?.meshList ?? [];
    const tris = meshes.filter(m => m.geometry?.topology === 'triangles');
    return tris.map(m => ({ visible: m.visible, pickable: m.pickable }));
  });
  assert.ok(wireContextState.some(m => !m.visible), 'Wireframe context must hide context body triangle surface');
  if (shotDir) {
    await page.screenshot({ path: join(shotDir, '02-isolate-wireframe-context.png') });
  }

  // Restore from isolation back to normal view
  await displayBtn.click();
  await page.locator('button[aria-label="Restore view"]').click();
  await displayBtn.click();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);

  // 4. Test Show Hidden Body Under Cursor: Hide Housing Cover, Peek with Shift+H, Restore with Alt+H
  await page.locator('button[aria-label="Hide body"], button[aria-label="Show body"]').first().click();
  await page.waitForFunction(() => window.__studioDoc?.bodies?.b1?.hidden === true, null, { timeout: 5000 });
  await page.waitForTimeout(250);

  // Move cursor over Housing Cover corner (outside Interior PCB footprint) so ray hits hidden Housing Cover
  const coverEdgePt = await page.evaluate(() => window.__studioScreenOf([30, 20, 34]));
  assert.ok(coverEdgePt);
  await page.mouse.move(coverEdgePt[0], coverEdgePt[1]);
  await page.waitForTimeout(150);

  // Hold Shift+H to preview (Peek) hidden Housing Cover
  await page.keyboard.down('Shift');
  await page.keyboard.down('KeyH');
  await page.waitForSelector('[data-peek-hidden="hidden"]', { timeout: 5000 });
  const peekText = await page.locator('[data-peek-hidden="hidden"]').textContent();
  assert.match(peekText ?? '', /Housing Cover/, 'Peek banner must display readable body name');
  await page.waitForTimeout(250);
  if (shotDir) {
    await page.screenshot({ path: join(shotDir, '03-peek-hidden-under-cursor.png') });
  }
  await page.keyboard.up('KeyH');
  await page.keyboard.up('Shift');
  await page.waitForTimeout(150);

  // Press Alt+H to immediately restore hidden/ghost Housing Cover under cursor
  await page.keyboard.down('Alt');
  await page.keyboard.press('KeyH');
  await page.keyboard.up('Alt');
  await page.waitForFunction(
    () => !window.__studioDoc?.bodies?.b1?.hidden && !window.__studioDoc?.bodies?.b1?.ghost,
    null,
    { timeout: 5000 },
  );
  // Click restored translucent (30% non-ghost) Housing Cover to verify non-ghost opacity stays pickable
  await page.mouse.click(coverEdgePt[0], coverEdgePt[1]);
  await page.waitForFunction(
    () => {
      const sel = window.__studioSelection?.selection;
      return sel?.bodies?.includes(0) || sel?.faces?.some(f => f.body === 0) || sel?.edges?.some(e => e.body === 0);
    },
    null,
    { timeout: 5000 },
  );
  await page.waitForTimeout(250);
  if (shotDir) {
    await page.screenshot({ path: join(shotDir, '04-restored-housing.png') });
  }

  // Assert zero uncaught errors in WebGPU rendering/UI
  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`);
  assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join('; ')}`);
  console.log(JSON.stringify({ ok: true, ghostMeshState, wireContextStateCount: wireContextState.length, port }));
} finally {
  await browser.close();
  await server.close();
  rmSync(tempDir, { recursive: true, force: true });
}
