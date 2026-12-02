// Real Chrome Metal WebGPU Studio verification for #1329:
// - Double-clicking an extruded or filleted 3D face opens its originating feature editor (base-feature falls back safely)
// - Clicking/double-clicking 3D sketch dimension callouts opens inline editor, Escape cancels, committing value/expression rebuilds solid in 1 Undo/Redo step
// Usage:
//   PW_DIR=/Users/user/.cache/barocss-playwright/node_modules/playwright \
//   CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
//   node test/direct-dim-and-dblclick-face-browser.mjs [out-dir]
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = 5287;
const HOST = '127.0.0.1';
const BASE_URL = process.env.PREVIEW_URL ?? `http://${HOST}:${PORT}/`;
const PW_DIR = process.env.PW_DIR ?? '/Users/user/.cache/barocss-playwright/node_modules/playwright';
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const APP_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = resolve(process.argv[2] ?? join(tmpdir(), 'cad-studio-1329-shots'));

const { chromium } = createRequire(join(PW_DIR, 'package.json'))('playwright');

function wait(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function waitForHttp(url, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {}
    await wait(200);
  }
  throw new Error(`Preview server did not respond at ${url} within ${timeoutMs}ms`);
}

function startPreviewServer() {
  const proc = spawn(
    process.execPath,
    [resolve(APP_DIR, '../../node_modules/vite/bin/vite.js'), 'preview', '--host', HOST, '--port', String(PORT), '--strictPort'],
    { cwd: APP_DIR, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let stderr = '';
  proc.stderr.on('data', d => { stderr += d.toString(); });
  return {
    proc,
    stop: async () => {
      if (proc.exitCode !== null) return;
      proc.kill('SIGTERM');
      await new Promise(resolveStop => {
        const timer = setTimeout(() => {
          if (proc.exitCode === null) proc.kill('SIGKILL');
          resolveStop();
        }, 3000);
        proc.once('exit', () => { clearTimeout(timer); resolveStop(); });
      });
    },
    stderr: () => stderr,
  };
}

function boxDoc(w = 60, d = 40, h = 20, parameters = { W: 50 }) {
  return {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters,
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [-w / 2, -d / 2], max: [w / 2, d / 2] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: h },
    ],
    outputs: {},
    nextId: 2,
  };
}

function filletedBoxDoc() {
  return {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: {},
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [-30, -20], max: [30, 20] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 24 },
      {
        id: 'n2',
        kind: 'fillet',
        parent: { node: 1, side: 'solid' },
        edges: ['n1.side0|n1.top', 'n1.side1|n1.top', 'n1.side2|n1.top', 'n1.side3|n1.top'],
        radius: 6,
      },
    ],
    outputs: {},
    nextId: 3,
  };
}

function meshBoxDoc() {
  // Non-editable mesh cuboid [-25..25, -15..15, 0..15]
  const x0 = -25, x1 = 25, y0 = -15, y1 = 15, z0 = 0, z1 = 15;
  const positions = [
    x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0,
    x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1,
  ];
  const indices = [
    0, 2, 1, 0, 3, 2,
    4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,
    1, 2, 6, 1, 6, 5,
    2, 3, 7, 2, 7, 6,
    3, 0, 4, 3, 4, 7,
  ];
  return {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: {},
    nodes: [{ id: 'n0', kind: 'mesh', name: 'MeshBox', unit: 'mm', positions, indices }],
    outputs: {},
    nextId: 1,
  };
}

async function loadDocFile(page, tmpDir, name, doc, expectedBoundsPrefix = '') {
  const filePath = join(tmpDir, name);
  const stem = name.replace(/\.bcad$/, '');
  writeFileSync(filePath, JSON.stringify(doc));
  await page.setInputFiles('input[aria-label="Model file"]', filePath);
  try {
    await page.waitForFunction(
      ({ stem, boundsPrefix }) => {
        const text = document.body.innerText ?? '';
        const historyCount = document.querySelectorAll('[aria-label="History"] .hs').length;
        const hasTitle = text.includes(stem)
          || [...document.querySelectorAll('input')].some(inp => (inp.value ?? '').includes(stem));
        const hasBody = /PART\s*·\s*1 body/.test(text);
        const hasBounds = !boundsPrefix || text.includes(boundsPrefix);
        return hasTitle && hasBody && hasBounds && historyCount >= 1;
      },
      { stem, boundsPrefix: expectedBoundsPrefix },
      { timeout: 25000 },
    );
  } catch (err) {
    const diag = await page.evaluate(() => ({
      historyCount: document.querySelectorAll('[aria-label="History"] .hs').length,
      treeText: document.querySelector('.left-tree-panel, [aria-label="Model tree"], .outliner')?.textContent ?? '',
      bodySample: (document.body.innerText ?? '').slice(0, 500),
    })).catch(() => ({}));
    throw new Error(`${String(err)} | diag=${JSON.stringify(diag)}`);
  }
  await wait(450);
}

async function fitIso(page) {
  await page.locator('button:text-is("Iso")').click();
  await page.keyboard.press('f');
  await wait(450);
}

