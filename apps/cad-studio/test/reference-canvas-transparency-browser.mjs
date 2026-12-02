import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { mkdirSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const studioRoot = resolve(dirname(new URL(import.meta.url).pathname), '..');
const repoRoot = resolve(studioRoot, '../..');
const pwDir = process.env.PW_DIR || '/Users/user/.cache/barocss-playwright/node_modules/playwright';
const pwReq = createRequire(join(pwDir, 'package.json'));
const { chromium } = pwReq('playwright');
const chromePath = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const port = Number(process.env.CAD_E2E_PORT || 5292);
const shotDir = process.env.CAD_E2E_SHOT_DIR || '';
if (shotDir) mkdirSync(shotDir, { recursive: true });

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
  return out;
}

/** Build the exact #1400 48x32 RGBA transparent PNG: black rect [8,40)x[6,26), white opaque label [18,34)x[11,21), transparent 6x6 hole [10,16)x[13,19). */
function buildIssue1400Png() {
  const width = 48;
  const height = 32;
  const raw = new Uint8Array(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    const row = y * (1 + width * 4);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      const inRect = x >= 8 && x < 40 && y >= 6 && y < 26;
      const inHole = x >= 10 && x < 16 && y >= 13 && y < 19;
      const inLabel = x >= 18 && x < 34 && y >= 11 && y < 21;
      const off = row + 1 + x * 4;
      if (!inRect || inHole) {
        raw[off] = 0; raw[off + 1] = 0; raw[off + 2] = 0; raw[off + 3] = 0;
      } else if (inLabel) {
        raw[off] = 255; raw[off + 1] = 255; raw[off + 2] = 255; raw[off + 3] = 255;
      } else {
        raw[off] = 0; raw[off + 1] = 0; raw[off + 2] = 0; raw[off + 3] = 255;
      }
    }
  }
  const ihdr = new Uint8Array(13);
  const iv = new DataView(ihdr.buffer);
  iv.setUint32(0, width, false);
  iv.setUint32(4, height, false);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const sig = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const c1 = pngChunk('IHDR', ihdr);
  const c2 = pngChunk('IDAT', deflateSync(raw));
  const c3 = pngChunk('IEND', new Uint8Array(0));
  const out = new Uint8Array(sig.length + c1.length + c2.length + c3.length);
  let at = 0;
  for (const p of [sig, c1, c2, c3]) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Build an SVG equivalent of the #1400 transparent artwork (black plate, evenodd transparent hole, white opaque label). */
function buildIssue1400Svg() {
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="32" viewBox="0 0 48 32">',
    '<path d="M8,6 H40 V26 H8 Z M10,13 V19 H16 V13 Z" fill="#000000" fill-rule="evenodd"/>',
    '<rect x="18" y="11" width="16" height="10" fill="#ffffff"/>',
    '</svg>',
  ].join('');
  return new TextEncoder().encode(svg);
}

const saveShot = async (page, fileName) => {
  if (!shotDir) return;
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(shotDir, fileName) });
};

const dismissToasts = async page => {
  const btns = page.locator('.toast-stack button[aria-label="Dismiss"]');
  while (await btns.count() > 0) {
    await btns.first().click().catch(() => {});
    await page.waitForTimeout(80);
  }
};

async function dropCanvasFile(page, bytes, fileName, mimeType) {
  await page.evaluate(({ bytesArr, name, type }) => {
    const target = document.querySelector('.viewport');
    if (!target) throw new Error('Viewport element missing');
    const file = new File([new Uint8Array(bytesArr)], name, { type });
    const dt = new DataTransfer();
    dt.items.add(file);
    target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
  }, { bytesArr: Array.from(bytes), name: fileName, type: mimeType });
}

async function waitIdle(page) {
  await page.waitForFunction(
    () => !/Computing|Working|evaluating/.test(document.body.innerText)
      && !document.querySelector('[aria-label="Mass pending"]')
      && !document.querySelector('.history.busy'),
    null,
    { timeout: 20000 },
  );
}

