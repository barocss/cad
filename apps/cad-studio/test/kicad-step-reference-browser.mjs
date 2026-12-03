/* eslint-disable no-console */
// Real Chrome Metal WebGPU Studio verification for #757 (Vite preview port 5302):
// - Nominal KiCad STEP specimen open -> resolves XCAF occurrence name RefBoard_PCB,
//   warns Unknown (미확인) without manifest, verifies board outline/thickness/4 asymmetric holes/
//   axis & Z flips/USB connector/tallest part/reused asymmetric K1+K2 poses with manifest.
// - .bcad Save and Fresh Browser Context Reopen -> starts Unknown, verifies identically with manifest.
// - Missing-model control STEP -> Incomplete, distinguishes U2 Missing STEP model vs J2 DNP.
// - Optional external diagnostic check on /tmp/Flatbox-rev6-pcb.step if present locally.
//
// Usage:
//   PW_DIR=/Users/user/.cache/barocss-playwright/node_modules/playwright \
//   CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
//   node test/kicad-step-reference-browser.mjs [/tmp]
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.CAD_STUDIO_PORT ?? 5302);
const HOST = '127.0.0.1';
const BASE_URL = process.env.PREVIEW_URL ?? `http://${HOST}:${PORT}/`;
const PW_DIR = process.env.PW_DIR ?? '/Users/user/.cache/barocss-playwright/node_modules/playwright';
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const APP_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE_DIR = resolve(APP_DIR, '../../packages/barocss-cad-model/test/fixtures/kicad-step-reference');
const OUT_DIR = resolve(process.argv[2] ?? '/tmp');

const NOMINAL_STEP = resolve(FIXTURE_DIR, 'ref-board-v1.step');
const MISSING_STEP = resolve(FIXTURE_DIR, 'ref-board-v1-missing-model.step');
const MANIFEST_JSON = resolve(FIXTURE_DIR, 'ref-board-v1.manifest.json');

const { chromium } = createRequire(join(PW_DIR, 'package.json'))('playwright');

const wait = ms => new Promise(r => setTimeout(r, ms));

async function waitForHttp(url, timeoutMs = 25000) {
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

function attachGuards(page, errors) {
  page.on('pageerror', err => errors.push(`pageerror: ${String(err)}`));
  page.on('console', msg => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });
  page.on('dialog', d => d.accept());
}