async function readSelectionPanelText(page) {
  const panels = await page.locator('[aria-label="Selection"], .props').allInnerTexts();
  return panels.join('\n');
}

async function readPartBounds(page) {
  const text = (await page.locator('.props').allInnerTexts()).join('\n');
  const m = /Bounds\s*([\d.]+)\s*×\s*([\d.]+)\s*×\s*([\d.]+)/.exec(text);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

async function readPartMass(page) {
  const text = (await page.locator('.props').allInnerTexts()).join('\n');
  const m = /Mass\s*([\d,.]+)\s*g/.exec(text);
  return m ? Number(m[1].replace(/,/g, '')) : NaN;
}

async function canvasBox(page) {
  const box = await page.locator('.viewport canvas').first().boundingBox();
  assert.ok(box && box.width > 100 && box.height > 100, 'viewport canvas must have non-empty bounds');
  return box;
}

async function doubleClickUntilFeatureEditor(page, box, points, predicate) {
  for (const [rx, ry] of points) {
    const x = box.x + box.width * rx;
    const y = box.y + box.height * ry;
    await page.mouse.move(x, y);
    await page.mouse.dblclick(x, y);
    await wait(300);
    const panel = await readSelectionPanelText(page);
    if (predicate(panel)) return panel;
  }
  return await readSelectionPanelText(page);
}

async function clickBadge(page, locator, double = false) {
  await locator.waitFor({ state: 'visible', timeout: 10000 });
  const box = await locator.boundingBox();
  assert.ok(box && box.width > 5 && box.height > 5, 'badge must have measurable screen box');
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  if (double) await page.mouse.dblclick(cx, cy);
  else await page.mouse.click(cx, cy);
}

async function run() {
  mkdirSync(OUT_DIR, { recursive: true });
  const tmpDir = mkdtempSync(join(tmpdir(), 'cad-studio-1329-docs-'));
  const server = process.env.PREVIEW_URL ? null : startPreviewServer();
  let browser = null;

  try {
    if (server) {
      await waitForHttp(BASE_URL, 25000);
    }
    browser = await chromium.launch({
      executablePath: CHROME,
      headless: true,
      args: ['--enable-unsafe-webgpu'],
    });
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
    });
    const page = await context.newPage();

    const errors = [];
    page.on('pageerror', err => errors.push(`pageerror: ${String(err)}`));
    page.on('console', msg => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });
    page.on('dialog', d => d.accept());

    try {
    const logStep = msg => console.error(`[#1329 browser] ${msg}`);

    logStep(`goto ${BASE_URL}`);
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForSelector('.viewport[data-renderer="webgpu"] canvas', { timeout: 25000 });
    const rendererBackend = await page.locator('.viewport').getAttribute('data-renderer');
    assert.equal(rendererBackend, 'webgpu', `expected Chrome Metal WebGPU renderer, got ${rendererBackend}`);

    // 1. Load parametric Box doc (width 60, depth 40, height 20, parameter W = 50)
    logStep('load box-60x40x20.bcad');
    await loadDocFile(page, tmpDir, 'box-60x40x20.bcad', boxDoc(60, 40, 20, { W: 50 }), '60 × 40 × 20');
    await fitIso(page);
    const vpBox = await canvasBox(page);

    // Double-click the extruded box face -> opens Extrude feature editor & displays 3D sketch dimension badges
    logStep('double-click extruded box face');
    const panelAfterBoxDblClick = await doubleClickUntilFeatureEditor(
      page,
      vpBox,
      [
        [0.5, 0.5],
        [0.5, 0.44],
        [0.45, 0.52],
        [0.55, 0.52],
      ],
      txt => txt.includes('EDIT FEATURE') && /Distance|Width|Extrude/i.test(txt),
    );
    assert.match(panelAfterBoxDblClick, /EDIT FEATURE/);
    assert.match(panelAfterBoxDblClick, /Distance|Width|Extrude/i);

    const widthBadge = page.locator('[data-model-dim-key="rect:width"]');
    const depthBadge = page.locator('[data-model-dim-key="rect:depth"]');
    await widthBadge.waitFor({ state: 'visible', timeout: 10000 });
    await depthBadge.waitFor({ state: 'visible', timeout: 10000 });
    assert.equal((await widthBadge.textContent())?.trim(), '60');
    assert.equal((await depthBadge.textContent())?.trim(), '40');
    const boundsBefore = await readPartBounds(page);
    assert.deepEqual(boundsBefore, [60, 40, 20]);
    const massBefore = await readPartMass(page);
    assert.ok(massBefore > 0, `expected positive mass, got ${massBefore}`);

    await page.screenshot({ path: join(OUT_DIR, '01-dblclick-extrude-face-and-3d-dims.png') });

    // 2. Escape-cancel workflow on 3D dimension inline editor
    logStep('double-click 3D width badge + Escape cancel');
    await clickBadge(page, widthBadge, true);
    const dimInput = page.locator('.model-dim-editor input.model-dim-input');
    await dimInput.waitFor({ state: 'visible', timeout: 5000 });
    await dimInput.fill('999');
    await dimInput.press('Escape');
    await dimInput.waitFor({ state: 'hidden', timeout: 5000 });
    assert.equal((await widthBadge.textContent())?.trim(), '60');
    assert.deepEqual(await readPartBounds(page), [60, 40, 20]);

    // 3. Direct-edit 3D width dimension with parameter expression "W * 2" (= 100 mm)
    logStep('click 3D width badge + commit "W * 2"');
    await clickBadge(page, widthBadge, false);
    await dimInput.waitFor({ state: 'visible', timeout: 5000 });
    await dimInput.fill('W * 2');
    await page.locator('.model-dim-preview').waitFor({ state: 'visible', timeout: 5000 });
    const previewText = await page.locator('.model-dim-preview').innerText();
    assert.match(previewText, /100/);
    await page.screenshot({ path: join(OUT_DIR, '02-3d-dim-inline-expression-editor.png') });

    await dimInput.press('Enter');
    await dimInput.waitFor({ state: 'hidden', timeout: 5000 });
    await page.waitForFunction(
      () => document.querySelector('[data-model-dim-key="rect:width"]')?.textContent?.trim() === '100',
      null,
      { timeout: 15000 },
    );
    await wait(350);
    const boundsAfterExpr = await readPartBounds(page);
    assert.deepEqual(boundsAfterExpr, [100, 40, 20]);
    await page.screenshot({ path: join(OUT_DIR, '03-3d-dim-committed-live-rebuild.png') });

    // 4. Single-step Undo & Redo
    logStep('verify single-step Undo and Redo');
    await page.locator('button[aria-label="Undo"]').click({ timeout: 5000 });
    await page.waitForFunction(
      () => document.querySelector('[data-model-dim-key="rect:width"]')?.textContent?.trim() === '60',
      null,
      { timeout: 15000 },
    );
    await wait(350);
    assert.deepEqual(await readPartBounds(page), [60, 40, 20]);
    await page.screenshot({ path: join(OUT_DIR, '04-undo-restored-original-solid.png') });

    await page.locator('button[aria-label="Redo"]').click({ timeout: 5000 });
    await page.waitForFunction(
      () => document.querySelector('[data-model-dim-key="rect:width"]')?.textContent?.trim() === '100',
      null,
      { timeout: 15000 },
    );
    await wait(300);
    assert.deepEqual(await readPartBounds(page), [100, 40, 20]);
    // Undo back to clean state before opening next doc
    await page.locator('button[aria-label="Undo"]').click({ timeout: 5000 });
    await wait(250);

    // 5. Double-click Fillet round face -> opens Fillet editor directly!
    logStep('load filleted-box.bcad + double-click fillet face');
    await loadDocFile(page, tmpDir, 'filleted-box.bcad', filletedBoxDoc(), '60 × 40 × 24');
    await fitIso(page);
    const filletVp = await canvasBox(page);
    const filletPanel = await doubleClickUntilFeatureEditor(
      page,
      filletVp,
      [
        [0.5, 0.36],
        [0.52, 0.39],
        [0.48, 0.39],
        [0.54, 0.42],
        [0.46, 0.42],
        [0.5, 0.43],
        [0.55, 0.46],
        [0.45, 0.46],
        [0.5, 0.34],
        [0.57, 0.48],
        [0.43, 0.48],
        [0.39, 0.46],
        [0.61, 0.46],
        [0.5, 0.38],
      ],
      txt => txt.includes('EDIT FEATURE') && /Fillet|Radius/i.test(txt),
    );
    assert.match(filletPanel, /EDIT FEATURE/);
    assert.match(filletPanel, /Fillet|Radius/i);
    await page.screenshot({ path: join(OUT_DIR, '05-dblclick-fillet-face-opens-fillet-editor.png') });

    // 6. Graceful fallback on frozen base-feature / non-editable mesh -> no feature editor opens
    await loadDocFile(page, tmpDir, 'mesh-fallback.bcad', meshBoxDoc(), '50 × 30 × 15');
    await fitIso(page);
    const rhBox = await canvasBox(page);
    await page.mouse.dblclick(rhBox.x + rhBox.width * 0.5, rhBox.y + rhBox.height * 0.5);
    await wait(300);
    const frozenPanel = await readSelectionPanelText(page);
    assert.equal(frozenPanel.includes('EDIT FEATURE'), false, 'non-editable mesh/base-feature face must not open EDIT FEATURE');

    assert.deepEqual(errors, [], `Expected 0 Chrome/WebGPU errors, got:\n${errors.join('\n')}`);
    console.log(JSON.stringify({
      ok: true,
      url: BASE_URL,
      renderer: rendererBackend,
      boundsBefore,
      boundsAfterExpr,
      shotsDir: OUT_DIR,
      errors: errors.length,
    }, null, 2));
    } catch (innerErr) {
      await page.screenshot({ path: join(OUT_DIR, '00-failure-diagnostic.png') }).catch(() => {});
      throw innerErr;
    }
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (server) await server.stop();
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
