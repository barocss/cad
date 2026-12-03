// Run against desktop Studio with STUDIO_URL, SHOT_DIR and a cached Playwright installation.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const fixtures = resolve(import.meta.dirname, '../../../packages/barocss-cad-model/test/fixtures');
const fit = join(fixtures, 'pcb-enclosure-fit/enclosure-fit-nominal.fit.json');
const initial = join(fixtures, 'pcb-enclosure-fit/enclosure-ref-v1.bcad');
const previous = join(fixtures, 'kicad-step-reference/ref-board-v1.manifest.json');
const revision = join(fixtures, 'pcb-revision-diff');
const step = join(revision, 'ref-board-v2-fit-pass.step');
const manifest = join(revision, 'ref-board-v2.manifest.json');
const output = process.env.SHOT_DIR ?? '/tmp/cad-1458-shots';
mkdirSync(output, { recursive: true });

const populated = JSON.parse(readFileSync(manifest, 'utf8'));
Object.assign(populated.components.find(component => component.refdes === 'J2'), { populated: true, dnp: false });
const missing = { name: 'expected-j2.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(populated)) };
const pw = process.env.PW_DIR ?? '/Users/user/.cache/barocss-playwright';
const { chromium } = createRequire(join(pw, 'package.json'))('playwright');
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  args: ['--enable-unsafe-webgpu'],
});
const errors = [];
const stale = 'STALE · 미재검사';
const untested = 'UNTESTED · 미검사';
const pass = 'ALIGNMENT AND CLEARANCE PASS';

async function openModel(file) {
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 }, acceptDownloads: false });
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(process.env.STUDIO_URL ?? 'http://127.0.0.1:5312', { waitUntil: 'domcontentloaded' });
  await page.locator('.viewport[data-renderer="webgpu"]').waitFor({ timeout: 60000 });
  await page.locator('input[aria-label="Model file"]').setInputFiles(file);
  await page.waitForFunction(() => window.__studioDoc?.instances?.some(i => i.id === 'pcb_asm'));
  return page;
}

async function status(page, id, expected) {
  try {
    await page.waitForFunction(([id, expected]) =>
      document.querySelector('[data-testid="' + id + '"]')?.textContent === expected,
    [id, expected], { timeout: 45000 });
  } catch (error) {
    const actual = await page.getByTestId(id).allTextContents();
    throw new Error(`Expected ${id} to read "${expected}", got ${JSON.stringify(actual)}`, { cause: error });
  }
}

async function checkFit(page, verdict, mode) {
  await status(page, 'pcb-fit-status', verdict);
  const results = await page.getByTestId('pcb-enclosure-fit-section').innerText();
  assert.match(results, /4\/4 aligned/);
  assert.match(await page.getByTestId('pcb-fit-hole-MH1').innerText(), /Passage · Not requested/);
  assert.match(results, /Rev 2b/);
  if (mode === 'missing') assert.match(results, /missing 3D geometry \(J2\)/);
  if (mode === 'unknown') assert.match(results, /completeness unknown/);
  if (mode !== 'unknown') assert.match(results, /barocss-kicad-ref-board-v2/);
}

async function save(page, name) {
  // Exercise the Save command and native writer without opening a system dialog.
  await page.evaluate(() => {
    window.showSaveFilePicker = async () => ({
      createWritable: async () => ({
        write: async data => { window.savedPcbBytes = [...new Uint8Array(await new Blob([data]).arrayBuffer())]; },
        close: async () => {},
      }),
    });
  });
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.waitForFunction(() => window.savedPcbBytes?.length > 0);
  const file = join(output, name + '.bcad');
  writeFileSync(file, Buffer.from(await page.evaluate(() => window.savedPcbBytes)));
  return file;
}

