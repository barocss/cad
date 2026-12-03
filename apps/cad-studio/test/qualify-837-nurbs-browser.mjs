import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build as esbuild } from 'esbuild';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP_DIR = resolve(HERE, '..');
const PORT = 5315;
const URL = `http://127.0.0.1:${PORT}`;
const OUTPUT_DIR = resolve(process.env.QUAL_837_OUT || '/tmp/qual-837-screenshots');
const CHROME_PATH = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PW_DIR = process.env.PW_DIR || resolve(process.env.HOME || '~', '.cache/barocss-playwright');

async function loadModelBridge() {
  const outfile = join(OUTPUT_DIR, 'model-bridge.mjs');
  await esbuild({
    stdin: {
      contents: `export { emptyDirect, importSource } from '@barocss/cad-model/engine'; export { emptyDoc, readStudioFile } from '@barocss/cad-model/doc';`,
      resolveDir: APP_DIR,
      sourcefile: 'bridge.ts',
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outfile,
  });
  return import(pathToFileURL(outfile).href);
}

async function startViteOnPort5315() {
  const viteBin = resolve(APP_DIR, '../../node_modules/.bin/vite');
  const child = spawn(
    viteBin,
    ['--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
    {
      cwd: APP_DIR,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, FORCE_COLOR: '0' },
    },
  );
  let logs = '';
  child.stdout.on('data', d => { logs += d.toString(); });
  child.stderr.on('data', d => { logs += d.toString(); });

  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Vite exited early (${child.exitCode}): ${logs}`);
    }
    try {
      const res = await fetch(URL);
      if (res.ok) return child;
    } catch {
      // Wait for Vite socket.
    }
    await new Promise(r => setTimeout(r, 250));
  }
  child.kill('SIGTERM');
  throw new Error(`Timed out waiting for Vite on ${URL}: ${logs}`);
}

async function stopVite(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await new Promise(resolveWait => {
    const t = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      resolveWait();
    }, 3000);
    child.once('exit', () => {
      clearTimeout(t);
      resolveWait();
    });
  });
}

function buildSeedDoc({ emptyDirect, emptyDoc, importSource }) {
  const source = `@model nurbs_qual_837 {
  version: 0;
  length-unit: mm;
  @curve #rail { type: nurbs; degree: 1; knots: [0, 0, 1, 1]; control-points: [[-20, -15, 0], [30, -15, 0]]; weights: [1, 1]; }
  @curve #arch { type: nurbs; degree: 2; knots: [0, 0, 0, 1, 1, 1]; control-points: [[0, 0, 0], [0, 20, 0], [20, 20, 0]]; weights: [1, 0.7071067811865476, 1]; }
  @surface #panel {
    type: nurbs;
    degree-u: 1;
    degree-v: 2;
    knots-u: [0, 0, 1, 1];
    knots-v: [0, 0, 0, 1, 1, 1];
    control-points: [
      [[0, 0, 0], [0, 12, 3], [0, 24, 0]],
      [[22, 0, 0], [22, 12, 3], [22, 24, 0]]
    ];
    weights: [[1, 1.4, 1], [1, 1.4, 1]];
  }
}`;
  const direct = importSource(emptyDirect(), source, 'nurbs_qual_837');
  const named = {
    ...direct,
    objects: direct.objects.map((o, idx) => ({
      ...o,
      name: idx === 0 ? 'Rail sibling' : idx === 1 ? 'Arch curve' : 'Panel surface',
    })),
  };
  return { ...emptyDoc(), name: 'qual-837-nurbs', direct: named };
}

async function main() {
  await rm(OUTPUT_DIR, { recursive: true, force: true });
  await mkdir(OUTPUT_DIR, { recursive: true });

  const bridge = await loadModelBridge();
  const vite = await startViteOnPort5315();
  const { chromium } = createRequire(join(PW_DIR, 'package.json'))('playwright');
  const browser = await chromium.launch({
    executablePath: CHROME_PATH,
    headless: true,
    args: ['--enable-unsafe-webgpu'],
  });
  let context = null;
  const pageErrors = [];
  const consoleErrors = [];
  const report = { port: PORT, gpuInfo: null, phases: [], savedFile: null };

  const waitReady = async page => {
    await page.waitForFunction(() => {
      const s = window.__studioBodies?.();
      return window.__studioFresh === true && s?.fresh && s.massReady;
    }, null, { timeout: 60000 });
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  };

  const openPage = async () => {
    if (context) await context.close();
    context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2 });
    const page = await context.newPage();
    page.on('pageerror', e => pageErrors.push(String(e)));
    page.on('console', m => {
      if (m.type() === 'error') consoleErrors.push(m.text());
    });
    page.on('dialog', d => d.accept());
    await page.goto(URL, { timeout: 30000 });
    await page.waitForSelector('.viewport[data-renderer="webgpu"]', { timeout: 30000 });
    await waitReady(page);
    const gpuInfo = await page.evaluate(async () => {
      const adapter = await navigator.gpu?.requestAdapter();
      return {
        renderer: document.querySelector('.viewport')?.getAttribute('data-renderer'),
        hasAdapter: Boolean(adapter),
        vendor: adapter?.info?.vendor ?? '',
        architecture: adapter?.info?.architecture ?? '',
        isFallbackAdapter: Boolean(adapter?.isFallbackAdapter ?? adapter?.info?.isFallbackAdapter),
      };
    });
    assert.equal(gpuInfo.renderer, 'webgpu');
    assert.equal(gpuInfo.hasAdapter, true, 'WebGPU adapter required');
    assert.equal(gpuInfo.isFallbackAdapter, false, `Expected hardware Metal WebGPU, got ${JSON.stringify(gpuInfo)}`);
    assert.equal(gpuInfo.vendor, 'apple', `Expected Apple Metal WebGPU, got ${JSON.stringify(gpuInfo)}`);
    report.gpuInfo = gpuInfo;
    return page;
  };

  const dismissToasts = async page => {
    const notice = page.locator('.toast[role="alert"]');
    if (await notice.count()) {
      await notice.first().getByRole('button', { name: 'Dismiss', exact: true }).click().catch(() => {});
      await page.waitForFunction(() => document.querySelectorAll('.toast').length === 0, null, { timeout: 10000 });
    }
  };

  try {
    const seed = buildSeedDoc(bridge);
    let page = await openPage();
    await page.setInputFiles('input[aria-label="Model file"]', {
      name: 'seed-837.bcad',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(seed)),
    });
    await page.waitForFunction(() => window.__studioDoc?.direct?.objects?.length === 3, null, { timeout: 60000 });
    await waitReady(page);
    await page.getByTitle('Frame all (F)', { exact: true }).click();
    await waitReady(page);

    const panel = () => page.getByRole('complementary', { name: 'Direct geometry' });
    const olRow = title => page.locator('.ol.direct').and(page.getByTitle(title, { exact: true }));

    // 1. Curve weight + coordinate edits + inline negative bounds check.
    await olRow('Arch curve').click();
    await panel().getByLabel('Control point', { exact: true }).selectOption('1');
    const weightInput = panel().getByLabel('Weight', { exact: true });
    await weightInput.fill('0.0000001'); // below 1e-6 minWeight
    await weightInput.press('Enter');
    await waitReady(page);
    assert.equal(await weightInput.getAttribute('aria-invalid'), 'true');
    const errText = await panel().locator('[role="alert"]').first().innerText();
    assert.match(errText, /Not applied/);
    await weightInput.press('Escape');
    assert.equal(await weightInput.getAttribute('aria-invalid'), null);
    await dismissToasts(page);

    await weightInput.fill('2.5');
    await weightInput.press('Enter');
    await panel().getByLabel('Z', { exact: true }).fill('8');
    await panel().getByLabel('Z', { exact: true }).press('Enter');
    await waitReady(page);
    await page.screenshot({ path: join(OUTPUT_DIR, '01-curve-weight-pole-edit.png'), fullPage: true });
    report.phases.push({
      step: 'curve-weight-pole-edit',
      curveSource: await page.evaluate(() => window.__studioDoc.direct.sources[window.__studioDoc.direct.objects[1].source]),
    });

    // 2. Curve degree elevate 2->3->4, knot insert, knot remove, degree lower 4->3->2 + degree-2 lower refusal.
    const raiseCurveBtn = panel().getByRole('button', { name: 'Raise degree', exact: true });
    await raiseCurveBtn.click();
    await waitReady(page);
    await raiseCurveBtn.click();
    await waitReady(page);
    assert.match(await panel().locator('.kv').filter({ hasText: /^Degree/ }).innerText(), /4/);

    await panel().getByLabel('At t', { exact: true }).fill('0.5');
    await panel().getByRole('button', { name: 'Insert knot', exact: true }).click();
    await waitReady(page);

    await panel().getByLabel('At t', { exact: true }).fill('0.51');
    await panel().getByLabel('Within mm', { exact: true }).fill('0.001');
    await panel().getByRole('button', { name: 'Remove the knot', exact: true }).click();
    await waitReady(page);

    const lowerCurveBtn = panel().getByRole('button', { name: 'Lower degree', exact: true });
    await lowerCurveBtn.click();
    await waitReady(page);
    await lowerCurveBtn.click();
    await waitReady(page);
    assert.match(await panel().locator('.kv').filter({ hasText: /^Degree/ }).innerText(), /2/);
    await page.screenshot({ path: join(OUTPUT_DIR, '02-curve-refine-degree-roundtrip.png'), fullPage: true });

    // Negative test: lowering curved degree-2 arc within 0.001 mm triggers refusal toast cleanly.
    await lowerCurveBtn.click();
    await page.waitForFunction(() => document.querySelectorAll('.toast').length > 0, null, { timeout: 10000 });
    const curveLowerToast = await page.locator('.toast').first().innerText();
    assert.match(curveLowerToast, /DIRECT_DEGREE|exceeds tolerance|cannot|Source Curve/);
    await dismissToasts(page);

    // 3. SURF-05 Surface U-row local net edit, degree elevate/reduce, knot insert/remove.
    await olRow('Panel surface').click();
    await panel().getByLabel('Control net scope', { exact: true }).selectOption('u-row');
    await panel().getByLabel('Select U row', { exact: true }).selectOption('1');
    await panel().getByLabel('Row/column shift ΔZ', { exact: true }).fill('6');
    await panel().getByRole('button', { name: 'Shift U=1', exact: true }).click();
    await waitReady(page);
    await panel().getByLabel('Row/column weight', { exact: true }).fill('2.5');
    await panel().getByRole('button', { name: 'Set net weights', exact: true }).click();
    await waitReady(page);
    await page.screenshot({ path: join(OUTPUT_DIR, '03-surface-u-row-net-edit.png'), fullPage: true });

    // Surface degree elevate U (1->2), insert knot, remove knot, lower degree (2->1).
    await panel().getByRole('button', { name: 'Raise degree', exact: true }).click();
    await waitReady(page);
    assert.match(await panel().locator('.kv').filter({ hasText: /^Degree/ }).innerText(), /2 × 2/);
    await panel().getByLabel('At u', { exact: true }).fill('0.5');
    await panel().getByRole('button', { name: 'Insert knot', exact: true }).click();
    await waitReady(page);
    await panel().getByLabel('At u', { exact: true }).fill('0.49');
    await panel().getByLabel('Within mm', { exact: true }).fill('0.01');
    await panel().getByRole('button', { name: 'Remove the surface knot', exact: true }).click();
    await waitReady(page);
    await panel().getByRole('button', { name: 'Lower surface degree', exact: true }).click();
    await waitReady(page);
    assert.match(await panel().locator('.kv').filter({ hasText: /^Degree/ }).innerText(), /1 × 2/);
    await page.screenshot({ path: join(OUTPUT_DIR, '04-surface-degree-knot-roundtrip.png'), fullPage: true });

    // 4. Undo / Redo check on surface degree reduction.
    const docAfterLower = await page.evaluate(() => JSON.stringify(window.__studioDoc));
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await waitReady(page);
    assert.match(await panel().locator('.kv').filter({ hasText: /^Degree/ }).innerText(), /2 × 2/);
    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    await waitReady(page);
    assert.equal(await page.evaluate(() => JSON.stringify(window.__studioDoc)), docAfterLower);

    // 5. Cold .bcad Save and reopen in a brand-new Chrome Metal context.
    await page.evaluate(() => {
      Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, writable: true, value: undefined });
    });
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Save', exact: true }).click(),
    ]);
    const savedBcadPath = join(OUTPUT_DIR, 'qual-837-saved.bcad');
    await download.saveAs(savedBcadPath);
    const savedBytes = await readFile(savedBcadPath);
    const parsedSaved = await bridge.readStudioFile(savedBytes);
    assert.ok('doc' in parsedSaved, 'Saved .bcad decodes cleanly');
    report.savedFile = savedBcadPath;

    page = await openPage();
    await page.setInputFiles('input[aria-label="Model file"]', savedBcadPath);
    await page.waitForFunction(expected => JSON.stringify(window.__studioDoc) === expected, docAfterLower, { timeout: 60000 });
    await waitReady(page);
    await page.getByTitle('Frame all (F)', { exact: true }).click();
    await olRow('Panel surface').click();
    await waitReady(page);
    await page.screenshot({ path: join(OUTPUT_DIR, '05-cold-bcad-reopen-metal-webgpu.png'), fullPage: true });

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('\n')}`);
    assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join('\n')}`);
    await writeFile(join(OUTPUT_DIR, 'report.json'), JSON.stringify({ status: 'PASS', ...report }, null, 2));
    console.log(JSON.stringify({ status: 'PASS', port: PORT, gpuInfo: report.gpuInfo, output: OUTPUT_DIR }));
  } finally {
    await context?.close().catch(() => {});
    await browser.close().catch(() => {});
    await stopVite(vite);
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
