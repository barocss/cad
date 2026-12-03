// Real Chrome Metal WebGPU Studio verification for #1328:
// 1. Inline parameter creation (`boxW = 60`) inside 3D direct dimension & 2D sketch dimension
// 2. Click-to-Reference (`boxW / 2`) while editing a second dimension without losing focus/blurring
// 3. Live rebuild when `boxW` changes (`80` -> `80 x 40 x 20`) + Parameters panel & 'Used by' reverse lookup
// 4. Single-step Undo / Redo + 2D Sketch inline parameter & Click-to-Reference finish + 0 console/WebGPU errors
// Usage:
//   PW_DIR=/Users/user/.cache/barocss-playwright/node_modules/playwright \
//   CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
//   node test/inline-param-and-click-ref-browser.mjs [out-dir]
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = 5290;
const HOST = '127.0.0.1';
const BASE_URL = process.env.PREVIEW_URL ?? `http://${HOST}:${PORT}/`;
const PW_DIR = process.env.PW_DIR ?? '/Users/user/.cache/barocss-playwright/node_modules/playwright';
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const APP_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = resolve(process.argv[2] ?? join(tmpdir(), 'cad-studio-1328-shots'));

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

function initialBoxDoc(w = 40, d = 30, h = 20) {
  return {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: {},
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [-w / 2, -d / 2], max: [w / 2, d / 2] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: h },
    ],
    outputs: {},
    nextId: 2,
  };
}

function polygonSketchBoxDoc() {
  return {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: {},
    nodes: [
      {
        id: 'n0',
        kind: 'sketch',
        profile: 'loop',
        segments: [
          { kind: 'line', start: [0, 0] },
          { kind: 'line', start: [40, 0] },
          { kind: 'line', start: [40, 30] },
          { kind: 'line', start: [0, 30] },
        ],
        outline: {
          points: [[0, 0], [40, 0], [40, 30], [0, 30]],
          bulges: [0, 0, 0, 0],
          lengths: { 0: 40, 1: 30 },
          hv: { h: [0, 2], v: [1, 3] },
          ids: ['e0', 'e1', 'e2', 'e3'],
        },
      },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 20 },
    ],
    outputs: {},
    nextId: 2,
  };
}

async function loadDocFile(page, tmpDir, name, doc, expectedBoundsPrefix = '') {
  const filePath = join(tmpDir, name);
  const stem = name.replace(/\.bcad$/, '');
  writeFileSync(filePath, JSON.stringify(doc));
  await page.setInputFiles('input[aria-label="Model file"]', filePath);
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
  await wait(400);
}

async function fitIso(page) {
  await page.locator('button:text-is("Iso")').click();
  await page.keyboard.press('f');
  await wait(450);
}