let present;
let activePage;
try {
  for (const mode of ['unknown', 'dnp', 'missing', 'present']) {
    const page = await openModel(initial);
    activePage = page;
    await page.getByTestId('pcb-step-manifest-input').setInputFiles(previous);
    await status(page, 'pcb-step-status', 'VERIFIED');
    await page.getByTestId('pcb-fit-spec-input').setInputFiles(fit);
    await status(page, 'pcb-fit-status', pass);
    await page.getByTestId('pcb-rev-file-input').setInputFiles(mode === 'present' ? present : step);
    await status(page, 'pcb-rev-status', 'DIFF READY');
    const candidateInput = page.getByTestId('pcb-rev-manifest-input');
    if (mode === 'unknown') {
      await candidateInput.setInputFiles({ name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from('{}') });
      await page.getByTestId('pcb-rev-error').waitFor();
      assert.equal(await page.getByTestId('pcb-rev-apply').isDisabled(), true);
      await candidateInput.setInputFiles(previous);
      await status(page, 'pcb-rev-status', 'AMBIGUOUS · 차단됨');
      assert.equal(await page.getByTestId('pcb-rev-apply').isDisabled(), true);
      await page.getByTestId('pcb-rev-population').getByRole('button', { name: 'Clear' }).click();
      await status(page, 'pcb-rev-status', 'DIFF READY');
      assert.match(await page.getByTestId('pcb-rev-population').innerText(), /completeness unknown/);
    } else {
      await candidateInput.setInputFiles(mode === 'dnp' ? manifest : missing);
      await page.waitForFunction(() => document.querySelector('[data-testid="pcb-rev-population"]')?.textContent.includes('barocss-kicad-ref-board-v2'));
      await status(page, 'pcb-rev-status', 'DIFF READY');
    }
    await page.getByTestId('pcb-rev-apply').click();
    await status(page, 'pcb-fit-status', stale);
    await page.getByTestId('pcb-fit-rerun').click();
    const verdict = mode === 'missing' || mode === 'unknown' ? untested : pass;
    await checkFit(page, verdict, mode);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await status(page, 'pcb-fit-status', pass);
    assert.match(await page.getByTestId('pcb-fit-population').innerText(), /ref-board-v1/);
    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    await checkFit(page, verdict, mode);
    const saved = await save(page, 'rev2b-' + mode);
    await page.close();
    const fresh = await openModel(saved);
    activePage = fresh;
    await fresh.getByTestId('pcb-fit-spec-input').setInputFiles(fit);
    await checkFit(fresh, verdict, mode);
    await fresh.getByTestId('pcb-fit-status').evaluate(el => el.scrollIntoView({ block: 'start' }));
    await fresh.screenshot({ path: join(output, mode + '.png') });
    if (mode === 'dnp') {
      const control = await fresh.evaluate(() => {
        const board = structuredClone(window.__studioDoc.instances.find(i => i.id === 'pcb_asm'));
        const sensor = board.doc.instances.find(i => i.name === 'U2');
        // The present control adds a small solid at the manifest's J2 placement.
        board.doc.instances.push({ ...structuredClone(sensor), id: 'control_j2', name: 'J2', position: [34, 10, 1.6] });
        const control = structuredClone(window.__studioDoc);
        delete control.pcbFitBinding;
        control.instances = [board];
        return control;
      });
      present = { name: 'present-j2.bcad', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(control)) };
      // Only population expectations change here. The board and fit spec stay identical.
      await fresh.getByTestId('pcb-step-manifest-input').setInputFiles(missing);
      await status(fresh, 'pcb-fit-status', stale);
      await fresh.getByTestId('pcb-fit-rerun').click();
      await checkFit(fresh, untested, 'missing');
    }
    await fresh.close();
    process.stdout.write(`PASS ${mode} preview, replacement, re-check, Undo, Redo, Save and fresh Open\n`);
  }
  assert.deepEqual(errors, []);
} catch (error) {
  if (activePage && !activePage.isClosed()) {
    for (const id of ['pcb-revision-section', 'pcb-enclosure-fit-section']) {
      process.stderr.write((await activePage.getByTestId(id).allTextContents()).join('\n') + '\n');
    }
    await activePage.screenshot({ path: join(output, 'failed.png') });
  }
  throw error;
} finally {
  await browser.close();
}
