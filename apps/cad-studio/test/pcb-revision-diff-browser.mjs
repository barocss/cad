/* eslint-disable no-console */
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');
const FIT_FIXTURES = join(REPO_ROOT, 'packages/barocss-cad-model/test/fixtures/pcb-enclosure-fit');
const KICAD_FIXTURES = join(REPO_ROOT, 'packages/barocss-cad-model/test/fixtures/kicad-step-reference');
const REV_FIXTURES = join(REPO_ROOT, 'packages/barocss-cad-model/test/fixtures/pcb-revision-diff');
const SHOT_DIR = process.env.SHOT_DIR ?? '/tmp/cad-759-shots';
const URL = process.env.STUDIO_URL ?? 'http://127.0.0.1:5312';
const CHROME = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PW_DIR = process.env.PW_DIR ?? '/Users/user/.cache/barocss-playwright';

mkdirSync(SHOT_DIR, { recursive: true });
const log = (...args) => console.log(...args);

async function waitStablePaint(page, frames = 3) {
  await page.evaluate(
    count =>
      new Promise(resolvePromise => {
        let i = 0;
        const tick = () => (++i >= count ? resolvePromise() : requestAnimationFrame(tick));
        requestAnimationFrame(tick);
      }),
    frames,
  );
}

async function openModel(page, filePath) {
  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.viewport[data-renderer="webgpu"]', { timeout: 30000 });
  await page.waitForFunction(
    () => typeof window.__studioDoc !== 'undefined' && document.querySelectorAll('canvas').length >= 1,
    null,
    { timeout: 30000 },
  );
  await page.locator('input[aria-label="Model file"]').setInputFiles(filePath);
  await page.waitForFunction(() => (window.__studioDoc?.instances?.length ?? 0) >= 3, null, { timeout: 60000 });
}

async function loadManifestAndFit(page, manifestPath, fitSpecPath) {
  await page.locator('[data-testid="pcb-step-manifest-input"]').setInputFiles(manifestPath);
  await page.waitForFunction(
    () => document.querySelector('[data-testid="pcb-step-status"]')?.textContent === 'VERIFIED',
    null,
    { timeout: 30000 },
  );
  await page.locator('[data-testid="pcb-fit-spec-input"]').setInputFiles(fitSpecPath);
  await page.waitForSelector('[data-testid="pcb-fit-status"]', { timeout: 30000 });
  await page.evaluate(() => {
    document.querySelector('[data-testid="pcb-enclosure-fit-section"]')?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  });
}

async function captureShot(page, name) {
  await waitStablePaint(page, 4);
  const path = join(SHOT_DIR, name);
  await page.screenshot({ path });
  return path;
}

const { chromium } = createRequire(join(PW_DIR, 'package.json'))('playwright');
const browser = await chromium.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--enable-unsafe-webgpu'],
});

const consoleErrors = [];
const pageErrors = [];
const contexts = [];

