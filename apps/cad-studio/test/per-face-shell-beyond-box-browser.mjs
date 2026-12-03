import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'vite';
import { clickModelCommand } from './model-rail-helper.mjs';

const STUDIO_DIR = resolve(import.meta.dirname, '..');
const OUT_DIR = resolve(process.argv[2] ?? join(tmpdir(), 'per-face-shell-800-proof'));
const PW_DIR = process.env.PW_DIR ?? '/Users/user/.cache/barocss-playwright/node_modules/playwright';
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const EXTERNAL_URL = process.env.STUDIO_URL;

await mkdir(OUT_DIR, { recursive: true });
const { chromium } = createRequire(join(PW_DIR, 'package.json'))('playwright');

let viteServer = null;
let browser = null;
const report = {
  status: 'RUNNING',
  port: 5313,
  renderer: null,
  screenshots: [],
  cases: [],
  errors: [],
  consoleErrors: [],
};

const near = (a, b, tol = 1e-4, label = '') => {
  assert.ok(
    typeof a === 'number' && Number.isFinite(a) && Math.abs(a - b) <= tol,
    `${label ? `${label}: ` : ''}expected ${b}, got ${a}`,
  );
};

async function startViteOn5313() {
  if (EXTERNAL_URL) return EXTERNAL_URL;
  viteServer = await createServer({
    root: STUDIO_DIR,
    configFile: join(STUDIO_DIR, 'vite.config.ts'),
    cacheDir: join(OUT_DIR, 'vite-cache'),
    server: { host: '127.0.0.1', port: 5313, strictPort: true },
    logLevel: 'error',
  });
  await viteServer.listen();
  return viteServer.resolvedUrls.local[0];
}

async function openFreshStudioPage(url, doc, label) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 960 },
    deviceScaleFactor: 2,
    acceptDownloads: true,
  });
  const page = await context.newPage();
  page.on('pageerror', e => report.errors.push(`${label} pageerror: ${e.stack ?? String(e)}`));
  page.on('console', msg => {
    if (msg.type() === 'error') report.consoleErrors.push(`${label} console.error: ${msg.text()}`);
  });
  page.on('dialog', d => d.accept());

  await page.goto(url, { timeout: 45000 });
  const viewport = await page.waitForSelector('.viewport[data-renderer="webgpu"]', { timeout: 30000 });
  report.renderer = await viewport.getAttribute('data-renderer');
  await page.waitForFunction(() => {
    const s = window.__studioBodies?.();
    return window.__studioFresh === true && s?.fresh && s.massReady;
  }, null, { timeout: 60000 });

  const file = join(OUT_DIR, `${label}-input.bcad`);
  await writeFile(file, JSON.stringify(doc));
  await page.setInputFiles('input[aria-label="Model file"]', file);
  await page.waitForFunction(n => window.__studioDoc?.nodes?.length === n, doc.nodes.length, { timeout: 60000 });
  await page.waitForFunction(() => {
    const s = window.__studioBodies?.();
    return window.__studioFresh === true && s?.fresh && s.massReady;
  }, null, { timeout: 60000 });
  await page.getByTitle('Frame all (F)', { exact: true }).click();
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  return { context, page };
}

async function capturePng(page, filename) {
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const hasPixels = await page.evaluate(() => {
    const canvas = document.querySelector('.vp-canvas');
    return !!canvas && canvas.width > 0 && canvas.height > 0;
  });
  assert.ok(hasPixels, `expected non-empty WebGPU canvas for ${filename}`);
  const outPath = join(OUT_DIR, filename);
  await page.screenshot({ path: outPath });
  report.screenshots.push(outPath);
  return outPath;
}