async function resetToNewPart(page) {
  await page.locator('button[aria-label="New part"]').click();
  await page.waitForFunction(
    () => document.querySelectorAll('.history button[data-node-index]').length === 0
      && !document.querySelector('[data-ref-canvas="canvas-1"]')
      && !document.querySelector('aside[aria-label="Reference canvas inspector"]')
      && /·\s*0 bodies\s*·/.test(document.querySelector('.corner-left')?.textContent ?? ''),
    null,
    { timeout: 15000 },
  );
  await waitIdle(page);
  await dismissToasts(page);
}

async function readSelectedBodyVolume(page) {
  const bodyBtn = page.locator('button[data-browser-body-key]').first();
  await bodyBtn.waitFor({ state: 'visible', timeout: 15000 });
  await bodyBtn.click();
  await waitIdle(page);
  const handle = await page.waitForFunction(() => {
    if (document.querySelector('[aria-label="Mass pending"]')) return false;
    const text = [...document.querySelectorAll('.props')].map(el => el.textContent ?? '').join('\n');
    const m = /Volume\s*([\d,]+)\s*mm³/.exec(text);
    return m ? m[1] : false;
  }, null, { timeout: 15000 });
  return Number((await handle.jsonValue()).replace(/,/g, ''));
}

async function extrudeActiveSketch5mm(page) {
  await page.locator('button[aria-label="Extrude"]').click();
  const extrudeDialog = page.locator('div[role="dialog"][aria-label="Extrude"]');
  await extrudeDialog.waitFor({ state: 'visible', timeout: 10000 });
  const distInput = extrudeDialog.locator('input[aria-label="Distance"]');
  await distInput.fill('5');
  await page.waitForFunction(() => {
    const dlg = document.querySelector('div[role="dialog"][aria-label="Extrude"]');
    const btn = dlg ? [...dlg.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Apply') : null;
    return Boolean(btn && !btn.disabled);
  }, null, { timeout: 10000 });
  await extrudeDialog.locator('button', { hasText: 'Apply' }).click();
  await page.locator('button[data-browser-body-key]').first().waitFor({ state: 'visible', timeout: 15000 });
  await waitIdle(page);
  return readSelectedBodyVolume(page);
}

async function verifySavedBcadExact(filePath, expectedVol) {
  const { build } = await import('esbuild');
  const bundled = await build({
    stdin: {
      contents: `
        import { readStudioFile } from './packages/barocss-cad-model/src/doc';
        import { evaluatePart } from './packages/barocss-cad-model/src/engine';
        export { readStudioFile, evaluatePart };
      `,
      resolveDir: repoRoot,
      loader: 'ts',
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'esm',
  });
  const mod = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64'));
  const opened = await mod.readStudioFile(new Uint8Array(readFileSync(filePath)));
  assert.ok('doc' in opened, JSON.stringify(opened));
  assert.equal(opened.doc.nodes.length, 2);
  assert.equal(opened.doc.canvases?.length, 1);
  assert.equal(opened.doc.canvases[0].name, 'plate-label-transparent.png');
  assert.equal(opened.doc.canvases[0].widthPx, 48);
  assert.equal(opened.doc.canvases[0].heightPx, 32);
  assert.equal(opened.doc.canvases[0].scale, 1);
  const ev = mod.evaluatePart(opened.doc, 1);
  assert.ok(ev.ok);
  assert.equal(ev.bodies.length, 1);
  assert.ok(Math.abs(ev.bodies[0].volume - expectedVol) < 1e-4, `Expected ${expectedVol}, got ${ev.bodies[0].volume}`);
  return ev.bodies[0].volume;
}

const distDir = join(studioRoot, 'dist');
assert.ok(existsSync(join(distDir, 'index.html')), `Production dist bundle missing at ${distDir}; build first.`);

console.error('[e2e] starting Vite production preview on port', port);
const { preview } = await import('vite');
const server = await preview({
  root: studioRoot,
  configFile: join(studioRoot, 'vite.config.ts'),
  preview: { host: '127.0.0.1', port, strictPort: true },
});
const url = `http://127.0.0.1:${port}/`;
console.error('[e2e] connecting Chrome Metal WebGPU to', url);

const browser = await chromium.launch({
  executablePath: chromePath,
  headless: true,
  timeout: 60000,
  args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'],
});

const consoleErrors = [];
const pageErrors = [];
const tmpSaveDir = mkdtempSync(join(tmpdir(), 'cad-1400-save-'));

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, acceptDownloads: true });
  const page = await context.newPage();
  page.on('dialog', d => d.accept());
  page.on('console', msg => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', err => pageErrors.push(String(err)));

  await page.goto(url, { waitUntil: 'networkidle' });
  await page.locator('.viewport[data-renderer]').waitFor({ state: 'visible', timeout: 30000 });
  const backend = await page.getAttribute('.viewport', 'data-renderer');
  assert.equal(backend, 'webgpu', `Expected Chrome Metal WebGPU backend, got ${backend}`);

  const dismissQuickstart = page.locator('button[aria-label="Dismiss quickstart"]');
  if (await dismissQuickstart.isVisible().catch(() => false)) {
    await dismissQuickstart.click();
  }
  await resetToNewPart(page);
  await page.locator('.vp-canvas').waitFor({ state: 'visible', timeout: 15000 });

  // 1. Drop #1400 48x32 transparent PNG and set scale to 1.0 mm/px.
  const pngBytes = buildIssue1400Png();
  await dropCanvasFile(page, pngBytes, 'plate-label-transparent.png', 'image/png');

  const inspector = page.locator('aside[aria-label="Reference canvas inspector"]');
  await inspector.waitFor({ state: 'visible', timeout: 15000 });
  await page.locator('[data-ref-canvas="canvas-1"]').waitFor({ state: 'visible', timeout: 10000 });

  const scaleInput = inspector.locator('input[aria-label="Canvas scale mm per pixel"]');
  await scaleInput.fill('1');
  await page.waitForFunction(
    () => (document.querySelector('aside[aria-label="Reference canvas inspector"] .kv .muted.small')?.textContent ?? '').includes('48.0 × 32.0 mm (48×32 px)'),
    null,
    { timeout: 5000 },
  );

  // Frame Top + Ortho view cleanly so the 48x32 canvas fills the stage nicely.
  await dismissToasts(page);
  await page.locator('button', { hasText: /^Ortho$/ }).first().click().catch(() => {});
  await page.locator('button', { hasText: /^Top$/ }).first().click();
  await page.waitForTimeout(250);
  await page.keyboard.press('f');
  await page.waitForTimeout(250);

  // 2. Open Canvas to Sketch -> Auto selects Transparency (1 outer, 1 hole) and surfaces Brightness disagreement (2 holes).
  await inspector.locator('button[aria-label="Canvas to sketch"]').click();
  const tracePanel = page.locator('div[aria-label="Canvas to sketch controls"]');
  await tracePanel.waitFor({ state: 'visible', timeout: 5000 });
  const channelSelect = tracePanel.locator('select[aria-label="Trace channel"]');
  assert.equal(await channelSelect.inputValue(), 'auto');

  await page.waitForFunction(
    () => /Preview \(Auto · Transparency\): 1 outer, 1 hole loop/.test(
      document.querySelector('div[aria-label="Canvas to sketch controls"] [role="status"]')?.textContent ?? '',
    ),
    null,
    { timeout: 10000 },
  );
  const choiceNotice = tracePanel.locator('div[aria-label="Trace channel choice notice"]');
  await choiceNotice.waitFor({ state: 'visible', timeout: 5000 });
  const autoNoticeText = await choiceNotice.innerText();
  assert.match(autoNoticeText, /Transparency \(1 hole\)/);
  assert.match(autoNoticeText, /Brightness \(2 holes\)/);
  assert.equal(await page.locator('.vp-overlay path').count(), 2);
  await dismissToasts(page);
  await saveShot(page, 'shot-1-auto-transparency-1-hole.png');

  // 3. Switch to Brightness -> preview updates to 2 hole loops (white label treated as opening); extrude confirms ~2159 mm^3 (2 cuts).
  await channelSelect.selectOption('luminance');
  await page.waitForFunction(
    () => /Preview \(Brightness\): 1 outer, 2 hole loops/.test(
      document.querySelector('div[aria-label="Canvas to sketch controls"] [role="status"]')?.textContent ?? '',
    ),
    null,
    { timeout: 10000 },
  );
  assert.equal(await page.locator('.vp-overlay path').count(), 3);
  await saveShot(page, 'shot-2-brightness-2-holes.png');

  await tracePanel.locator('button[aria-label="Create sketch from canvas trace"]').click();
  await page.locator('.history button[data-node-index="0"]').waitFor({ state: 'visible', timeout: 5000 });
  const brightnessUiVol = await extrudeActiveSketch5mm(page);
  assert.equal(brightnessUiVol, 2159, `Expected Brightness 2-cut UI volume 2159 mm³, got ${brightnessUiVol}`);

  // Verify original canvas untouched in outliner & inspector, then Undo Extrude + Sketch back to canvas-only.
  const canvasRowText = await page.locator('[data-ref-canvas="canvas-1"]').innerText();
  assert.match(canvasRowText, /plate-label-transparent\.png/);
  assert.match(canvasRowText, /XY · 75%/);
  await page.locator('button[aria-label="Undo"]').click();
  await page.waitForFunction(() => document.querySelectorAll('.history button[data-node-index]').length === 1, null, { timeout: 5000 });
  await page.locator('button[aria-label="Undo"]').click();
  await page.waitForFunction(() => document.querySelectorAll('.history button[data-node-index]').length === 0, null, { timeout: 5000 });
  if (!(await inspector.isVisible())) {
    await page.locator('[data-ref-canvas="canvas-1"] button.ref-canvas').click();
  }
  await inspector.waitFor({ state: 'visible', timeout: 5000 });
  assert.match(await inspector.locator('.kv .muted.small').innerText(), /48\.0 × 32\.0 mm \(48×32 px\)/);

  // 4. Switch to explicit Transparency -> preview shows 1 outer, 1 hole loop; create sketch & extrude -> ~2853 mm^3 (1 cut).
  await inspector.locator('button[aria-label="Canvas to sketch"]').click();
  await tracePanel.waitFor({ state: 'visible', timeout: 5000 });
  await channelSelect.selectOption('alpha');
  await page.waitForFunction(
    () => /Preview \(Transparency\): 1 outer, 1 hole loop/.test(
      document.querySelector('div[aria-label="Canvas to sketch controls"] [role="status"]')?.textContent ?? '',
    ),
    null,
    { timeout: 10000 },
  );
  assert.equal(await page.locator('.vp-overlay path').count(), 2);

  await tracePanel.locator('button[aria-label="Create sketch from canvas trace"]').click();
  await page.locator('.history button[data-node-index="0"]').waitFor({ state: 'visible', timeout: 5000 });
  const transparencyUiVol = await extrudeActiveSketch5mm(page);
  assert.equal(transparencyUiVol, 2853, `Expected Transparency 1-cut UI volume 2853 mm³, got ${transparencyUiVol}`);
  assert.match(await page.locator('[data-ref-canvas="canvas-1"]').innerText(), /plate-label-transparent\.png/);

  // Iso view screenshot of 1-cut extruded solid with untouched transparent reference canvas.
  await dismissToasts(page);
  await page.locator('button', { hasText: /^Iso$/ }).first().click();
  await page.waitForTimeout(300);
  await page.keyboard.press('f');
  await page.waitForTimeout(350);
  await saveShot(page, 'shot-3-transparency-extruded-1-cut.png');

  // 5. Verify Undo / Redo preserves sketch + extrude + untouched canvas.
  await page.locator('button[aria-label="Undo"]').click();
  await page.waitForFunction(
    () => document.querySelectorAll('.history button[data-node-index]').length === 1
      && document.querySelectorAll('button[data-browser-body-key]').length === 0,
    null,
    { timeout: 5000 },
  );
  await page.locator('button[aria-label="Undo"]').click();
  await page.waitForFunction(() => document.querySelectorAll('.history button[data-node-index]').length === 0, null, { timeout: 5000 });
  await page.locator('[data-ref-canvas="canvas-1"]').waitFor({ state: 'visible', timeout: 5000 });
  await page.locator('button[aria-label="Redo"]').click();
  await page.locator('button[aria-label="Redo"]').click();
  const redoUiVol = await readSelectedBodyVolume(page);
  assert.equal(redoUiVol, 2853);

  // 6. Save .bcad (via <a download> fallback), verify exact saved model volume (2852.529987 mm^3), reset to New part, and fresh Open in Chrome.
  await page.evaluate(() => { delete window.showSaveFilePicker; });
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('button[aria-label="Save"]').click(),
  ]);
  const savedFile = join(tmpSaveDir, 'traced-transparency.bcad');
  await download.saveAs(savedFile);
  const exactSavedVol = await verifySavedBcadExact(savedFile, 2852.529987);

  await resetToNewPart(page);
  await page.locator('input[aria-label="Model file"]').setInputFiles(savedFile);
  await page.locator('[data-ref-canvas="canvas-1"]').waitFor({ state: 'visible', timeout: 15000 });
  await page.waitForFunction(
    () => Boolean(document.querySelector('.history button[data-node-index="1"]'))
      && document.querySelectorAll('button[data-browser-body-key]').length === 1,
    null,
    { timeout: 15000 },
  );
  const reopenedUiVol = await readSelectedBodyVolume(page);
  assert.equal(reopenedUiVol, 2853);
  if (!(await inspector.isVisible())) {
    await page.locator('[data-ref-canvas="canvas-1"] button.ref-canvas').click();
  }
  await inspector.waitFor({ state: 'visible', timeout: 5000 });
  assert.match(await inspector.locator('.kv .muted.small').innerText(), /48\.0 × 32\.0 mm \(48×32 px\)/);

  // 7. Verify transparent SVG artwork in real Chrome rasterization (Auto -> Transparency 1 hole vs Brightness 2 holes).
  await resetToNewPart(page);
  await dropCanvasFile(page, buildIssue1400Svg(), 'plate-label.svg', 'image/svg+xml');
  await inspector.waitFor({ state: 'visible', timeout: 15000 });
  await page.locator('[data-ref-canvas="canvas-1"]').waitFor({ state: 'visible', timeout: 10000 });
  await inspector.locator('button[aria-label="Canvas to sketch"]').click();
  await tracePanel.waitFor({ state: 'visible', timeout: 5000 });
  await page.waitForFunction(
    () => /Preview \(Auto · Transparency\): 1 outer, 1 hole loop/.test(
      document.querySelector('div[aria-label="Canvas to sketch controls"] [role="status"]')?.textContent ?? '',
    ),
    null,
    { timeout: 10000 },
  );
  await choiceNotice.waitFor({ state: 'visible', timeout: 5000 });
  await channelSelect.selectOption('luminance');
  await page.waitForFunction(
    () => /Preview \(Brightness\): 1 outer, 2 hole loops/.test(
      document.querySelector('div[aria-label="Canvas to sketch controls"] [role="status"]')?.textContent ?? '',
    ),
    null,
    { timeout: 10000 },
  );

  assert.deepEqual(consoleErrors, [], `Expected zero console errors, got: ${consoleErrors.join('; ')}`);
  assert.deepEqual(pageErrors, [], `Expected zero page errors, got: ${pageErrors.join('; ')}`);
  console.log(JSON.stringify({
    ok: true,
    port,
    backend,
    brightnessUiVol,
    transparencyUiVol,
    redoUiVol,
    reopenedUiVol,
    exactSavedVol,
    svgVerified: true,
  }));
} finally {
  rmSync(tmpSaveDir, { recursive: true, force: true });
  await browser.close().catch(() => {});
  await new Promise(resolveClose => {
    if (server?.httpServer) server.httpServer.close(() => resolveClose());
    else resolveClose();
  });
}
