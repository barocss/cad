import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { mkdirSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

const studioRoot = resolve(dirname(new URL(import.meta.url).pathname), '..');
const pwDir = process.env.PW_DIR || '/Users/user/.cache/barocss-playwright/node_modules/playwright';
const pwReq = createRequire(join(pwDir, 'package.json'));
const { chromium } = pwReq('playwright');
const chromePath = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const port = Number(process.env.CAD_E2E_PORT || 5283);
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

/**
 * Create a 400x240 synthetic blueprint PNG:
 * - Light blueprint background (#f8fafc)
 * - Dark stepped/chamfered bracket silhouette ([80..320] x [40..200], 240x160 px) with a center hole ([175..225] x [95..145])
 * - High-visibility light cyan witness ticks (#bae6fd, luminance ~218 > 128) at x=80 and x=320 for 2-point calibration
 */
function buildSyntheticBlueprintPng() {
  const width = 400;
  const height = 240;
  const raw = new Uint8Array(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    const row = y * (1 + width * 4);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      // Grid lines every 20 px (very faint gray, ignored by luminance threshold <= 128).
      const minorGrid = x % 20 === 0 || y % 20 === 0;
      let r = minorGrid ? 226 : 248;
      let g = minorGrid ? 232 : 250;
      let b = minorGrid ? 240 : 252;

      const inOuter = x >= 80 && x < 320 && y >= 40 && y < 200;
      // Cut top-right step notch [250..320) x [40..100) for clear non-trivial mechanical silhouette.
      const inNotch = x >= 250 && x < 320 && y >= 40 && y < 100;
      const inHole = x >= 165 && x < 225 && y >= 110 && y < 170;
      if (inOuter && !inNotch && !inHole) {
        r = 18;
        g = 24;
        b = 39;
      }

      // Faint cyan calibration witness markers at x=80 and x=320 around y=150 (high luminance, visually crisp).
      const leftTick = Math.abs(x - 80) <= 1 && y >= 136 && y <= 164;
      const rightTick = Math.abs(x - 320) <= 1 && y >= 136 && y <= 164;
      if (leftTick || rightTick) {
        r = 140;
        g = 220;
        b = 250;
      }

      const off = row + 1 + x * 4;
      raw[off] = r;
      raw[off + 1] = g;
      raw[off + 2] = b;
      raw[off + 3] = 255;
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
const pngBytes = buildSyntheticBlueprintPng();

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  page.on('dialog', d => d.accept());
  page.on('console', msg => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', err => pageErrors.push(String(err)));

  await page.goto(url, { waitUntil: 'networkidle' });
  await page.locator('.viewport[data-renderer]').waitFor({ state: 'visible', timeout: 30000 });
  const backend = await page.getAttribute('.viewport', 'data-renderer');
  assert.equal(backend, 'webgpu', `Expected Chrome Metal WebGPU backend, got ${backend}`);

  // 1. Dismiss quickstart if visible, then start a clean New part (0 bodies) so canvas + extrude are tested in isolation.
  const dismissQuickstart = page.locator('button[aria-label="Dismiss quickstart"]');
  if (await dismissQuickstart.isVisible().catch(() => false)) {
    await dismissQuickstart.click();
  }
  await page.locator('button[aria-label="New part"]').click();
  await page.waitForFunction(() => /bodies\s+0\b/i.test(document.body.innerText), null, { timeout: 10000 });
  await dismissToasts(page);

  await page.locator('.vp-canvas').waitFor({ state: 'visible', timeout: 15000 });
  await page.evaluate(bytesArr => {
    const target = document.querySelector('.viewport');
    if (!target) throw new Error('Viewport element missing');
    const file = new File([new Uint8Array(bytesArr)], 'bracket-blueprint.png', { type: 'image/png' });
    const dt = new DataTransfer();
    dt.items.add(file);
    target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
  }, Array.from(pngBytes));

  // Wait for Reference Canvas row and inspector to populate.
  const inspector = page.locator('aside[aria-label="Reference canvas inspector"]');
  await inspector.waitFor({ state: 'visible', timeout: 15000 });
  await page.locator('[data-ref-canvas="canvas-1"]').waitFor({ state: 'visible', timeout: 10000 });

  // Verify initial placed size is 100.0 x 60.0 mm (400x240 px @ 0.25 mm/px) on XY.
  const initialDims = await inspector.locator('.kv .muted.small').textContent();
  assert.match(initialDims ?? '', /100\.0 × 60\.0 mm \(400×240 px\)/);

  // 2. Adjust opacity slider to 0.70 and verify WebGPU render + readout update.
  await inspector.locator('input[aria-label="Reference canvas opacity"]').evaluate((el, val) => {
    const input = el;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, String(val));
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
  }, 0.7);
  await page.waitForFunction(
    () => document.querySelector('[data-ref-canvas="canvas-1"]')?.textContent?.includes('XY · 70%'),
    null,
    { timeout: 5000 },
  );
  await dismissToasts(page);
  await saveShot(page, 'shot-1-canvas-xy-opacity.png');

  // 3. Switch to Top + Ortho view, zoom out slightly, and solve the 2x2 cursor Jacobian so (-30,0) and (+30,0) sit cleanly in open canvas.
  await dismissToasts(page);
  await page.locator('button', { hasText: /^Ortho$/ }).first().click().catch(() => {});
  await page.locator('button', { hasText: /^Top$/ }).first().click();
  await page.waitForTimeout(350);

  const vpBox = await page.locator('.vp-canvas').boundingBox();
  assert.ok(vpBox);
  const cx = vpBox.x + vpBox.width * 0.5 + 50;
  const cy = vpBox.y + vpBox.height * 0.5;
  await page.mouse.move(cx, cy);
  await page.mouse.wheel(0, 320);
  await page.waitForTimeout(250);

  const readCursorXY = async (px, py) => {
    await page.mouse.move(px, py);
    await page.waitForTimeout(90);
    const txt = await page.locator('span.mono.muted').last().textContent();
    const m = txt?.match(/·\s*([-−]?\d+(?:\.\d+)?)\s*,\s*([-−]?\d+(?:\.\d+)?)\s*,/);
    if (!m) return null;
    return [Number(m[1].replace('−', '-')), Number(m[2].replace('−', '-'))];
  };

  const solvePoint = async (wx, wy) => {
    const p0 = await readCursorXY(cx, cy);
    const p1 = await readCursorXY(cx + 80, cy);
    const p2 = await readCursorXY(cx, cy + 80);
    assert.ok(p0 && p1 && p2, `Expected cursor readouts, got ${JSON.stringify({ p0, p1, p2 })}`);
    const a11 = (p1[0] - p0[0]) / 80;
    const a21 = (p1[1] - p0[1]) / 80;
    const a12 = (p2[0] - p0[0]) / 80;
    const a22 = (p2[1] - p0[1]) / 80;
    const det = a11 * a22 - a12 * a21;
    assert.ok(Math.abs(det) > 1e-6, `Singular cursor Jacobian det=${det}`);
    const map = (tx, ty) => [
      cx + (a22 * (tx - p0[0]) - a12 * (ty - p0[1])) / det,
      cy + (-a21 * (tx - p0[0]) + a11 * (ty - p0[1])) / det,
    ];
    return map(wx, wy);
  };

  let [clickAx, clickAy] = await solvePoint(-30, 0);
  let [clickBx, clickBy] = await solvePoint(30, 0);
  if (clickAx < vpBox.x + 170 || clickBx > vpBox.x + vpBox.width - 30) {
    const midX = (clickAx + clickBx) * 0.5;
    const midY = (clickAy + clickBy) * 0.5;
    await page.mouse.move(cx, cy);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(cx + (cx - midX), cy + (cy - midY), { steps: 6 });
    await page.mouse.up({ button: 'middle' });
    await page.waitForTimeout(250);
    [clickAx, clickAy] = await solvePoint(-30, 0);
    [clickBx, clickBy] = await solvePoint(30, 0);
  }
  console.error('[e2e probe]', { vpBox, clickAx, clickAy, clickBx, clickBy });

  // Arm 2-Point Calibrate, click A (-30, 0), hover B (+30, 0) and capture overlay, then click B.
  await inspector.locator('button[aria-label="Calibrate canvas"]').click();
  await page.locator('div[aria-label="Calibrate canvas controls"]').waitFor({ state: 'visible', timeout: 5000 });

  await page.mouse.click(clickAx, clickAy);
  await page.waitForFunction(
    () => (document.querySelector('div[aria-label="Calibrate canvas controls"]')?.textContent ?? '').includes('Step 2/3'),
    null,
    { timeout: 5000 },
  );
  await page.mouse.move(clickBx, clickBy);
  await page.locator('.canvas-cal-overlay line').first().waitFor({ state: 'attached', timeout: 5000 });
  await saveShot(page, 'shot-2-calibrate-2point.png');

  await page.mouse.click(clickBx, clickBy);
  const distInput = page.locator('input[aria-label="Calibration true distance mm"]');
  await page.waitForFunction(
    () => !(document.querySelector('input[aria-label="Calibration true distance mm"]')?.disabled ?? true),
    null,
    { timeout: 5000 },
  );
  const measuredRaw = Number(await distInput.inputValue());
  assert.ok(Math.abs(measuredRaw - 60) < 3.0, `Expected pre-calibration landmark distance ~60 mm, got ${measuredRaw}`);

  // Calibrate landmark distance to 120.00 mm (~2x rescale: 100x60 mm -> ~200x120 mm).
  await distInput.fill('120');
  await page.locator('button[aria-label="Apply calibration distance"]').click();
  await page.waitForFunction(
    () => /20\d\.\d × 1[12]\d\.\d mm|19\d\.\d × 1[12]\d\.\d mm/.test(
      document.querySelector('aside[aria-label="Reference canvas inspector"] .kv .muted.small')?.textContent ?? '',
    ),
    null,
    { timeout: 5000 },
  );
  const calibratedDims = await inspector.locator('.kv .muted.small').textContent();

  // Verify single-step Undo restores previous scale (100.0 x 60.0 mm) and Redo restores calibrated scale.
  await page.locator('button[aria-label="Undo"]').click();
  await page.waitForFunction(
    () => (document.querySelector('aside[aria-label="Reference canvas inspector"] .kv .muted.small')?.textContent ?? '').includes('100.0 × 60.0 mm'),
    null,
    { timeout: 5000 },
  );
  await page.locator('button[aria-label="Redo"]').click();
  await page.waitForFunction(
    txt => (document.querySelector('aside[aria-label="Reference canvas inspector"] .kv .muted.small')?.textContent ?? '') === txt,
    calibratedDims,
    { timeout: 5000 },
  );

  // 4. Canvas to Sketch: open trace panel, verify contour preview (1 outer + 1 hole), capture screenshot, then create editable sketch.
  await inspector.locator('button[aria-label="Canvas to sketch"]').click();
  const traceStatus = page.locator('div[aria-label="Canvas to sketch controls"] [role="status"]');
  await page.waitForFunction(
    () => /1 outer, 1 hole loop/.test(document.querySelector('div[aria-label="Canvas to sketch controls"] [role="status"]')?.textContent ?? ''),
    null,
    { timeout: 10000 },
  );
  const traceSummary = await traceStatus.textContent();
  await page.locator('.vp-overlay path').first().waitFor({ state: 'visible', timeout: 5000 });
  await dismissToasts(page);
  await page.mouse.move(cx, cy);
  await page.mouse.wheel(0, 260);
  await saveShot(page, 'shot-3-trace-preview.png');

  // Create & open editable sketch so editable traced contours/vertices are shown inside Sketch Editor.
  await page.locator('button[aria-label="Create and edit sketch from canvas trace"]').click();
  await page.locator('[data-sketch-focus]').waitFor({ state: 'visible', timeout: 10000 });
  await page.keyboard.press('f');
  await dismissToasts(page);
  await page.waitForTimeout(300);
  await saveShot(page, 'shot-4-traced-editable-sketch.png');

  // 5. Extrude traced sketch directly into a 3D solid (tool finishes sketch & opens Extrude HUD).
  await page.locator('button[aria-label="Extrude"]').click();
  const extrudeDialog = page.locator('div[role="dialog"][aria-label="Extrude"]');
  await extrudeDialog.waitFor({ state: 'visible', timeout: 10000 });
  const applyBtn = extrudeDialog.locator('button', { hasText: 'Apply' });
  await applyBtn.waitFor({ state: 'visible', timeout: 10000 });
  await page.waitForFunction(
    () => {
      const dlg = document.querySelector('div[role="dialog"][aria-label="Extrude"]');
      const btn = dlg ? [...dlg.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Apply') : null;
      return Boolean(btn && !btn.disabled);
    },
    null,
    { timeout: 10000 },
  );
  await applyBtn.click();

  // Wait for 1 solid body in Model Browser and switch to isometric corner view to inspect 3D solid over canvas.
  await page.waitForFunction(
    () => /bodies\s+1\b/i.test(document.body.innerText),
    null,
    { timeout: 15000 },
  );
  await dismissToasts(page);
  await page.locator('button', { hasText: /^Iso$/ }).first().click();
  await page.waitForTimeout(350);
  await page.keyboard.press('f');
  await page.waitForTimeout(450);
  await saveShot(page, 'shot-5-extruded-solid-over-canvas.png');

  assert.deepEqual(consoleErrors, [], `Expected zero console errors, got: ${consoleErrors.join('; ')}`);
  assert.deepEqual(pageErrors, [], `Expected zero page errors, got: ${pageErrors.join('; ')}`);
  console.log(JSON.stringify({ ok: true, port, backend, initialDims, calibratedDims, traceSummary }));
} finally {
  await browser.close().catch(() => {});
  await new Promise(resolveClose => {
    if (server?.httpServer) server.httpServer.close(() => resolveClose());
    else resolveClose();
  });
}
