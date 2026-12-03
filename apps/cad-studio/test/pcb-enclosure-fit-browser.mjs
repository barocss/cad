import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const STUDIO_DIR = resolve(import.meta.dirname, '..');
const REPO_ROOT = resolve(STUDIO_DIR, '../..');
const FIT_FIXTURES = join(REPO_ROOT, 'packages/barocss-cad-model/test/fixtures/pcb-enclosure-fit');
const KICAD_FIXTURES = join(REPO_ROOT, 'packages/barocss-cad-model/test/fixtures/kicad-step-reference');

const PORT = 5307;
const BASE_URL = `http://127.0.0.1:${PORT}/`;
const PW_DIR = process.env.PW_DIR ?? '/Users/user/.cache/barocss-playwright';
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SHOT_DIR = resolve(process.argv[2] ?? '/tmp/cad-758-shots');

const NODE_BIN = process.execPath;
const VITE_BIN = join(REPO_ROOT, 'node_modules/vite/bin/vite.js');

async function startViteServer() {
  const proc = spawn(
    NODE_BIN,
    [VITE_BIN, '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
    { cwd: STUDIO_DIR, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let logs = '';
  proc.stdout.on('data', d => { logs += d.toString(); });
  proc.stderr.on('data', d => { logs += d.toString(); });

  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(BASE_URL);
      if (res.ok) return { proc, close: () => proc.kill('SIGTERM') };
    } catch {
      // retry until Vite dev server listens
    }
    await new Promise(r => setTimeout(r, 150));
  }
  proc.kill('SIGTERM');
  throw new Error(`Vite server failed to listen on ${BASE_URL}:\n${logs}`);
}

async function waitStudioReady(page) {
  await page.waitForSelector('.viewport[data-renderer="webgpu"]', { timeout: 30000 });
  await page.waitForFunction(
    () => {
      const s = window.__studioBodies?.();
      return window.__studioFresh === true && s?.fresh === true && s?.massReady === true;
    },
    null,
    { timeout: 60000 },
  );
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
}

async function openModel(page, filePath) {
  await page.locator('input[aria-label="Model file"]').setInputFiles(filePath);
  await page.waitForFunction(() => (window.__studioDoc?.instances?.length ?? 0) >= 3, null, { timeout: 60000 });
  await waitStudioReady(page);
}

async function loadManifestAndFit(page, manifestPath, fitSpecPath) {
  await page.locator('[data-testid="pcb-step-manifest-input"]').setInputFiles(manifestPath);
  await page.waitForSelector('[data-testid="pcb-step-status"]', { timeout: 30000 });
  await page.locator('[data-testid="pcb-fit-spec-input"]').setInputFiles(fitSpecPath);
  await page.waitForSelector('[data-testid="pcb-fit-status"]', { timeout: 30000 });
  await waitStudioReady(page);
  await page.evaluate(() => {
    document.querySelector('[data-testid="pcb-enclosure-fit-section"]')?.scrollIntoView({ block: 'start', behavior: 'instant' });
  });
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
}

async function captureShot(page, name) {
  await page.evaluate(() => {
    document.querySelector('[data-testid="pcb-enclosure-fit-section"]')?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  });
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  const out = join(SHOT_DIR, name);
  await page.screenshot({ path: out, fullPage: true });
  return out;
}

await mkdir(SHOT_DIR, { recursive: true });
const server = await startViteServer();
const { chromium } = createRequire(join(PW_DIR, 'package.json'))('playwright');
const browser = await chromium.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--enable-unsafe-webgpu'],
});

const consoleErrors = [];
const pageErrors = [];
const shots = [];

const log = msg => process.stdout.write(`${msg}\n`);