async function openFreshPage() {
  const context = await browser.newContext({
    viewport: { width: 1480, height: 1020 },
    deviceScaleFactor: 2,
    acceptDownloads: true,
  });
  contexts.push(context);
  const page = await context.newPage();
  page.on('console', msg => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', err => pageErrors.push(String(err)));
  return { context, page };
}

try {
  const s1 = await openFreshPage();
  log('[#759 browser] 1. Open baseline enclosure-ref-v1.bcad & verify Metal WebGPU + Rev A ALIGNMENT AND CLEARANCE PASS');
  await openModel(s1.page, join(FIT_FIXTURES, 'enclosure-ref-v1.bcad'));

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
  log('[#759 browser] GPU:', JSON.stringify(gpuInfo));
  assert.equal(gpuInfo.renderer, 'webgpu');
  assert.equal(gpuInfo.vendor, 'apple');
  assert.equal(gpuInfo.isFallbackAdapter, false);

  await loadManifestAndFit(
    s1.page,
    join(KICAD_FIXTURES, 'ref-board-v1.manifest.json'),
    join(FIT_FIXTURES, 'enclosure-fit-nominal.fit.json'),
  );
  await s1.page.waitForFunction(
    () => document.querySelector('[data-testid="pcb-fit-status"]')?.textContent === 'ALIGNMENT AND CLEARANCE PASS',
    null,
    { timeout: 30000 },
  );

  const baselineSnapshot = await s1.page.evaluate(() => JSON.parse(JSON.stringify(window.__studioDoc)));

  log('[#759 browser] 2. Ambiguity safety guard: origin-shifted and duplicate/unresolved IDs refuse auto-apply');
  await s1.page.locator('[data-testid="pcb-rev-file-input"]').setInputFiles(join(REV_FIXTURES, 'ref-board-v2-origin-shifted.step'));
  await s1.page.waitForFunction(
    () => document.querySelector('[data-testid="pcb-rev-status"]')?.textContent === 'AMBIGUOUS · 차단됨',
    null,
    { timeout: 30000 },
  );
  assert.equal(await s1.page.locator('[data-testid="pcb-rev-apply"]').isDisabled(), true, 'Replace board MUST be disabled on origin mismatch');
  assert.match((await s1.page.locator('[data-testid="pcb-rev-ambiguity-alert"]').textContent()) ?? '', /board_origin_mismatch/);
  // Explicit user confirmation of suggested origin offset unblocks diff preview cleanly
  await s1.page.locator('[data-testid="pcb-rev-confirm-origin-offset"]').click();
  await s1.page.waitForFunction(
    () => document.querySelector('[data-testid="pcb-rev-status"]')?.textContent === 'DIFF READY',
    null,
    { timeout: 10000 },
  );
  assert.equal(await s1.page.locator('[data-testid="pcb-rev-apply"]').isDisabled(), false);
  await s1.page.locator('[data-testid="pcb-rev-cancel"]').click();
  await s1.page.waitForFunction(() => !document.querySelector('[data-testid="pcb-revision-section"]'), null, { timeout: 10000 });

  await s1.page.locator('[data-testid="pcb-rev-file-input"]').setInputFiles(join(REV_FIXTURES, 'ref-board-v2-ambiguous-id.step'));
  await s1.page.waitForFunction(
    () => document.querySelector('[data-testid="pcb-rev-status"]')?.textContent === 'AMBIGUOUS · 차단됨',
    null,
    { timeout: 30000 },
  );
  assert.equal(await s1.page.locator('[data-testid="pcb-rev-apply"]').isDisabled(), true, 'Replace board MUST be disabled on duplicate/unresolved IDs');
  const ambAlertText = (await s1.page.locator('[data-testid="pcb-rev-ambiguity-alert"]').textContent()) ?? '';
  assert.match(ambAlertText, /component_identity_duplicate/);
  assert.match(ambAlertText, /component_identity_unresolved/);
  await s1.page.evaluate(() => {
    document.querySelector('[data-testid="pcb-revision-section"]')?.scrollIntoView({ block: 'start', behavior: 'instant' });
  });
  const shots = [];
  shots.push(await captureShot(s1.page, 'pcb-759-01-ambiguity-refused.png'));
  await s1.page.locator('[data-testid="pcb-rev-cancel"]').click();

  log('[#759 browser] 3. Revision A -> B diff preview (MH4 moved, J1 moved, U1 +4mm height) & Cancel leaves Rev A untouched');
  await s1.page.locator('[data-testid="pcb-rev-file-input"]').setInputFiles(join(REV_FIXTURES, 'ref-board-v2.step'));
  await s1.page.waitForFunction(
    () => document.querySelector('[data-testid="pcb-rev-status"]')?.textContent === 'DIFF READY',
    null,
    { timeout: 30000 },
  );
  assert.equal(await s1.page.locator('[data-testid="pcb-rev-apply"]').isDisabled(), false);
  const diffText = (await s1.page.locator('[data-testid="pcb-revision-section"]').textContent()) ?? '';
  assert.match(diffText, /MH4 · MOVED HOLE/);
  assert.match(diffText, /J1 · CONNECTOR · MOVED/);
  assert.match(diffText, /U1 · COMPONENT · HEIGHT/);
  assert.match(diffText, /Unchanged:.*MH1.*MH2.*MH3/);
  assert.match(diffText, /K1.*K2.*U2/);
  await s1.page.evaluate(() => {
    document.querySelector('[data-testid="pcb-revision-section"]')?.scrollIntoView({ block: 'start', behavior: 'instant' });
  });
  shots.push(await captureShot(s1.page, 'pcb-759-02-diff-preview.png'));

  // Cancel must leave board & ALIGNMENT AND CLEARANCE PASS untouched
  await s1.page.locator('[data-testid="pcb-rev-cancel"]').click();
  await s1.page.waitForFunction(() => !document.querySelector('[data-testid="pcb-revision-section"]'), null, { timeout: 10000 });
  const afterCancelDoc = await s1.page.evaluate(() => JSON.parse(JSON.stringify(window.__studioDoc)));
  assert.deepEqual(afterCancelDoc, baselineSnapshot, 'Cancel MUST leave document completely untouched');
  assert.equal(await s1.page.locator('[data-testid="pcb-fit-status"]').textContent(), 'ALIGNMENT AND CLEARANCE PASS');

  log('[#759 browser] 4. Explicit Replace -> stale fit invalidation (NEVER displays prior ALIGNMENT AND CLEARANCE PASS)');
  await s1.page.locator('[data-testid="pcb-rev-file-input"]').setInputFiles(join(REV_FIXTURES, 'ref-board-v2.step'));
  await s1.page.waitForFunction(
    () => document.querySelector('[data-testid="pcb-rev-status"]')?.textContent === 'DIFF READY',
    null,
    { timeout: 30000 },
  );
  await s1.page.getByTestId('pcb-rev-manifest-input').setInputFiles(join(REV_FIXTURES, 'ref-board-v2.manifest.json'));
  await s1.page.getByTestId('pcb-rev-population').filter({ hasText: 'barocss-kicad-ref-board-v2' }).waitFor();
  await s1.page.waitForFunction(() => {
    const apply = document.querySelector('[data-testid="pcb-rev-apply"]');
    return apply instanceof HTMLButtonElement && !apply.disabled;
  });
  await s1.page.locator('[data-testid="pcb-rev-apply"]').click();
  await s1.page.waitForFunction(
    () => !document.querySelector('[data-testid="pcb-revision-section"]')
      && document.querySelector('[data-testid="pcb-fit-status"]')?.textContent === 'STALE · 미재검사',
    null,
    { timeout: 30000 },
  );
  assert.equal(await s1.page.locator('[data-testid="pcb-fit-stale-banner"]').isVisible(), true);
  assert.equal(await s1.page.locator('[data-testid="pcb-fit-hole-MH1"]').count(), 0, 'Stale mounting hole results must not remain visible');
  await s1.page.evaluate(() => {
    document.querySelector('[data-testid="pcb-enclosure-fit-section"]')?.scrollIntoView({ block: 'start', behavior: 'instant' });
  });
  shots.push(await captureShot(s1.page, 'pcb-759-03-stale-invalidated.png'));

  log('[#759 browser] 5. Re-run Stage 2 fit check -> Rev B FIT FAIL & verify enclosure instances untouched');
  await s1.page.waitForFunction(
    () => {
      const btn = document.querySelector('[data-testid="pcb-fit-rerun"]');
      return btn instanceof HTMLButtonElement && !btn.disabled;
    },
    null,
    { timeout: 30000 },
  );
  await s1.page.locator('[data-testid="pcb-fit-rerun"]').click();
  await s1.page.waitForFunction(
    () => document.querySelector('[data-testid="pcb-fit-status"]')?.textContent === 'FIT FAIL',
    null,
    { timeout: 30000 },
  );
  const failText = (await s1.page.locator('[data-testid="pcb-enclosure-fit-section"]').textContent()) ?? '';
  assert.match(failText, /3\/4 aligned/);
  assert.match(failText, /52\.80 mm³|52\.8 mm³/);
  assert.match(failText, /MH4.*FAIL/);
  assert.match(failText, /J1.*FAIL/);
  const replacedDoc = await s1.page.evaluate(() => JSON.parse(JSON.stringify(window.__studioDoc)));
  const encBaseBefore = baselineSnapshot.instances.find(i => i.id === 'enc_base');
  const encLidBefore = baselineSnapshot.instances.find(i => i.id === 'enc_lid');
  const encBaseAfter = replacedDoc.instances.find(i => i.id === 'enc_base');
  const encLidAfter = replacedDoc.instances.find(i => i.id === 'enc_lid');
  assert.deepEqual(encBaseAfter, encBaseBefore, 'enc_base MUST remain untouched after replacement');
  assert.deepEqual(encLidAfter, encLidBefore, 'enc_lid MUST remain untouched after replacement');
  assert.equal(replacedDoc.instances.find(i => i.id === 'pcb_asm')?.part?.rev, '2');
  await s1.page.evaluate(() => {
    document.querySelector('[data-testid="pcb-enclosure-fit-section"]')?.scrollIntoView({ block: 'start', behavior: 'instant' });
  });
  shots.push(await captureShot(s1.page, 'pcb-759-04-fit-fail-rechecked.png'));

  log('[#759 browser] 6. Single Undo -> restores Rev A & ALIGNMENT AND CLEARANCE PASS; Single Redo -> restores Rev B & FIT FAIL');
  await s1.page.locator('button[aria-label="Undo"]').click();
  await s1.page.waitForFunction(
    () => document.querySelector('[data-testid="pcb-fit-status"]')?.textContent === 'ALIGNMENT AND CLEARANCE PASS',
    null,
    { timeout: 30000 },
  );
  const afterUndoDoc = await s1.page.evaluate(() => JSON.parse(JSON.stringify(window.__studioDoc)));
  assert.deepEqual(afterUndoDoc.instances.find(i => i.id === 'pcb_asm')?.part, baselineSnapshot.instances.find(i => i.id === 'pcb_asm')?.part);

  await s1.page.locator('button[aria-label="Redo"]').click();
  await s1.page.waitForFunction(
    () => document.querySelector('[data-testid="pcb-fit-status"]')?.textContent === 'FIT FAIL',
    null,
    { timeout: 30000 },
  );
  const afterRedoDoc = await s1.page.evaluate(() => JSON.parse(JSON.stringify(window.__studioDoc)));
  assert.equal(afterRedoDoc.instances.find(i => i.id === 'pcb_asm')?.part?.rev, '2');

  log('[#759 browser] 7. Save .bcad & reopen in fresh Chromium context -> verify Rev B + FIT FAIL persistence');
  await s1.page.evaluate(() => {
    Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, writable: true, value: undefined });
  });
  const [download] = await Promise.all([
    s1.page.waitForEvent('download'),
    s1.page.getByRole('button', { name: 'Save', exact: true }).click(),
  ]);
  const savedBcadPath = join(SHOT_DIR, 'saved-enclosure-rev2.bcad');
  await download.saveAs(savedBcadPath);

  const s2 = await openFreshPage();
  await openModel(s2.page, savedBcadPath);
  const reopenedBinding = await s2.page.evaluate(() => window.__studioDoc?.pcbFitBinding);
  assert.equal(reopenedBinding?.revision, '2');
  assert.equal(reopenedBinding?.manifest?.specimen.id, 'barocss-kicad-ref-board-v2');
  await s2.page.getByTestId('pcb-step-status').filter({ hasText: /^VERIFIED$/ }).waitFor();
  const reopenedBoardReport = await s2.page.getByTestId('step-assembly-check-panel').innerText();
  assert.match(reopenedBoardReport, /4\/4 verified/);
  assert.match(reopenedBoardReport, /5\/5 populated · 1 DNP · 0 missing STEP/);
  await s2.page.getByTestId('pcb-fit-spec-input').setInputFiles(join(FIT_FIXTURES, 'enclosure-fit-nominal.fit.json'));
  await s2.page.waitForFunction(
    () => document.querySelector('[data-testid="pcb-fit-status"]')?.textContent === 'FIT FAIL',
    null,
    { timeout: 30000 },
  );
  const reloadedText = (await s2.page.locator('[data-testid="pcb-enclosure-fit-section"]').textContent()) ?? '';
  assert.match(reloadedText, /3\/4 aligned/);
  assert.match(reloadedText, /barocss-kicad-ref-board-v2/);
  assert.match(reloadedText, /52\.80 mm³|52\.8 mm³/);
  await s2.page.evaluate(() => {
    document.querySelector('[data-testid="pcb-enclosure-fit-section"]')?.scrollIntoView({ block: 'start', behavior: 'instant' });
  });
  shots.push(await captureShot(s2.page, 'pcb-759-05-bcad-reloaded-fit-fail.png'));

  assert.equal(consoleErrors.length, 0, `Unexpected console errors: ${consoleErrors.join('; ')}`);
  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join('; ')}`);

  log(JSON.stringify({ status: 'PASS', gpuInfo, shots, consoleErrors: 0, pageErrors: 0 }, null, 2));
} finally {
  for (const c of contexts) await c.close().catch(() => {});
  await browser.close();
}
