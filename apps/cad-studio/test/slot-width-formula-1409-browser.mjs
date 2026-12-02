/* eslint-disable no-console */
// Real Chrome Metal WebGPU Studio verification for #1409:
// - Entering a parameter-dependent formula ("W * 2") on 3D Slot width does NOT preview as accepted,
//   explicitly refuses on Enter with an alert error, and leaves history & document geometry untouched.
// - Literal / unit Slot width edits ("2 cm" -> 20 mm) preserve centers (-15,0)/(15,0) & extrusion height (8 mm) with 1 Undo/Redo step.
// - Control: 30x12 Rectangle Depth accepts "W * 2" (20 mm) and regenerates cleanly to 30 mm when W changes 10 -> 15.
// Usage:
//   PW_DIR=/Users/user/.cache/barocss-playwright/node_modules/playwright \
//   CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
//   node test/slot-width-formula-1409-browser.mjs [out-dir]
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = 5294;
const HOST = '127.0.0.1';
const BASE_URL = process.env.PREVIEW_URL ?? `http://${HOST}:${PORT}/`;
const PW_DIR = process.env.PW_DIR ?? '/Users/user/.cache/barocss-playwright/node_modules/playwright';
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const APP_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = resolve(process.argv[2] ?? join(tmpdir(), 'cad-studio-1409-shots'));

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
    } catch {
      // Wait for Vite preview server startup.
    }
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

function slotDoc() {
  return {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: { W: 10 },
    nodes: [
      {
        id: 'n0',
        kind: 'sketch',
        profile: 'loop',
        segments: [
          { kind: 'line', start: [-15, -6] },
          { kind: 'arc', start: [15, -6], center: [15, 0], direction: 'ccw' },
          { kind: 'line', start: [15, 6] },
          { kind: 'arc', start: [-15, 6], center: [-15, 0], direction: 'ccw' },
        ],
        slot: { a: [-15, 0], b: [15, 0], r: 6 },
      },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 8 },
    ],
    outputs: {},
    nextId: 2,
  };
}

function rectDoc() {
  return {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: { W: 10 },
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [-15, -6], max: [15, 6] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 8 },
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
  await wait(450);
}