async function readPartBounds(page) {
  const text = (await page.locator('.props').allInnerTexts()).join('\n');
  const m = /Bounds\s*([\d.]+)\s*×\s*([\d.]+)\s*×\s*([\d.]+)/.exec(text);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

async function readSelectionPanelText(page) {
  const panels = await page.locator('[aria-label="Selection"], .props').allInnerTexts();
  return panels.join('\n');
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
  assert.ok(box && box.width > 4 && box.height > 4, 'badge must have measurable screen box');
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  if (double) await page.mouse.dblclick(cx, cy);
  else await page.mouse.click(cx, cy);
}

async function frameDimsInView(page, widthBadge, depthBadge) {
  await fitIso(page);
  const box = await canvasBox(page);
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
  await page.mouse.wheel(0, 360);
  await wait(350);
  if (!(await widthBadge.isVisible()) || !(await depthBadge.isVisible())) {
    await doubleClickUntilFeatureEditor(
      page,
      box,
      [[0.5, 0.5], [0.5, 0.44], [0.45, 0.52], [0.55, 0.52]],
      txt => txt.includes('EDIT FEATURE'),
    );
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
    await page.mouse.wheel(0, 320);
    await wait(300);
  }
  await widthBadge.waitFor({ state: 'visible', timeout: 10000 });
  await depthBadge.waitFor({ state: 'visible', timeout: 10000 });
}

async function run() {
  mkdirSync(OUT_DIR, { recursive: true });
  const tmpDir = mkdtempSync(join(tmpdir(), 'cad-studio-1328-docs-'));
  const server = process.env.PREVIEW_URL ? null : startPreviewServer();
  let browser = null;

  try {
    if (server) await waitForHttp(BASE_URL, 25000);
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

    const logStep = msg => console.error(`[#1328 browser] ${msg}`);
    logStep(`goto ${BASE_URL}`);
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForSelector('.viewport[data-renderer="webgpu"] canvas', { timeout: 25000 });
    const rendererBackend = await page.locator('.viewport').getAttribute('data-renderer');
    assert.equal(rendererBackend, 'webgpu', `expected Chrome Metal WebGPU renderer, got ${rendererBackend}`);

    // 1. Load 40x30x20 extruded box and double-click face to reveal 3D direct dimensions
    logStep('load box-40x30x20.bcad and open 3D direct dimensions');
    await loadDocFile(page, tmpDir, 'box-40x30x20.bcad', initialBoxDoc(40, 30, 20), '40 × 30 × 20');
    await fitIso(page);
    const vpBox = await canvasBox(page);
    const panelAfterDblClick = await doubleClickUntilFeatureEditor(
      page,
      vpBox,
      [[0.5, 0.5], [0.5, 0.44], [0.45, 0.52], [0.55, 0.52]],
      txt => txt.includes('EDIT FEATURE') && /Distance|Width|Extrude/i.test(txt),
    );
    assert.match(panelAfterDblClick, /EDIT FEATURE/);
    // Nudge zoom out & slightly up-tilt so 3D badges sit cleanly above bottom context-chip bar
    await page.mouse.move(vpBox.x + vpBox.width * 0.5, vpBox.y + vpBox.height * 0.5);
    await page.mouse.wheel(0, 220);
    await wait(350);

    const widthBadge = page.locator('[data-model-dim-key="rect:width"]');
    const depthBadge = page.locator('[data-model-dim-key="rect:depth"]');
    await widthBadge.waitFor({ state: 'visible', timeout: 10000 });
    await depthBadge.waitFor({ state: 'visible', timeout: 10000 });
    assert.equal((await widthBadge.textContent())?.trim(), '40');
    assert.equal((await depthBadge.textContent())?.trim(), '30');

    // 2. Inline Parameter Creation: type `boxW = 60` directly inside 3D width dimension
    logStep('type `boxW = 60` inline inside 3D width dimension');
    const wbBox = await widthBadge.boundingBox();
    const diagBefore = await page.evaluate(({ x, y }) => {
      const hit = document.elementFromPoint(x, y);
      return {
        hitTag: hit?.tagName,
        hitClass: hit?.getAttribute('class'),
        hitClosestDim: hit?.closest('[data-model-dim-key]')?.getAttribute('data-model-dim-key'),
        activeTag: document.activeElement?.tagName,
        activeAria: document.activeElement?.getAttribute('aria-label'),
      };
    }, { x: wbBox.x + wbBox.width / 2, y: wbBox.y + wbBox.height / 2 });
    logStep(`widthBadge hit diag: ${JSON.stringify(diagBefore)}`);
    await clickBadge(page, widthBadge, false);
    const dimInput = page.locator('.model-dim-editor input.model-dim-input');
    try {
      await dimInput.waitFor({ state: 'visible', timeout: 5000 });
    } catch (e) {
      const diagAfter = await page.evaluate(() => ({
        editors: document.querySelectorAll('[data-model-dim-editor]').length,
        overlayChildren: [...(document.querySelector('.viewport')?.children ?? [])].map(el => el.className),
        activeAria: document.activeElement?.getAttribute('aria-label'),
        hasFocusedExpr: !!document.querySelector('[data-expression-input="true"]'),
      }));
      throw new Error(`${String(e)} | after=${JSON.stringify(diagAfter)}`);
    }
    await dimInput.fill('boxW = 60');
    await page.locator('.model-dim-preview').waitFor({ state: 'visible', timeout: 5000 });
    assert.match(await page.locator('.model-dim-preview').innerText(), /boxW\s*=\s*60/);
    await page.screenshot({ path: join(OUT_DIR, '01-inline-param-boxW-typing.png') });

    await dimInput.press('Enter');
    await dimInput.waitFor({ state: 'hidden', timeout: 5000 });
    await page.waitForFunction(
      () => document.querySelector('[data-model-dim-key="rect:width"]')?.textContent?.trim() === '60'
        && document.querySelector('[data-model-dim-key="rect:width"]')?.getAttribute('data-model-dim-param') === 'boxW',
      null,
      { timeout: 15000 },
    );
    await wait(350);
    assert.deepEqual(await readPartBounds(page), [60, 30, 20]);
    await page.screenshot({ path: join(OUT_DIR, '02-boxW-created-and-solid-resized.png') });

    // 3. Click-to-Reference: open second dimension `rect:depth`, click `rect:width` badge -> `boxW`, then type ` / 2`
    logStep('open 3D depth dim and click `rect:width` badge to insert `boxW` at caret -> `boxW / 2`');
    await frameDimsInView(page, widthBadge, depthBadge);
    await clickBadge(page, depthBadge, false);
    await dimInput.waitFor({ state: 'visible', timeout: 5000 });
    await clickBadge(page, widthBadge, false);
    // Input must retain focus and receive `boxW` without closing/committing
    const afterClickVal = await dimInput.inputValue();
    assert.equal(afterClickVal, 'boxW', `expected click-to-reference to insert "boxW", got "${afterClickVal}"`);
    const stillFocused = await page.evaluate(() => document.activeElement === document.querySelector('.model-dim-editor input.model-dim-input'));
    assert.equal(stillFocused, true, 'active dimension editor must keep focus after Click-to-Reference');
    await page.keyboard.type(' / 2');
    await wait(150);
    assert.equal(await dimInput.inputValue(), 'boxW / 2');
    assert.match(await page.locator('.model-dim-preview').innerText(), /30/);
    await page.screenshot({ path: join(OUT_DIR, '03-click-to-reference-boxW-div-2.png') });

    await dimInput.press('Enter');
    await dimInput.waitFor({ state: 'hidden', timeout: 5000 });
    await page.waitForFunction(
      () => document.querySelector('[data-model-dim-key="rect:depth"]')?.getAttribute('data-model-dim-expr') === 'boxW / 2',
      null,
      { timeout: 15000 },
    );
    await wait(300);

    // 4. Verify Parameters panel, 'Used by' reverse lookup, and live rebuild when changing `boxW` -> `80`
    logStep('open Parameters panel, verify Used by & change boxW -> 80');
    await page.keyboard.press('Escape');
    await wait(250);
    await page.locator('button[aria-label="Parameters"]').click();
    const paramsPanel = page.locator('aside[aria-label="Parameters panel"]');
    await paramsPanel.waitFor({ state: 'visible', timeout: 8000 });
    const boxWValueInput = paramsPanel.getByLabel('Value of boxW', { exact: true });
    await boxWValueInput.waitFor({ state: 'visible', timeout: 5000 });
    assert.equal(await boxWValueInput.inputValue(), '60');
    const usedByBtn = paramsPanel.getByLabel('Used by references for boxW', { exact: true });
    await usedByBtn.waitFor({ state: 'visible', timeout: 5000 });
    await usedByBtn.click();
    await wait(250);
    assert.match(await paramsPanel.innerText(), /Sketch|rect/i);
    await page.screenshot({ path: join(OUT_DIR, '04-parameters-panel-and-used-by.png') });

    await boxWValueInput.fill('80');
    await boxWValueInput.press('Enter');
    await page.waitForFunction(
      () => {
        const inp = document.querySelector('aside[aria-label="Parameters panel"] input[aria-label="Value of boxW"]');
        return inp instanceof HTMLInputElement && inp.value === '80';
      },
      null,
      { timeout: 10000 },
    );
    await wait(450);

    // Close Parameters panel cleanly and double-click solid again to confirm both 3D dimensions & bounds updated live to 80 and 40
    await page.locator('[aria-label="Close parameters"]').click();
    await wait(350);
    await page.waitForFunction(
      () => /Bounds\s*80\s*×\s*40\s*×\s*20/.test(document.body.innerText ?? ''),
      null,
      { timeout: 15000 },
    );
    assert.deepEqual(await readPartBounds(page), [80, 40, 20]);
    await frameDimsInView(page, widthBadge, depthBadge);
    assert.equal((await widthBadge.textContent())?.trim(), '80');
    assert.equal((await depthBadge.textContent())?.trim(), '40');
    await page.screenshot({ path: join(OUT_DIR, '05-live-updated-3d-dims-80-and-40.png') });

    // 5. Verify single-step Undo/Redo across parameter update and inline binding steps
    logStep('verify single-step Undo/Redo');
    await page.locator('button[aria-label="Undo"]').click();
    await page.waitForFunction(
      () => document.querySelector('[data-model-dim-key="rect:width"]')?.textContent?.trim() === '60'
        && document.querySelector('[data-model-dim-key="rect:depth"]')?.textContent?.trim() === '30',
      null,
      { timeout: 15000 },
    );
    await wait(300);
    assert.deepEqual(await readPartBounds(page), [60, 30, 20]);

    await page.locator('button[aria-label="Redo"]').click();
    await page.waitForFunction(
      () => document.querySelector('[data-model-dim-key="rect:width"]')?.textContent?.trim() === '80'
        && document.querySelector('[data-model-dim-key="rect:depth"]')?.textContent?.trim() === '40',
      null,
      { timeout: 15000 },
    );
    await wait(300);
    assert.deepEqual(await readPartBounds(page), [80, 40, 20]);

    // 3 undos unwind `boxW = 80`, `boxW / 2`, and `boxW = 60` cleanly back to original 40x30x20 without `boxW`
    await page.locator('button[aria-label="Undo"]').click();
    await wait(250);
    await page.locator('button[aria-label="Undo"]').click();
    await wait(250);
    await page.locator('button[aria-label="Undo"]').click();
    await page.waitForFunction(
      () => /Bounds\s*40\s*×\s*30\s*×\s*20/.test(document.body.innerText ?? '')
        && !document.querySelector('[data-model-dim-key="rect:width"]')?.getAttribute('data-model-dim-param'),
      null,
      { timeout: 15000 },
    );

    // 6. Verify 2D Sketch mode inline `wallW = 50` + Click-to-Reference `wallW / 2` -> atomic Finish Sketch -> single Undo!
    logStep('load polygon-sketch.bcad and verify 2D Sketch inline parameter + Click-to-Reference');
    await loadDocFile(page, tmpDir, 'polygon-sketch.bcad', polygonSketchBoxDoc(), '40 × 30 × 20');
    await page.locator('[aria-label="History"] .hs').nth(0).dblclick();
    await wait(250);
    await page.getByRole('button', { name: 'Edit sketch', exact: true }).click();
    await page.locator('aside[aria-label="Sketch"]').waitFor({ state: 'visible', timeout: 10000 });
    await wait(350);

    // Double-click 2D driving dimension `len0` (`40`) -> type `wallW = 50` -> Enter
    const skLen0 = page.locator('g.dim[data-dim="len0"] .dim-text');
    const skLen1 = page.locator('g.dim[data-dim="len1"] .dim-text');
    await clickBadge(page, skLen0, true);
    const skInput = page.locator('input.dim-edit');
    await skInput.waitFor({ state: 'visible', timeout: 5000 });
    await skInput.fill('wallW = 50');
    await skInput.press('Enter');
    await page.waitForFunction(
      () => document.querySelector('g.dim[data-dim="len0"] .dim-text')?.textContent?.includes('wallW = 50'),
      null,
      { timeout: 10000 },
    );

    // Double-click `len1` (`30`) -> click `len0` badge (`wallW = 50`) -> inserts `wallW` -> type ` / 2` -> Enter
    await clickBadge(page, skLen1, true);
    await skInput.waitFor({ state: 'visible', timeout: 5000 });
    await clickBadge(page, skLen0, false);
    assert.equal(await skInput.inputValue(), 'wallW');
    await page.keyboard.type(' / 2');
    await wait(150);
    await page.screenshot({ path: join(OUT_DIR, '06-2d-sketch-click-to-reference.png') });
    await skInput.press('Enter');
    await page.waitForFunction(
      () => document.querySelector('g.dim[data-dim="len1"] .dim-text')?.textContent?.includes('wallW / 2 = 25'),
      null,
      { timeout: 10000 },
    );

    // Finish sketch -> creates `wallW = 50` + rebuilds extruded solid to 50x25x20 in ONE atomic Undo step!
    await page.locator('.topbar button.finish').click();
    await page.waitForFunction(
      () => /Bounds\s*50\s*×\s*25\s*×\s*20/.test(document.body.innerText ?? ''),
      null,
      { timeout: 15000 },
    );
    await wait(350);
    await page.screenshot({ path: join(OUT_DIR, '07-2d-sketch-finished-50x25x20.png') });

    // Verify `wallW = 50` exists in Parameters panel after Finish sketch, then close panel
    await page.locator('button[aria-label="Parameters"]').click();
    await paramsPanel.waitFor({ state: 'visible', timeout: 8000 });
    assert.equal(await paramsPanel.getByLabel('Value of wallW', { exact: true }).inputValue(), '50');
    await page.locator('[aria-label="Close parameters"]').click();
    await wait(250);

    // Single Undo restores original 40x30x20 AND removes `wallW`!
    await page.locator('button[aria-label="Undo"]').click();
    await page.waitForFunction(
      () => /Bounds\s*40\s*×\s*30\s*×\s*20/.test(document.body.innerText ?? ''),
      null,
      { timeout: 15000 },
    );
    await page.locator('button[aria-label="Parameters"]').click();
    await paramsPanel.waitFor({ state: 'visible', timeout: 8000 });
    assert.equal(await paramsPanel.getByLabel('Value of wallW', { exact: true }).count(), 0);
    await page.locator('[aria-label="Close parameters"]').click();

    assert.equal(errors.length, 0, `expected 0 browser/WebGPU errors, got:\n${errors.join('\n')}`);
    console.log(JSON.stringify({ ok: true, rendererBackend, outDir: OUT_DIR, screenshots: 7 }));
  } finally {
    await browser?.close().catch(() => {});
    await server?.stop().catch(() => {});
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