async function assertHardwareMetalWebGpu(page) {
  await page.waitForSelector('.viewport[data-renderer="webgpu"] canvas', { timeout: 25000 });
  const renderer = await page.locator('.viewport').getAttribute('data-renderer');
  assert.equal(renderer, 'webgpu', `expected real Metal WebGPU renderer, got ${renderer}`);
  const gpuInfo = await page.evaluate(async () => {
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
  assert.ok(gpuInfo && !gpuInfo.isFallbackAdapter, `expected hardware Metal WebGPU adapter, got ${JSON.stringify(gpuInfo)}`);
  return gpuInfo;
}

async function waitForStepAssemblyReady(page, expectedCount) {
  await page.waitForFunction(
    count => {
      const panel = document.querySelector('[data-testid="step-assembly-check-panel"]');
      const pill = document.querySelector('[data-testid="pcb-step-status"]')?.textContent ?? '';
      const rows = [...document.querySelectorAll('[data-testid="pcb-step-occurrence-list"] button')];
      return Boolean(panel)
        && !pill.includes('CHECKING')
        && rows.length === count
        && rows.every(r => /X .+ · Y .+ · Z .+ mm/.test(r.textContent ?? ''));
    },
    expectedCount,
    { timeout: 30000 },
  );
  await wait(450);
}

async function readOccurrenceRows(page) {
  return page.locator('[data-testid="pcb-step-occurrence-list"] button').evaluateAll(btns =>
    btns.map(b => ({
      name: b.querySelector('b')?.textContent?.trim() ?? '',
      text: (b.innerText ?? b.textContent ?? '').replace(/\s+/g, ' ').trim(),
    })),
  );
}

async function fitIso(page) {
  await page.locator('button:text-is("Iso")').click();
  await page.keyboard.press('f');
  await wait(450);
}

async function clearInstanceSelection(page) {
  const instPanel = page.getByRole('complementary', { name: 'Instance', exact: true });
  if (await instPanel.isVisible()) {
    await page.keyboard.press('Escape');
    await wait(150);
  }
  if (await instPanel.isVisible()) {
    const box = await page.locator('.viewport canvas').first().boundingBox();
    if (box) {
      await page.mouse.click(box.x + 24, box.y + 24);
    }
  }
  await page.getByTestId('step-assembly-check-panel').waitFor({ state: 'visible', timeout: 10000 });
}

function assertNominalOccurrenceTexts(rows) {
  const byName = new Map(rows.map(r => [r.name, r.text]));
  assert.match(byName.get('RefBoard_PCB') ?? '', /X 0\.\.50 · Y 0\.\.35 · Z 0\.\.1\.6 mm/);
  assert.match(byName.get('J1') ?? '', /X 20\.5\.\.29\.5 · Y 28\.2\.\.35\.8 · Z 1\.6\.\.4\.8 mm/);
  assert.match(byName.get('U1') ?? '', /X 18\.\.26 · Y 13\.\.19 · Z 1\.6\.\.9\.1 mm/);
  assert.match(byName.get('K1') ?? '', /X 10\.\.14 · Y 7\.\.9 · Z 1\.6\.\.4\.6 mm/);
  assert.match(byName.get('K2') ?? '', /X 38\.\.40 · Y 22\.\.26 · Z 1\.6\.\.4\.6 mm/);
  assert.match(byName.get('U2') ?? '', /X 12\.5\.\.15\.5 · Y 20\.5\.\.23\.5 · Z 1\.6\.\.3\.4 mm/);
}

async function run() {
  mkdirSync(OUT_DIR, { recursive: true });
  const tmpDir = mkdtempSync(join(tmpdir(), 'cad-studio-757-'));
  const server = process.env.PREVIEW_URL ? null : startPreviewServer();
  let browser = null;

  try {
    if (server) await waitForHttp(BASE_URL, 25000);
    browser = await chromium.launch({
      executablePath: CHROME,
      headless: true,
      args: ['--enable-unsafe-webgpu'],
    });

    const errors = [];
    const newStudioPage = async () => {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
      const page = await context.newPage();
      attachGuards(page, errors);
      await page.goto(BASE_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
      const gpuInfo = await assertHardwareMetalWebGpu(page);
      return { context, page, gpuInfo };
    };

    const log = msg => console.error(`[#757 browser] ${msg}`);

    // 1. Nominal STEP open -> Unknown (미확인) + world bounds + RefBoard_PCB outliner
    log('1. Opening nominal ref-board-v1.step');
    const s1 = await newStudioPage();
    const { page } = s1;
    await page.setInputFiles('input[aria-label="Model file"]', NOMINAL_STEP);
    await waitForStepAssemblyReady(page, 6);
    await fitIso(page);

    assert.equal((await page.getByTestId('pcb-step-status').textContent())?.trim(), 'UNKNOWN · 미확인');
    assert.match(await page.getByTestId('pcb-step-unknown-note').innerText(), /Unknown \(미확인\)/);
    const noticeText = await page.locator('.toast, .notice, [role="status"]').allInnerTexts();
    assert.ok(noticeText.some(t => /STEP assembly opened/.test(t) && /unknown without a manifest/i.test(t)), `unexpected notices: ${JSON.stringify(noticeText)}`);

    const nominalRows = await readOccurrenceRows(page);
    assert.deepEqual(nominalRows.map(r => r.name), ['RefBoard_PCB', 'J1', 'U1', 'K1', 'K2', 'U2']);
    assertNominalOccurrenceTexts(nominalRows);
    await page.getByTestId('step-assembly-check-panel').scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(OUT_DIR, 'kicad-757-01-opened-unknown.png') });

    // 2. Click K2 in outliner -> verify InstancePanel world bounds, rotation [0,0,90], shared by 2
    log('2. Selecting K2 in outliner');
    await page.locator('.ol.instance', { hasText: 'K2' }).first().click();
    const instPanel = page.getByRole('complementary', { name: 'Instance', exact: true });
    await instPanel.waitFor({ state: 'visible', timeout: 10000 });
    const instText = await instPanel.innerText();
    assert.match(instText, /2\s*×\s*4\s*×\s*3 mm/);
    assert.match(instText, /X 38\.\.40 · Y 22\.\.26 · Z 1\.6\.\.4\.6/);
    assert.match(instText, /shared by 2/);
    await page.screenshot({ path: join(OUT_DIR, 'kicad-757-02-k2-instance.png') });

    // Clear selection so StepAssemblyCheckPanel returns in right inspector column
    await clearInstanceSelection(page);

    // 3. Load ref-board-v1.manifest.json -> VERIFIED (4/4 holes, None detected, 5/5 populated, 1 DNP)
    log('3. Loading ref-board-v1.manifest.json');
    await page.getByTestId('pcb-step-manifest-input').setInputFiles(MANIFEST_JSON);
    await page.waitForFunction(
      () => document.querySelector('[data-testid="pcb-step-status"]')?.textContent?.trim() === 'VERIFIED',
      null,
      { timeout: 10000 },
    );
    const verifiedPanelText = await page.getByTestId('step-assembly-check-panel').innerText();
    assert.match(verifiedPanelText, /4\/4 verified/);
    assert.match(verifiedPanelText, /None detected/);
    assert.match(verifiedPanelText, /Shared · Poses OK/);
    assert.match(verifiedPanelText, /5\/5 populated · 1 DNP · 0 missing STEP/);
    assert.match(await page.getByTestId('pcb-comp-J2').innerText(), /DNP \(unpopulated\)/);
    await page.getByTestId('step-assembly-check-panel').scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(OUT_DIR, 'kicad-757-03-verified.png') });

    // 4. Save .bcad and reopen in a FRESH browser context
    log('4. Saving .bcad and reopening in fresh browser context');
    await page.evaluate(() => { delete window.showSaveFilePicker; });
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 20000 }),
      page.locator('button[aria-label="Save"]').click(),
    ]);
    const savedBcadPath = join(tmpDir, 'ref-board-v1-saved.bcad');
    await download.saveAs(savedBcadPath);
    assert.ok(readFileSync(savedBcadPath).byteLength > 100, '.bcad file must be non-empty');
    await s1.context.close();

    const s2 = await newStudioPage();
    await s2.page.setInputFiles('input[aria-label="Model file"]', savedBcadPath);
    await waitForStepAssemblyReady(s2.page, 6);
    await fitIso(s2.page);
    assert.equal((await s2.page.getByTestId('pcb-step-status').textContent())?.trim(), 'UNKNOWN · 미확인');
    const reopenedRows = await readOccurrenceRows(s2.page);
    assert.deepEqual(reopenedRows.map(r => r.name), ['RefBoard_PCB', 'J1', 'U1', 'K1', 'K2', 'U2']);
    assertNominalOccurrenceTexts(reopenedRows);

    await s2.page.getByTestId('pcb-step-manifest-input').setInputFiles(MANIFEST_JSON);
    await s2.page.waitForFunction(
      () => document.querySelector('[data-testid="pcb-step-status"]')?.textContent?.trim() === 'VERIFIED',
      null,
      { timeout: 10000 },
    );
    const reopenedVerifiedText = await s2.page.getByTestId('step-assembly-check-panel').innerText();
    assert.match(reopenedVerifiedText, /4\/4 verified/);
    assert.match(reopenedVerifiedText, /5\/5 populated · 1 DNP · 0 missing STEP/);
    await s2.page.getByTestId('step-assembly-check-panel').scrollIntoViewIfNeeded();
    await s2.page.screenshot({ path: join(OUT_DIR, 'kicad-757-04-bcad-reopened-verified.png') });
    await s2.context.close();

    // 5. Missing-model control STEP -> manifest U2 missing vs J2 DNP
    log('5. Opening ref-board-v1-missing-model.step and verifying missing vs DNP distinction');
    const s3 = await newStudioPage();
    await s3.page.setInputFiles('input[aria-label="Model file"]', MISSING_STEP);
    await waitForStepAssemblyReady(s3.page, 5);
    await fitIso(s3.page);
    assert.equal((await s3.page.getByTestId('pcb-step-status').textContent())?.trim(), 'UNKNOWN · 미확인');

    await s3.page.getByTestId('pcb-step-manifest-input').setInputFiles(MANIFEST_JSON);
    await s3.page.waitForFunction(
      () => document.querySelector('[data-testid="pcb-step-status"]')?.textContent?.includes('INCOMPLETE · 1 MISSING MODEL'),
      null,
      { timeout: 10000 },
    );
    assert.match(await s3.page.getByTestId('pcb-comp-U2').innerText(), /Missing STEP model/);
    assert.match(await s3.page.getByTestId('pcb-comp-J2').innerText(), /DNP \(unpopulated\)/);
    await s3.page.getByTestId('step-assembly-check-panel').scrollIntoViewIfNeeded();
    await s3.page.screenshot({ path: join(OUT_DIR, 'kicad-757-05-missing-model-control.png') });
    await s3.context.close();

    // 6. Optional local external diagnostic check on Flatbox-rev6-pcb.step (never committed to repo)
    const flatboxPath = '/tmp/Flatbox-rev6-pcb.step';
    let flatboxNames = null;
    if (existsSync(flatboxPath)) {
      log('6. Sanity-checking external diagnostic /tmp/Flatbox-rev6-pcb.step');
      const s4 = await newStudioPage();
      await s4.page.setInputFiles('input[aria-label="Model file"]', flatboxPath);
      await waitForStepAssemblyReady(s4.page, 9);
      await fitIso(s4.page);
      assert.equal((await s4.page.getByTestId('pcb-step-status').textContent())?.trim(), 'UNKNOWN · 미확인');
      const flatboxRows = await readOccurrenceRows(s4.page);
      flatboxNames = flatboxRows.map(r => r.name);
      assert.ok(flatboxNames.includes('Flatbox-rev6_PCB'), `expected resolved XCAF PCB name Flatbox-rev6_PCB, got ${JSON.stringify(flatboxNames)}`);
      await s4.context.close();
    }

    assert.deepEqual(errors, [], `unexpected browser/console errors: ${JSON.stringify(errors)}`);
    console.log(JSON.stringify({
      status: 'PASS',
      port: PORT,
      renderer: 'webgpu',
      gpuInfo: s1.gpuInfo,
      nominalNames: nominalRows.map(r => r.name),
      reopenedNames: reopenedRows.map(r => r.name),
      flatboxNames,
      screenshots: [
        join(OUT_DIR, 'kicad-757-01-opened-unknown.png'),
        join(OUT_DIR, 'kicad-757-02-k2-instance.png'),
        join(OUT_DIR, 'kicad-757-03-verified.png'),
        join(OUT_DIR, 'kicad-757-04-bcad-reopened-verified.png'),
        join(OUT_DIR, 'kicad-757-05-missing-model-control.png'),
      ],
    }, null, 2));
  } finally {
    await browser?.close().catch(() => {});
    await server?.stop().catch(() => {});
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

await run();