async function fitIso(page) {
  await page.locator('button:text-is("Iso")').click();
  await page.keyboard.press('f');
  await wait(350);
  // Zoom out slightly so external callout badges (e.g. slot:width beyond +X end) sit clear of the right panel.
  const box = await canvasBox(page);
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
  await page.mouse.wheel(0, 580);
  await wait(350);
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

async function clickBadge(page, locator) {
  await locator.waitFor({ state: 'visible', timeout: 10000 });
  const box = await locator.boundingBox();
  assert.ok(box && box.width > 5 && box.height > 5, 'badge must have measurable screen box');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

async function run() {
  mkdirSync(OUT_DIR, { recursive: true });
  const tmpDir = mkdtempSync(join(tmpdir(), 'cad-studio-1409-docs-'));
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
      const logStep = msg => console.error(`[#1409 browser] ${msg}`);

      logStep(`goto ${BASE_URL}`);
      await page.goto(BASE_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForSelector('.viewport[data-renderer="webgpu"] canvas', { timeout: 25000 });
      const rendererBackend = await page.locator('.viewport').getAttribute('data-renderer');
      assert.equal(rendererBackend, 'webgpu', `expected Chrome Metal WebGPU renderer, got ${rendererBackend}`);

      const gpuAdapterInfo = await page.evaluate(async () => {
        if (!('gpu' in navigator)) return null;
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) return null;
        return {
          vendor: adapter.info?.vendor ?? '',
          architecture: adapter.info?.architecture ?? '',
          device: adapter.info?.device ?? '',
          description: adapter.info?.description ?? '',
          isFallbackAdapter: Boolean(adapter.isFallbackAdapter),
        };
      });
      assert.ok(gpuAdapterInfo && !gpuAdapterInfo.isFallbackAdapter, `expected hardware Metal WebGPU adapter, got ${JSON.stringify(gpuAdapterInfo)}`);

      // 1. Load parametric Slot doc: centers (-15,0)/(15,0), r=6 (width 12), extrude 8, W=10
      logStep('load slot-12x8.bcad');
      await loadDocFile(page, tmpDir, 'slot-12x8.bcad', slotDoc(), '42 × 12 × 8');
      await fitIso(page);
      const vpBox = await canvasBox(page);

      logStep('double-click extruded slot face');
      const panelAfterSlotDblClick = await doubleClickUntilFeatureEditor(
        page,
        vpBox,
        [
          [0.5, 0.5],
          [0.5, 0.45],
          [0.46, 0.5],
          [0.54, 0.5],
          [0.5, 0.54],
        ],
        txt => txt.includes('EDIT FEATURE') && /Distance|Extrude/i.test(txt),
      );
      assert.match(panelAfterSlotDblClick, /EDIT FEATURE/);

      const slotLenBadge = page.locator('[data-model-dim-key="slot:length"]');
      const slotWidthBadge = page.locator('[data-model-dim-key="slot:width"]');
      await slotLenBadge.waitFor({ state: 'visible', timeout: 10000 });
      await slotWidthBadge.waitFor({ state: 'visible', timeout: 10000 });
      assert.equal((await slotLenBadge.textContent())?.trim(), '30');
      assert.equal((await slotWidthBadge.textContent())?.trim(), '12');
      assert.deepEqual(await readPartBounds(page), [42, 12, 8]);

      const undoBtn = page.locator('button[aria-label="Undo"]');
      const initialUndoDisabled = await undoBtn.isDisabled();
      const initialHistoryCount = await page.locator('[aria-label="History"] .hs').count();

      // 2. Enter parameter formula "W * 2" on slot:width -> must NOT preview as accepted, must refuse on Enter, must NOT touch history/doc
      logStep('click slot:width and attempt "W * 2"');
      await clickBadge(page, slotWidthBadge);
      const dimInput = page.locator('.model-dim-editor[data-model-dim-editor="slot:width"] input.model-dim-input');
      await dimInput.waitFor({ state: 'visible', timeout: 5000 });
      await dimInput.fill('W * 2');
      await wait(150);
      assert.equal(await page.locator('.model-dim-preview').count(), 0, 'slot:width must not preview parameter formula as accepted');

      await dimInput.press('Enter');
      const dimError = page.locator('.model-dim-error[role="alert"]');
      await dimError.waitFor({ state: 'visible', timeout: 5000 });
      const errText = (await dimError.innerText()).trim();
      assert.match(errText, /Slot width.*parameter.*W/);
      assert.equal(await dimInput.getAttribute('aria-invalid'), 'true');
      assert.equal(await undoBtn.isDisabled(), initialUndoDisabled, 'refused formula must not push an Undo step');
      assert.equal(await page.locator('[aria-label="History"] .hs').count(), initialHistoryCount);
      assert.equal((await slotWidthBadge.textContent())?.trim(), '12');
      assert.deepEqual(await readPartBounds(page), [42, 12, 8]);
      await page.screenshot({ path: join(OUT_DIR, '01-slot-width-formula-refused-1409.png') });

      // Escape cancels cleanly without mutating
      await dimInput.press('Escape');
      await dimInput.waitFor({ state: 'hidden', timeout: 5000 });
      assert.equal((await slotWidthBadge.textContent())?.trim(), '12');
      assert.deepEqual(await readPartBounds(page), [42, 12, 8]);

      // 3. Unit width edit ("2 cm" -> 20 mm) succeeds cleanly, preserves centers & extrusion height, and supports 1-step Undo/Redo
      logStep('commit unit edit "2 cm" on slot:width');
      await clickBadge(page, slotWidthBadge);
      await dimInput.waitFor({ state: 'visible', timeout: 5000 });
      await dimInput.fill('2 cm');
      await page.locator('.model-dim-preview').waitFor({ state: 'visible', timeout: 5000 });
      assert.match(await page.locator('.model-dim-preview').innerText(), /20/);
      await dimInput.press('Enter');
      await dimInput.waitFor({ state: 'hidden', timeout: 5000 });
      await page.waitForFunction(
        () => document.querySelector('[data-model-dim-key="slot:width"]')?.textContent?.trim() === '20',
        null,
        { timeout: 15000 },
      );
      await wait(350);
      assert.equal((await slotLenBadge.textContent())?.trim(), '30');
      assert.deepEqual(await readPartBounds(page), [50, 20, 8]);
      assert.equal(await undoBtn.isDisabled(), false);
      await page.screenshot({ path: join(OUT_DIR, '02-slot-width-unit-edit-20mm-1409.png') });

      await undoBtn.click({ timeout: 5000 });
      await page.waitForFunction(
        () => document.querySelector('[data-model-dim-key="slot:width"]')?.textContent?.trim() === '12',
        null,
        { timeout: 15000 },
      );
      await wait(300);
      assert.deepEqual(await readPartBounds(page), [42, 12, 8]);

      await page.locator('button[aria-label="Redo"]').click({ timeout: 5000 });
      await page.waitForFunction(
        () => document.querySelector('[data-model-dim-key="slot:width"]')?.textContent?.trim() === '20',
        null,
        { timeout: 15000 },
      );
      await wait(300);
      assert.deepEqual(await readPartBounds(page), [50, 20, 8]);
      await undoBtn.click({ timeout: 5000 });
      await wait(250);

      // 4. Control: 30x12 rectangle Depth accepts "W * 2" (20 mm) and regenerates 20 -> 30 mm when W changes 10 -> 15
      logStep('load rect-30x12x8.bcad control');
      await loadDocFile(page, tmpDir, 'rect-30x12x8.bcad', rectDoc(), '30 × 12 × 8');
      await fitIso(page);
      const rectVp = await canvasBox(page);
      const rectPanel = await doubleClickUntilFeatureEditor(
        page,
        rectVp,
        [
          [0.5, 0.5],
          [0.5, 0.45],
          [0.46, 0.52],
          [0.54, 0.52],
        ],
        txt => txt.includes('EDIT FEATURE') && /Distance|Extrude/i.test(txt),
      );
      assert.match(rectPanel, /EDIT FEATURE/);

      const rectDepthBadge = page.locator('[data-model-dim-key="rect:depth"]');
      await rectDepthBadge.waitFor({ state: 'visible', timeout: 10000 });
      await clickBadge(page, rectDepthBadge);
      const rectDepthInput = page.locator('.model-dim-editor[data-model-dim-editor="rect:depth"] input.model-dim-input');
      await rectDepthInput.waitFor({ state: 'visible', timeout: 5000 });
      await rectDepthInput.fill('W * 2');
      await page.locator('.model-dim-preview').waitFor({ state: 'visible', timeout: 5000 });
      assert.match(await page.locator('.model-dim-preview').innerText(), /20/);
      await rectDepthInput.press('Enter');
      await rectDepthInput.waitFor({ state: 'hidden', timeout: 5000 });
      await page.waitForFunction(
        () => document.querySelector('[data-model-dim-key="rect:depth"]')?.textContent?.trim() === '20',
        null,
        { timeout: 15000 },
      );
      await wait(350);
      assert.deepEqual(await readPartBounds(page), [30, 20, 8]);

      // Close feature editor if still open, then update W = 15 in Parameters panel -> solid Y span regenerates from 20 to 30 mm
      const closeEditorBtn = page.locator('button[aria-label="Close editor"]');
      if (await closeEditorBtn.count()) {
        await closeEditorBtn.click();
      }
      await page.locator('button[aria-label="Parameters"]').click();
      const paramPanel = page.locator('aside[aria-label="Parameters panel"]');
      await paramPanel.waitFor({ state: 'visible', timeout: 5000 });
      const wField = paramPanel.getByLabel('Value of W', { exact: true });
      await wField.fill('15');
      await wField.press('Enter');
      await page.waitForFunction(
        () => (document.body.innerText ?? '').includes('30 × 30 × 8'),
        null,
        { timeout: 15000 },
      );
      await wait(350);
      await page.locator('button[aria-label="Close parameters"]').click();

      // Re-select body/face to confirm Depth callout updated to 30 and retains "W * 2"
      await doubleClickUntilFeatureEditor(
        page,
        rectVp,
        [[0.5, 0.5], [0.5, 0.45], [0.46, 0.52], [0.54, 0.52]],
        txt => txt.includes('EDIT FEATURE'),
      );
      await rectDepthBadge.waitFor({ state: 'visible', timeout: 10000 });
      assert.equal((await rectDepthBadge.textContent())?.trim(), '30');
      assert.deepEqual(await readPartBounds(page), [30, 30, 8]);
      await clickBadge(page, rectDepthBadge);
      await rectDepthInput.waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(await rectDepthInput.inputValue(), 'W * 2');
      await page.screenshot({ path: join(OUT_DIR, '03-rect-depth-formula-control-30mm-1409.png') });
      await rectDepthInput.press('Escape');

      assert.deepEqual(errors, [], `Expected 0 Chrome/WebGPU errors, got:\n${errors.join('\n')}`);
      console.log(JSON.stringify({
        ok: true,
        url: BASE_URL,
        renderer: rendererBackend,
        gpuAdapterInfo,
        slotRefusalError: errText,
        slotBoundsAfterUnitEdit: [50, 20, 8],
        rectBoundsAfterParamUpdate: [30, 30, 8],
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