async function openShellCommand(page) {
  const rail = page.getByRole('navigation', { name: 'Tools', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Shell', exact: true });
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('Shift+R');
  try {
    await dialog.waitFor({ timeout: 4000 });
  } catch {
    if (await rail.getByRole('button', { name: 'Modify', exact: true }).count()) {
      await clickModelCommand(page, 'Modify', 'Shell');
    } else {
      await rail.getByRole('button', { name: 'More tools', exact: true }).click();
      const modify = page.getByRole('menuitem', { name: /^Modify/ }).or(page.getByRole('button', { name: 'Modify', exact: true })).first();
      if (await modify.count()) await modify.click();
      const item = page.getByRole('menuitem', { name: /^Shell\b/ }).or(page.getByRole('button', { name: 'Shell', exact: true })).first();
      await item.waitFor({ timeout: 10000 });
      await item.click();
    }
  }
  await dialog.waitFor({ timeout: 15000 });
  const more = rail.getByRole('button', { name: 'More tools', exact: true });
  if (await more.count() && await more.getAttribute('aria-expanded') === 'true') await more.click();
}

/** A section through the body centroid whose plane faces the camera, so the per-face walls are visible; cleared afterwards. */
async function sectionShot(page, filename, normalOverride) {
  const more = page.getByRole('navigation', { name: 'Tools', exact: true }).getByRole('button', { name: 'More tools', exact: true });
  if (await more.count() && await more.getAttribute('aria-expanded') === 'true') await more.click();
  await page.evaluate(n => {
    const body = window.__studioBodies().bodies[0];
    const c = body.centroid;
    let normal = n;
    if (!normal) {
      const eye = window.__studioEye();
      const d = [c[0] - eye[0], c[1] - eye[1], c[2] - eye[2]];
      const l = Math.hypot(...d) || 1;
      normal = d.map(x => x / l);
    }
    const offset = normal[0] * c[0] + normal[1] * c[1] + normal[2] * c[2];
    window.__studioSetSection({ mode: 'plane', planes: [{ normal, offset }] });
  }, normalOverride ?? null);
  await page.waitForFunction(() => window.__studioSection?.()?.mode === 'plane', null, { timeout: 15000 });
  await page.waitForTimeout(600);
  const shot = await capturePng(page, filename);
  await page.evaluate(() => window.__studioSetSection(null));
  await page.waitForFunction(() => !window.__studioSection?.()?.mode, null, { timeout: 15000 });
  return shot;
}

async function setSelectionFilter(page, targetLabel) {
  const filter = page.getByRole('button', { name: 'Selection filter', exact: true });
  for (let i = 0; i < 6 && !(await filter.innerText()).includes(targetLabel); i++) {
    await filter.click();
  }
  assert.match(await filter.innerText(), new RegExp(targetLabel));
}

async function clickWorld(page, pt, shift = false) {
  const coords = await page.evaluate(p => window.__studioScreenOf(p), pt);
  assert.ok(Array.isArray(coords) && Number.isFinite(coords[0]) && Number.isFinite(coords[1]), `expected screen coords for ${JSON.stringify(pt)}`);
  if (shift) await page.keyboard.down('Shift');
  try {
    await page.mouse.click(coords[0], coords[1]);
  } finally {
    if (shift) await page.keyboard.up('Shift');
  }
}

try {
  const baseUrl = await startViteOn5313();
  browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan,Metal', '--use-angle=metal'],
  });

  // ==========================================================================
  // Case 1: Placed Revolved Capsule (HUD Per-Face, Preview, Apply, History Refusal & Edit, Undo/Redo, Save/Open Round-Trip)
  // ==========================================================================
  {
    const doc = {
      format: 'barocss-cad-model',
      schema: 3,
      units: 'mm',
      parameters: {},
      outputs: {},
      nextId: 4,
      nodes: [
        {
          id: 'n0',
          kind: 'sketch',
          profile: 'loop',
          segments: [
            { kind: 'arc', start: [0, -10], center: [0, 0], direction: 'ccw' },
            { kind: 'line', start: [10, 0] },
            { kind: 'arc', start: [10, 40], center: [0, 40], direction: 'ccw' },
            { kind: 'line', start: [0, 50] },
          ],
        },
        { id: 'n1', kind: 'revolve', sketch: 0, origin: [0, 0], axis: 'y', angle: 360 },
        { id: 'n2', kind: 'translate', parent: { node: 1, side: 'solid' }, offset: [30, -15, 25] },
        { id: 'n3', kind: 'rotate', parent: { node: 2, side: 'solid' }, axis: 'z', angle: 35, pivot: [30, -15, 25] },
      ],
    };
    const { context, page } = await openFreshStudioPage(baseUrl, doc, 'placed-capsule');
    await setSelectionFilter(page, 'Faces');
    await page.getByRole('button', { name: 'Iso', exact: true }).first().click();
    await page.getByTitle('Frame all (F)', { exact: true }).click();
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));

    // Click placed top hemisphere surface point (`local [0, 48, 0]` rotated +35° about Z around [30, -15, 25])!
    const rad = (35 * Math.PI) / 180;
    const capTopPt = [30 - 46 * Math.sin(rad), -15 + 46 * Math.cos(rad), 33];
    await clickWorld(page, capTopPt);
    await page.waitForFunction(() => window.__studioSelection?.selection?.faces?.length === 1, null, { timeout: 10000 });

    await openShellCommand(page);
    const hud = page.getByRole('dialog', { name: 'Shell', exact: true });
    await hud.getByLabel('Wall thickness', { exact: true }).selectOption('per-face');
    await hud.getByLabel('side0 wall', { exact: true }).fill('4');
    await hud.getByLabel('side1 wall', { exact: true }).fill('2');
    await hud.locator('.status').getByText('preview', { exact: true }).waitFor({ timeout: 15000 });
    await capturePng(page, '01-placed-capsule-per-face-preview.png');

    await hud.getByRole('button', { name: 'Apply', exact: true }).click();
    await page.waitForFunction(() => window.__studioDoc?.nodes?.length === 5 && window.__studioBodies?.().fresh && window.__studioBodies?.().massReady, null, { timeout: 30000 });
    const appliedVol = await page.evaluate(() => window.__studioBodies().bodies[0].volume);
    const expectedVol = Math.PI * ((2 / 3) * (10 ** 3 - 6 ** 3) + (10 ** 2 - 8 ** 2) * 40);
    near(appliedVol, expectedVol, 1e-3, 'placed capsule open-top volume');
    await sectionShot(page, '02-placed-capsule-per-face-applied-section.png', [0, 0, -1]);

    // History Editor: test typed fold refusal (`side0 wall = 10`) then valid edit (`side0 wall = 5`).
    await page.locator('.history .hs[data-node-index="4"]').click();
    const editor = page.locator('.node-editor');
    await editor.waitFor();
    await editor.getByLabel('side0 wall', { exact: true }).fill('10');
    await editor.getByRole('button', { name: 'Apply', exact: true }).click();
    await editor.locator('.hud-error').waitFor({ timeout: 15000 });

    await editor.getByLabel('side0 wall', { exact: true }).fill('5');
    await editor.getByRole('button', { name: 'Apply', exact: true }).click();
    await page.waitForFunction(v => {
      const s = window.__studioBodies?.();
      return s?.fresh && s.massReady && Math.abs(s.bodies[0].volume - v) < 1e-2;
    }, Math.PI * ((2 / 3) * (10 ** 3 - 5 ** 3) + (10 ** 2 - 8 ** 2) * 40), { timeout: 30000 });
    if (await editor.isVisible()) {
      const closeBtn = editor.getByRole('button', { name: 'Close editor', exact: true });
      if (await closeBtn.count()) await closeBtn.click();
    }
    await page.evaluate(() => document.activeElement?.blur());

    // Native Undo -> Redo
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await page.waitForFunction(v => Math.abs((window.__studioBodies?.().bodies[0]?.volume ?? 0) - v) < 1e-2, expectedVol, { timeout: 15000 });
    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    const editedExpected = Math.PI * ((2 / 3) * (10 ** 3 - 5 ** 3) + (10 ** 2 - 8 ** 2) * 40);
    await page.waitForFunction(v => Math.abs((window.__studioBodies?.().bodies[0]?.volume ?? 0) - v) < 1e-2, editedExpected, { timeout: 15000 });

    // Native Save & Fresh Open Round-trip
    await page.evaluate(() => {
      Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, writable: true, value: undefined });
    });
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Save', exact: true }).click(),
    ]);
    const savedPath = join(OUT_DIR, 'placed-capsule-saved.bcad');
    await download.saveAs(savedPath);
    const savedDoc = await page.evaluate(() => JSON.parse(JSON.stringify(window.__studioDoc)));
    await context.close();

    // Reopen saved `.bcad` in fresh WebGPU context
    const ctx2 = await browser.newContext({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 2 });
    const p2 = await ctx2.newPage();
    p2.on('pageerror', e => report.errors.push(`reopen pageerror: ${e.stack ?? String(e)}`));
    await p2.goto(baseUrl, { timeout: 45000 });
    await p2.waitForSelector('.viewport[data-renderer="webgpu"]', { timeout: 30000 });
    await p2.setInputFiles('input[aria-label="Model file"]', savedPath);
    await p2.waitForFunction(n => {
      const s = window.__studioBodies?.();
      return window.__studioDoc?.nodes?.length === n && window.__studioFresh === true && s?.fresh && s.massReady;
    }, savedDoc.nodes.length, { timeout: 60000 });
    const reopenedVol = await p2.evaluate(() => window.__studioBodies().bodies[0].volume);
    near(reopenedVol, editedExpected, 1e-3, 'reopened capsule volume');
    await p2.getByTitle('Frame all (F)', { exact: true }).click();
    await p2.locator('.history .hs[data-node-index="4"]').click();
    await p2.locator('.node-editor').waitFor();
    assert.equal(await p2.locator('.node-editor').getByLabel('side0 wall', { exact: true }).inputValue(), '5');
    await sectionShot(p2, '03-placed-capsule-reopened-history-section.png', [0, 0, -1]);
    await ctx2.close();
    report.cases.push({ name: 'placed-capsule-open-edit-save-reopen', vol: reopenedVol, expected: editedExpected });
  }

  // ==========================================================================
  // Case 2: Rotated Cylinder Closed Per-Face Shell (unequal bottom/top/radial)
  // ==========================================================================
  {
    const doc = {
      format: 'barocss-cad-model',
      schema: 3,
      units: 'mm',
      parameters: {},
      outputs: {},
      nextId: 3,
      nodes: [
        { id: 'n0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 12 },
        { id: 'n1', kind: 'extrude', sketch: 0, height: 30 },
        { id: 'n2', kind: 'rotate', parent: { node: 1, side: 'solid' }, axis: 'x', angle: 28, pivot: [0, 0, 0] },
      ],
    };
    const { context, page } = await openFreshStudioPage(baseUrl, doc, 'cylinder-closed');
    await setSelectionFilter(page, 'Bodies');
    await page.getByRole('button', { name: 'Iso', exact: true }).first().click();
    await page.getByTitle('Frame all (F)', { exact: true }).click();
    const ang = (28 * Math.PI) / 180;
    await clickWorld(page, [0, -15 * Math.sin(ang), 15 * Math.cos(ang)]);
    await page.waitForFunction(() => window.__studioSelection?.selection?.bodies?.length === 1, null, { timeout: 10000 });

    await openShellCommand(page);
    const hud = page.getByRole('dialog', { name: 'Shell', exact: true });
    await hud.getByLabel('Wall thickness', { exact: true }).selectOption('per-face');
    await hud.getByLabel('bottom wall', { exact: true }).fill('5');
    await hud.getByLabel('top wall', { exact: true }).fill('3');
    await hud.getByLabel('side0 wall', { exact: true }).fill('2.5');
    await hud.locator('.status').getByText('preview', { exact: true }).waitFor({ timeout: 15000 });
    await hud.getByRole('button', { name: 'Apply', exact: true }).click();
    await page.waitForFunction(() => window.__studioDoc?.nodes?.length === 4 && window.__studioBodies?.().fresh && window.__studioBodies?.().massReady, null, { timeout: 30000 });
    const cylVol = await page.evaluate(() => window.__studioBodies().bodies[0].volume);
    const cylExpected = Math.PI * (12 ** 2 * 30 - 9.5 ** 2 * (30 - 5 - 3));
    near(cylVol, cylExpected, 1e-2, 'closed rotated cylinder per-face volume');
    await sectionShot(page, '04-cylinder-closed-per-face-section.png', [-1, 0, 0]);
    await context.close();
    report.cases.push({ name: 'cylinder-closed-per-face', vol: cylVol, expected: cylExpected });
  }

  // ==========================================================================
  // Case 3: Placed Hexagon Prism with Two Non-Box Openings (top + side0) & Unequal Walls
  // ==========================================================================
  {
    const pts = Array.from({ length: 6 }, (_, i) => {
      const a = (i * Math.PI) / 3;
      return [20 * Math.cos(a), 20 * Math.sin(a)];
    });
    const doc = {
      format: 'barocss-cad-model',
      schema: 3,
      units: 'mm',
      parameters: {},
      outputs: {},
      nextId: 4,
      nodes: [
        { id: 'n0', kind: 'sketch', profile: 'polygon', points: pts },
        { id: 'n1', kind: 'extrude', sketch: 0, height: 24 },
        { id: 'n2', kind: 'translate', parent: { node: 1, side: 'solid' }, offset: [10, 5, -3] },
        { id: 'n3', kind: 'rotate', parent: { node: 2, side: 'solid' }, axis: 'y', angle: 22, pivot: [10, 5, -3] },
      ],
    };
    const { context, page } = await openFreshStudioPage(baseUrl, doc, 'hexagon-two-open');
    await setSelectionFilter(page, 'Faces');
    await page.getByRole('button', { name: 'Iso', exact: true }).first().click();
    await page.getByTitle('Frame all (F)', { exact: true }).click();

    // Pick `n1.top` and `n1.side5` reliably on placed hex (`y` rotation 22°, facing +X/-Y Iso camera).
    const ry = (22 * Math.PI) / 180;
    const rotY = ([x, y, z]) => [10 + x * Math.cos(ry) + z * Math.sin(ry), 5 + y, -3 - x * Math.sin(ry) + z * Math.cos(ry)];
    await clickWorld(page, rotY([0, 0, 24]));
    await page.waitForFunction(() => window.__studioSelection?.selection?.faces?.length === 1, null, { timeout: 10000 });
    await clickWorld(page, rotY([15, -5 * Math.sqrt(3), 12]), true);
    await page.waitForFunction(() => window.__studioSelection?.selection?.faces?.length === 2, null, { timeout: 10000 });

    await openShellCommand(page);
    const hud = page.getByRole('dialog', { name: 'Shell', exact: true });
    await hud.getByLabel('Wall thickness', { exact: true }).selectOption('per-face');
    for (const [label, val] of [
      ['bottom wall', '3'],
      ['side0 wall', '2'],
      ['side1 wall', '2.5'],
      ['side2 wall', '3.5'],
      ['side3 wall', '2.2'],
      ['side4 wall', '1.8'],
    ]) {
      await hud.getByLabel(label, { exact: true }).fill(val);
    }
    await hud.locator('.status').getByText('preview', { exact: true }).waitFor({ timeout: 15000 });
    await hud.getByRole('button', { name: 'Apply', exact: true }).click();
    await page.waitForFunction(() => window.__studioDoc?.nodes?.length === 5 && window.__studioBodies?.().fresh && window.__studioBodies?.().massReady, null, { timeout: 30000 });
    const hexVol = await page.evaluate(() => window.__studioBodies().bodies[0].volume);
    assert.ok(Number.isFinite(hexVol) && hexVol > 0, `expected positive hex shell volume, got ${hexVol}`);
    await sectionShot(page, '05-hexagon-two-open-per-face-section.png', [0, 1, 0]);
    await context.close();
    report.cases.push({ name: 'hexagon-two-open-per-face', vol: hexVol });
  }

  // ==========================================================================
  // Case 4: Concave L-Prism Per-Face with Round (`arc`) Inner Corner
  // ==========================================================================
  {
    const lPts = [[0, 0], [40, 0], [40, 15], [15, 15], [15, 35], [0, 35]];
    const doc = {
      format: 'barocss-cad-model',
      schema: 3,
      units: 'mm',
      parameters: {},
      outputs: {},
      nextId: 2,
      nodes: [
        { id: 'n0', kind: 'sketch', profile: 'polygon', points: lPts },
        { id: 'n1', kind: 'extrude', sketch: 0, height: 20 },
      ],
    };
    const { context, page } = await openFreshStudioPage(baseUrl, doc, 'l-prism-round');
    await setSelectionFilter(page, 'Faces');
    await page.getByRole('button', { name: 'Top', exact: true }).first().click();
    await page.getByTitle('Frame all (F)', { exact: true }).click();
    await clickWorld(page, [7.5, 7.5, 20]);
    await page.waitForFunction(() => window.__studioSelection?.selection?.faces?.length === 1, null, { timeout: 10000 });
    await page.getByRole('button', { name: 'Iso', exact: true }).first().click();
    await page.getByTitle('Frame all (F)', { exact: true }).click();

    await openShellCommand(page);
    const hud = page.getByRole('dialog', { name: 'Shell', exact: true });
    await hud.getByLabel('Wall thickness', { exact: true }).selectOption('per-face');
    for (const [label, val] of [
      ['bottom wall', '3'],
      ['side0 wall', '2.5'],
      ['side1 wall', '1.5'],
      ['side2 wall', '2'],
      ['side3 wall', '2'],
      ['side4 wall', '3'],
      ['side5 wall', '1.8'],
    ]) {
      await hud.getByLabel(label, { exact: true }).fill(val);
    }
    await hud.getByLabel('Inner corner', { exact: true }).selectOption('arc');
    await hud.locator('.status').getByText('preview', { exact: true }).waitFor({ timeout: 15000 });
    await hud.getByRole('button', { name: 'Apply', exact: true }).click();
    await page.waitForFunction(() => window.__studioDoc?.nodes?.length === 3 && window.__studioBodies?.().fresh && window.__studioBodies?.().massReady, null, { timeout: 30000 });
    const lVol = await page.evaluate(() => window.__studioBodies().bodies[0].volume);
    assert.ok(Number.isFinite(lVol) && lVol > 0, `expected positive L-prism round shell volume, got ${lVol}`);
    await sectionShot(page, '06-l-prism-round-per-face-section.png', [0, 1, 0]);
    await context.close();
    report.cases.push({ name: 'l-prism-round-per-face', vol: lVol });
  }

  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.consoleErrors, []);
  report.status = 'PASS';
} finally {
  if (browser) await browser.close().catch(() => {});
  if (viteServer) await viteServer.close().catch(() => {});
  await writeFile(join(OUT_DIR, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}