async function openFreshPage() {
  const context = await browser.newContext({ viewport: { width: 1480, height: 1020 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  page.on('pageerror', err => pageErrors.push(err.stack ?? String(err)));
  page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
  await page.goto(BASE_URL, { waitUntil: 'networkidle', timeout: 30000 });
  await waitStudioReady(page);
  return { context, page };
}

try {
  log('[#758 browser] 1. Nominal PASS (holes +2.90 mm lid + 10x6 mm cutout + 3.5 mm plug)');
  const s1 = await openFreshPage();
  const gpuInfo = await s1.page.evaluate(async () => {
    const renderer = document.querySelector('.viewport')?.getAttribute('data-renderer') ?? null;
    const adapter = await navigator.gpu?.requestAdapter();
    const info = adapter?.info;
    return {
      renderer,
      vendor: info?.vendor ?? null,
      architecture: info?.architecture ?? null,
      isFallbackAdapter: Boolean(info?.isFallbackAdapter ?? adapter?.isFallbackAdapter ?? false),
    };
  });
  assert.equal(gpuInfo.renderer, 'webgpu', `Expected WebGPU renderer, got ${JSON.stringify(gpuInfo)}`);
  assert.equal(gpuInfo.vendor, 'apple', `Expected Apple GPU adapter, got ${JSON.stringify(gpuInfo)}`);
  assert.equal(gpuInfo.isFallbackAdapter, false, `Expected hardware Metal WebGPU adapter, got ${JSON.stringify(gpuInfo)}`);

  await openModel(s1.page, join(FIT_FIXTURES, 'enclosure-ref-v1.bcad'));
  await loadManifestAndFit(
    s1.page,
    join(KICAD_FIXTURES, 'ref-board-v1.manifest.json'),
    join(FIT_FIXTURES, 'enclosure-fit-passage.fit.json'),
  );

  assert.equal(await s1.page.locator('[data-testid="pcb-step-status"]').textContent(), 'VERIFIED');
  assert.equal(await s1.page.locator('[data-testid="pcb-fit-status"]').textContent(), 'FIT PASS');
  const fitText1 = await s1.page.locator('[data-testid="pcb-enclosure-fit-section"]').textContent();
  assert.match(fitText1 ?? '', /existing Interference covers base only/);
  assert.match(fitText1 ?? '', /4\/4 aligned/);
  assert.match(fitText1 ?? '', /\+2\.9 mm · PASS/);
  assert.match(fitText1 ?? '', /Open 10×6 mm at \(30, 7\.2\)/);
  assert.match(fitText1 ?? '', /3\.5 mm nosePASS/);
  shots.push(await captureShot(s1.page, 'pcb-758-01-nominal-pass.png'));

  log('[#758 browser] 2. Save .bcad and reopen in fresh Chrome context');
  const nominalDocBeforeSave = await s1.page.evaluate(() => JSON.parse(JSON.stringify(window.__studioDoc)));
  await s1.page.evaluate(() => {
    Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, writable: true, value: undefined });
  });
  const [download] = await Promise.all([
    s1.page.waitForEvent('download'),
    s1.page.getByRole('button', { name: 'Save', exact: true }).click(),
  ]);
  const savedBcadPath = join(SHOT_DIR, 'saved-enclosure-ref-v1.bcad');
  await download.saveAs(savedBcadPath);

  const s2 = await openFreshPage();
  await openModel(s2.page, savedBcadPath);
  await loadManifestAndFit(
    s2.page,
    join(KICAD_FIXTURES, 'ref-board-v1.manifest.json'),
    join(FIT_FIXTURES, 'enclosure-fit-passage.fit.json'),
  );
  assert.equal(await s2.page.locator('[data-testid="pcb-fit-status"]').textContent(), 'FIT PASS');
  const reopenedText = await s2.page.locator('[data-testid="pcb-enclosure-fit-section"]').textContent();
  assert.match(reopenedText ?? '', /4\/4 aligned/);
  assert.match(reopenedText ?? '', /\+2\.9 mm · PASS/);
  shots.push(await captureShot(s2.page, 'pcb-758-02-reopened-pass.png'));
  await s2.context.close();

  log('[#758 browser] 3. Interactive mounting hole misalignment (PCB +0.25 mm X) + Undo');
  await s1.page.locator('[data-browser-instance-path="pcb_asm"]').click();
  const pcbXInput = s1.page.locator('aside[aria-label="Instance"] input[aria-label="Instance X"]').first();
  await pcbXInput.waitFor();
  await pcbXInput.fill('55.25');
  await pcbXInput.press('Enter');
  await waitStudioReady(s1.page);
  await s1.page.locator('[data-browser-instance-path="pcb_asm"]').click({ modifiers: ['Meta'] });
  await s1.page.waitForFunction(
    () => document.querySelector('[data-testid="pcb-fit-status"]')?.textContent === 'FIT FAIL',
    null,
    { timeout: 30000 },
  );
  const holeFailText = await s1.page.locator('[data-testid="pcb-enclosure-fit-section"]').textContent();
  assert.match(holeFailText ?? '', /0\/4 aligned/);
  assert.match(holeFailText ?? '', /Δ 0\.25 mm/);
  // Read-only guarantee: only pcb_asm moved, other instances untouched
  const shiftedDoc = await s1.page.evaluate(() => JSON.parse(JSON.stringify(window.__studioDoc)));
  assert.deepEqual(shiftedDoc.instances.find(i => i.id === 'enc_base'), nominalDocBeforeSave.instances.find(i => i.id === 'enc_base'));
  assert.deepEqual(shiftedDoc.instances.find(i => i.id === 'enc_lid'), nominalDocBeforeSave.instances.find(i => i.id === 'enc_lid'));
  shots.push(await captureShot(s1.page, 'pcb-758-03-hole-misaligned.png'));

  await s1.page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitStudioReady(s1.page);
  await s1.page.waitForFunction(
    () => document.querySelector('[data-testid="pcb-fit-status"]')?.textContent === 'FIT PASS',
    null,
    { timeout: 30000 },
  );

  log('[#758 browser] 4. Interactive lid clash (Enclosure_Lid Z -> -4 mm) + Undo');
  await s1.page.locator('[data-browser-instance-path="enc_lid"]').click();
  const lidZInput = s1.page.locator('aside[aria-label="Instance"] input[aria-label="Instance Z"]').first();
  await lidZInput.waitFor();
  await lidZInput.fill('-4');
  await lidZInput.press('Enter');
  await waitStudioReady(s1.page);
  await s1.page.locator('[data-browser-instance-path="enc_lid"]').click({ modifiers: ['Meta'] });
  await s1.page.waitForFunction(
    () => document.querySelector('[data-testid="pcb-fit-status"]')?.textContent === 'FIT FAIL'
      && /52\.80 mm³/.test(document.querySelector('[data-testid="pcb-fit-lid-clearance"]')?.textContent ?? ''),
    null,
    { timeout: 30000 },
  );
  shots.push(await captureShot(s1.page, 'pcb-758-04-lid-clash.png'));

  await s1.page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitStudioReady(s1.page);
  await s1.page.waitForFunction(
    () => document.querySelector('[data-testid="pcb-fit-status"]')?.textContent === 'FIT PASS',
    null,
    { timeout: 30000 },
  );

  log('[#758 browser] 5. Port contrast (2.0 mm short-nose plug: Opening PASS, Plug BLOCKED 36.00 mm³)');
  await s1.page.locator('[data-testid="pcb-fit-spec-input"]').setInputFiles(join(FIT_FIXTURES, 'enclosure-fit-short-nose.fit.json'));
  await s1.page.waitForFunction(
    () => document.querySelector('[data-testid="pcb-fit-status"]')?.textContent === 'FIT FAIL'
      && /36\.00 mm³/.test(document.querySelector('[data-testid="pcb-fit-plug-J1_USB_C"]')?.textContent ?? ''),
    null,
    { timeout: 30000 },
  );
  await waitStudioReady(s1.page);
  const portCard = await s1.page.locator('[data-testid="pcb-fit-port-J1_USB_C"]').textContent();
  const plugCard = await s1.page.locator('[data-testid="pcb-fit-plug-J1_USB_C"]').textContent();
  assert.match(portCard ?? '', /PASS/);
  assert.match(portCard ?? '', /Open 10×6 mm/);
  assert.match(plugCard ?? '', /2 mm noseFAIL/);
  assert.match(plugCard ?? '', /36\.00 mm³/);
  shots.push(await captureShot(s1.page, 'pcb-758-05-port-contrast-short-nose.png'));

  log('[#758 browser] 6. Untested (미검사) omitted cablePlug vs Missing U2');
  await s1.page.locator('[data-testid="pcb-fit-spec-input"]').setInputFiles(join(FIT_FIXTURES, 'enclosure-fit-no-plug.fit.json'));
  await s1.page.waitForFunction(
    () => /UNTESTED · 미검사/.test(document.querySelector('[data-testid="pcb-fit-status"]')?.textContent ?? ''),
    null,
    { timeout: 30000 },
  );
  await waitStudioReady(s1.page);
  assert.match((await s1.page.locator('[data-testid="pcb-fit-plug-J1_USB_C"]').textContent()) ?? '', /UNTESTED · 미검사/);
  shots.push(await captureShot(s1.page, 'pcb-758-06-untested-no-plug.png'));
  await s1.context.close();

  log('[#758 browser] 7. Port Occlusion (enclosure-ref-v1-port-occluded.bcad)');
  const s3 = await openFreshPage();
  await openModel(s3.page, join(FIT_FIXTURES, 'enclosure-ref-v1-port-occluded.bcad'));
  await loadManifestAndFit(
    s3.page,
    join(KICAD_FIXTURES, 'ref-board-v1.manifest.json'),
    join(FIT_FIXTURES, 'enclosure-fit-passage.fit.json'),
  );
  await s3.page.waitForFunction(
    () => /OCCLUDED · FAIL/.test(document.querySelector('[data-testid="pcb-fit-port-J1_USB_C"]')?.textContent ?? ''),
    null,
    { timeout: 30000 },
  );
  assert.equal(await s3.page.locator('[data-testid="pcb-fit-status"]').textContent(), 'FIT FAIL');
  shots.push(await captureShot(s3.page, 'pcb-758-07-port-occluded.png'));
  await s3.context.close();

  log('[#758 browser] 8. Missing U2 STEP model -> UNTESTED · 미검사');
  const s4 = await openFreshPage();
  await openModel(s4.page, join(FIT_FIXTURES, 'enclosure-ref-v1-missing-u2.bcad'));
  await loadManifestAndFit(
    s4.page,
    join(KICAD_FIXTURES, 'ref-board-v1.manifest.json'),
    join(FIT_FIXTURES, 'enclosure-fit-passage.fit.json'),
  );
  const missingStatus = await s4.page.locator('[data-testid="pcb-fit-status"]').textContent();
  assert.match(missingStatus ?? '', /UNTESTED · 미검사/);
  const untestedReasons = await s4.page.locator('[data-testid="pcb-fit-summary-notes"]').textContent();
  assert.match(untestedReasons ?? '', /U2/);
  shots.push(await captureShot(s4.page, 'pcb-758-08-missing-u2-untested.png'));
  await s4.context.close();

  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('\n')}`);
  assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join('\n')}`);

  log(JSON.stringify({
    status: 'PASS',
    port: PORT,
    gpuInfo,
    shots,
    consoleErrorCount: consoleErrors.length,
    pageErrorCount: pageErrors.length,
  }, null, 2));
} finally {
  await browser.close();
  server.close();
}
