// Real Chrome Metal WebGPU verification for #826 on dedicated Vite port 5305:
// Starts from apps/cad-studio/test/fixtures/assembly-steps.bcad, adds nested repeated occurrences (sub1, sub2)
// and per-occurrence path mates, tests authoring, part-to-step & step-to-part navigation, connection highlights
// (active cyan, partner amber, mating faces, exploded 3D link overlay), faded vs hidden nested children, stale/conflict
// display, host removal refusal, Save + fresh Open, Close steps cleanup, and placement/mate/BOM/STEP invariance.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { createServer } from 'vite';
import { installAssemblyRenderObserver } from './assembly-render-observer.mjs';

const APP_DIR = resolve(import.meta.dirname, '..');
const FIXTURE_PATH = join(APP_DIR, 'test', 'fixtures', 'assembly-steps.bcad');
const PORT = 5305;

const pwDir = process.env.PW_DIR || '/Users/user/.cache/barocss-playwright/node_modules/playwright';
const chromePath = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const outDir = resolve(process.argv[2] || '/tmp/issue-826-browser-artifacts');

async function loadCadModelHelper() {
  const built = await build({
    stdin: {
      contents: `
        export { emptyDoc, rectanglePart } from '@barocss/cad-model/engine/doc';
        export { evaluateDoc, exportStudioStep } from '@barocss/cad-model/engine/evaluate';
        export { addMate, addPart } from '@barocss/cad-model/assembly/edit';
        export { bomView, deriveBom } from '@barocss/cad-model/team/assembly';
        export { encodeStudioFile, readStudioFile } from '@barocss/cad-model/engine/container';
      `,
      resolveDir: APP_DIR,
      sourcefile: 'nested-826-helper.ts',
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    write: false,
  });
  return import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].contents).toString('base64')}`);
}

async function buildFixtures(model) {
  const raw = JSON.parse(await readFile(FIXTURE_PATH, 'utf8'));
  const subLower = model.rectanglePart(18, 14, 10);
  const subUpper = model.rectanglePart(14, 10, 14);

  let subDoc = model.addPart(model.emptyDoc(), { name: 'Lower', doc: subLower, position: [0, 0, 0], grounded: true }).doc;
  subDoc = { ...subDoc, instances: [{ ...subDoc.instances[0], id: 'lower', part: { id: 'carrier-lower', rev: 'A' } }] };
  subDoc = model.addPart(subDoc, { name: 'Upper', doc: subUpper, position: [2, 2, 10] }).doc;
  subDoc = { ...subDoc, instances: [subDoc.instances[0], { ...subDoc.instances[1], id: 'upper', part: { id: 'carrier-upper', rev: 'A' } }] };

  let d = raw;
  d = model.addPart(d, { name: 'Carrier 1', doc: subDoc, position: [14, 38, 0] }).doc;
  const sub1Idx = d.instances.length - 1;
  d = { ...d, instances: d.instances.map((i, k) => k === sub1Idx ? { ...i, id: 'sub1', part: { id: 'carrier', rev: 'A' } } : i) };
  d = model.addPart(d, { name: 'Carrier 2', doc: subDoc, position: [64, 38, 0] }).doc;
  const sub2Idx = d.instances.length - 1;
  d = { ...d, instances: d.instances.map((i, k) => k === sub2Idx ? { ...i, id: 'sub2', part: { id: 'carrier', rev: 'A' } } : i) };

  d = model.addMate(d, { kind: 'coincident', a: { part: 'base', face: 'n1.top' }, b: { part: 'sub1/lower', face: 'n1.bottom' } }).doc;
  d = model.addMate(d, { kind: 'coincident', a: { part: 'post', face: 'n1.top' }, b: { part: 'cap', face: 'n1.bottom' } }).doc;
  d = model.addMate(d, { kind: 'coincident', a: { part: 'sub1/upper', face: 'n1.top' }, b: { part: 'sub2/lower', face: 'n1.bottom' } }).doc;
  return d;
}

const model = await loadCadModelHelper();
await mkdir(outDir, { recursive: true });
const plainBaselineDoc = await buildFixtures(model);
const startFile = join(outDir, 'nested-steps-start.bcad');
await writeFile(startFile, JSON.stringify(plainBaselineDoc, null, 2));

const server = await createServer({
  root: APP_DIR,
  configFile: join(APP_DIR, 'vite.config.ts'),
  cacheDir: join(outDir, 'vite-cache'),
  server: { host: '127.0.0.1', port: PORT, strictPort: true },
  logLevel: 'error',
});
await server.listen();
const baseUrl = `http://127.0.0.1:${PORT}`;
assert.equal(new URL(server.resolvedUrls.local[0]).port, String(PORT));

const { chromium } = createRequire(join(pwDir, 'package.json'))('playwright');
const browser = await chromium.launch({ executablePath: chromePath, headless: true, args: ['--enable-unsafe-webgpu'] });
const errors = [];
const consoleErrors = [];
let context = null;

try {
  const newSession = async () => {
    if (context) await context.close();
    context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(e.stack ?? String(e)));
    page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
    page.on('dialog', d => d.accept());
    await page.goto(baseUrl, { timeout: 30000 });
    await page.waitForSelector('.viewport[data-renderer="webgpu"]', { timeout: 30000 });
    await page.waitForFunction(() => { const s = window.__studioBodies?.(); return window.__studioFresh === true && s?.fresh && s.massReady; }, null, { timeout: 60000 });
    return page;
  };

  let page = await newSession();
  const ready = () => page.waitForFunction(() => { const s = window.__studioBodies?.(); return window.__studioFresh === true && s?.fresh && s.massReady; }, null, { timeout: 60000 });
  const docNow = () => page.evaluate(() => JSON.parse(JSON.stringify(window.__studioDoc)));
  const settle = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  const shot = async name => { await ready(); await settle(); await page.screenshot({ path: join(outDir, name), fullPage: true }); };
  const panel = () => page.getByRole('complementary', { name: 'Assembly steps panel', exact: true });
  const btn = name => panel().getByRole('button', { name, exact: true });
  const openFile = async (file, expectedNodeCount) => {
    await page.setInputFiles('input[aria-label="Model file"]', file);
    await page.waitForFunction(n => window.__studioDoc?.nodes?.length === n, expectedNodeCount, { timeout: 60000 });
    await ready();
  };
  const openPaletteCommand = async text => {
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('Space');
    await page.locator('.palette input').fill(text);
    await page.keyboard.press('Enter');
  };
  const edit = async act => {
    const prev = await docNow();
    await act();
    await page.waitForFunction(p => JSON.stringify(window.__studioDoc) !== p, JSON.stringify(prev), { timeout: 30000 });
    await ready();
    return docNow();
  };

  // 1. Open nested+top-level assembly baseline in real Chrome Metal WebGPU
  await openFile(startFile, plainBaselineDoc.nodes.length);
  await installAssemblyRenderObserver(page);
  await shot('01-opened-nested-scene.png');

  // 2. Open Steps panel & author Step 1..5 (nested, top-level repeated, whole repeated sub2)
  await openPaletteCommand('Assembly steps');
  await panel().waitFor();
  await page.getByRole('button', { name: 'Show the parts of Carrier 1', exact: true }).click();
  await page.locator('[data-browser-instance-path="sub1/lower"]').click();
  await edit(() => btn('New step from selection').click());
  const nameField = panel().getByLabel('Step name', { exact: true });
  await nameField.fill('Carrier 1 Lower');
  await edit(() => nameField.press('Enter'));

  // With only 1 step, unassigned parts still show on that last step; add Steps 2..5 next so Step 1 hides waiting parts.
  await page.locator('[data-browser-instance-path="b1"]').click();
  await edit(() => btn('New step from selection').click());
  await nameField.fill('Blocks');
  await edit(() => nameField.press('Enter'));
  await page.locator('[data-browser-instance-path="b2"]').click();
  await edit(() => btn('Add selected parts to this step').click());

  await page.locator('[data-browser-instance-path="post"]').click();
  await edit(() => btn('New step from selection').click());
  await nameField.fill('Post & Cap');
  await edit(() => nameField.press('Enter'));
  await page.locator('[data-browser-instance-path="cap"]').click();
  await edit(() => btn('Add selected parts to this step').click());
  await page.getByRole('group', { name: 'Views', exact: true }).getByRole('button', { name: 'Iso', exact: true }).click();
  await edit(() => btn('Capture view').click());

  await page.locator('[data-browser-instance-path="sub1/upper"]').click();
  await edit(() => btn('New step from selection').click());
  await nameField.fill('Carrier 1 Upper');
  await edit(() => nameField.press('Enter'));

  await page.locator('[data-browser-instance-path="sub2"]').click();
  await edit(() => btn('New step from selection').click());
  await nameField.fill('Carrier 2');
  await edit(() => nameField.press('Enter'));
  await edit(() => panel().getByLabel('Step explode', { exact: true }).selectOption('1'));

  await panel().locator('[data-step-connection="m3"][data-partner-state="installed"][data-mate-status="solved"]').waitFor();
  await page.locator('[title="Frame all (F)"]').click();
  await settle();
  const connStep5 = await page.evaluate(() => window.__studioStepConnections());
  assert.deepEqual(connStep5.highlights?.instances, ['sub1#1']);
  assert.ok(connStep5.overlay?.segments?.length >= 6, 'exploded mate across sub1/upper and sub2/lower renders 3D connector line');
  const overlayMeshesStep5 = await page.evaluate(() => window.__studioViewer.meshList.filter(m => m.name?.startsWith('overlay:steps:connections')).map(m => m.name).sort());
  assert.deepEqual(overlayMeshesStep5, ['overlay:steps:connections:lines', 'overlay:steps:connections:points']);
  const obsStep5Next = await page.evaluate(() => window.__assemblyRenderObserver.read());
  await shot('04-step5-exploded-nested-connection.png');

  // 3. Navigate back to Step 1 and verify base + partial sub1 (`sub1/lower` visible, `sub1/upper` hidden!)
  await btn('Go to step 1: Carrier 1 Lower').click();
  await panel().locator('[data-step-connection="m1"][data-partner-state="base"][data-mate-status="solved"]').waitFor();
  await settle();
  const connStep1 = await page.evaluate(() => window.__studioStepConnections());
  assert.equal(connStep1.highlights?.base, true);
  assert.ok(connStep1.overlay?.points?.length >= 4);
  const obsStep1 = await page.evaluate(() => window.__assemblyRenderObserver.read());
  assert.equal(obsStep1.renderer, 'webgpu');
  const sub1Render = obsStep1.instances.find(i => i.id === 'sub1');
  assert.equal(sub1Render.surfaces.filter(s => s.visible).length, 1, 'only sub1/lower surface visible on Step 1');
  assert.equal(obsStep1.visibleIds.includes('sub2'), false, 'sub2 hidden on Step 1');
  await shot('02-step1-nested-base-connection.png');

  // 4. Faded waiting parts mode keeps sub1/lower opaque & dims sub1/upper + sub2
  await panel().getByRole('button', { name: /^Details\b/ }).click();
  await panel().getByLabel('Show waiting parts faded').check();
  await settle();
  const obsFaded = await page.evaluate(() => window.__assemblyRenderObserver.read());
  const sub1Faded = obsFaded.instances.find(i => i.id === 'sub1');
  assert.deepEqual(sub1Faded.surfaces.map(s => Number(s.opacity.toFixed(2))), [1, 0.15]);
  await shot('03-step1-faded-waiting-nested.png');
  await panel().getByLabel('Show waiting parts faded').uncheck();

  // 5. Part-to-step navigation (nested direct ref & nested child of whole-stepped sub2)
  await page.locator('[data-browser-instance-path="sub1/upper"]').click();
  assert.match(await btn('Go to its step').textContent(), /Carrier 1 Upper/);
  await btn('Go to its step').click();
  assert.equal((await panel().getByRole('status', { name: 'Step position', exact: true }).textContent()).trim(), 'Step 4 of 5');

  await page.getByRole('button', { name: 'Show the parts of Carrier 2', exact: true }).click();
  await page.locator('[data-browser-instance-path="sub2/lower"]').click();
  await btn('Go to its step').waitFor();
  assert.match(await btn('Go to its step').textContent(), /Carrier 2/);
  assert.equal(await panel().getByRole('button', { name: 'Move selected part to this step', exact: true }).count(), 0);
  await btn('Go to its step').click();
  assert.equal((await panel().getByRole('status', { name: 'Step position', exact: true }).textContent()).trim(), 'Step 5 of 5');

  // 6. Step-to-part navigation collapses Carrier 1 then re-expands and lights only sub1/upper
  await page.getByRole('button', { name: 'Hide the parts of Carrier 1', exact: true }).click();
  await btn('Previous step').click();
  assert.equal((await panel().getByRole('status', { name: 'Step position', exact: true }).textContent()).trim(), 'Step 4 of 5');
  await panel().getByRole('button', { name: 'Select step part Carrier 1 › Upper (sub1/upper)', exact: true }).click();
  await page.locator('[data-browser-instance-path="sub1/upper"].sel').waitFor();

  // 7. Deterministic Next / Prev / Direct Jump (with matching selection)
  await page.locator('[data-browser-instance-path="sub2"]').click();
  const obsStep5Direct = await (async () => {
    await btn('Go to step 1: Carrier 1 Lower').click();
    await btn('Go to step 5: Carrier 2').click();
    await settle();
    return page.evaluate(() => window.__assemblyRenderObserver.read());
  })();
  assert.deepEqual(obsStep5Direct.visibleIds, obsStep5Next.visibleIds);
  assert.deepEqual(obsStep5Direct.highlightedIds, obsStep5Next.highlightedIds);
  assert.deepEqual(await page.evaluate(() => window.__studioStepConnections()), connStep5);
  const obsStep5Back = await (async () => {
    await btn('Previous step').click();
    await btn('Next step').click();
    await settle();
    return page.evaluate(() => window.__assemblyRenderObserver.read());
  })();
  assert.deepEqual(obsStep5Back.visibleIds, obsStep5Next.visibleIds);
  assert.deepEqual(obsStep5Back.highlightedIds, obsStep5Next.highlightedIds);

  // 8. Host removal refusal when nested part is stepped (Close Steps -> Instance panel -> Remove -> reopen Steps)
  const docBeforeRemoval = await docNow();
  await btn('Close steps').click();
  await panel().waitFor({ state: 'hidden' });
  await page.locator('[data-browser-instance-path="sub1"]').click();
  await page.getByRole('complementary', { name: 'Instance', exact: true }).getByRole('button', { name: 'Remove', exact: true }).click();
  const toastEl = page.locator('.toast[role="alert"]').first();
  await toastEl.waitFor();
  const refusalText = await toastEl.textContent();
  assert.match(refusalText, /step/i);
  await page.locator('.toast[role="alert"] button', { hasText: 'Dismiss' }).first().click().catch(() => {});
  assert.deepEqual(await docNow(), docBeforeRemoval);
  await openPaletteCommand('Assembly steps');
  await panel().waitFor();

  // 9. Native Save + Fresh Open
  await page.evaluate(() => {
    const desc = Object.getOwnPropertyDescriptor(window, 'showSaveFilePicker');
    window.__prevSavePicker = desc ?? null;
    Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, writable: true, value: undefined });
  });
  const savedFile = join(outDir, 'nested-steps-saved.bcad');
  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Save', exact: true }).click(),
  ]);
  await dl.saveAs(savedFile);
  const savedDecoded = await model.readStudioFile(new Uint8Array(await readFile(savedFile)));
  assert.ok('doc' in savedDecoded);
  assert.deepEqual(savedDecoded.doc.assemblySteps, docBeforeRemoval.assemblySteps);
  assert.deepEqual(savedDecoded.doc.mates, docBeforeRemoval.mates);

  // Verify placement, mates, BOM & STEP export invariance with vs without steps
  const evalFn = async d => model.evaluateDoc(d, 1);
  assert.equal(
    model.exportStudioStep(savedDecoded.doc, { name: 'check', timestamp: '2026-10-31T00:00:00' }).text,
    model.exportStudioStep(plainBaselineDoc, { name: 'check', timestamp: '2026-10-31T00:00:00' }).text,
  );
  assert.deepEqual(
    model.deriveBom(await model.bomView(savedDecoded.doc, evalFn)),
    model.deriveBom(await model.bomView(plainBaselineDoc, evalFn)),
  );

  // Fresh Chrome context Open
  page = await newSession();
  await openFile(savedFile, savedDecoded.doc.nodes.length);
  assert.deepEqual(await docNow(), savedDecoded.doc);
  await openPaletteCommand('Assembly steps');
  await panel().waitFor();
  await panel().locator('[data-step-connection="m1"][data-partner-state="base"][data-mate-status="solved"]').waitFor();
  await btn('Go to step 5: Carrier 2').click();
  await panel().locator('[data-step-connection="m3"][data-partner-state="installed"][data-mate-status="solved"]').waitFor();

  // 10. Stale missing nested occurrence & #814 mate conflict status display (in fresh session starting on Step 1)
  const staleConflictDoc = {
    ...savedDecoded.doc,
    mates: [
      ...savedDecoded.doc.mates,
      { id: 'm_conflict', kind: 'distance', distance: 50, a: { part: 'base', face: 'n1.top' }, b: { part: 'sub1/lower', face: 'n1.bottom' } },
      { id: 'm_missing', kind: 'coincident', a: { part: 'sub1/lower', face: 'n1.top' }, b: { part: 'sub2/missing', face: 'n1.bottom' } },
    ],
    assemblySteps: savedDecoded.doc.assemblySteps.map((s, k) => k === 0 ? { ...s, add: [...s.add, 'sub1/ghost'] } : s),
  };
  const staleFile = join(outDir, 'nested-stale-conflict.bcad');
  await writeFile(staleFile, JSON.stringify(staleConflictDoc, null, 2));
  page = await newSession();
  await openFile(staleFile, staleConflictDoc.nodes.length);
  await openPaletteCommand('Assembly steps');
  await panel().waitFor();
  await panel().locator('[data-part="sub1/ghost"]').waitFor();
  assert.equal(await panel().getByRole('button', { name: 'Select step part sub1/ghost (sub1/ghost)', exact: true }).isDisabled(), true);
  await panel().locator('[data-step-connection="m_conflict"][data-mate-status="conflict"]').waitFor();
  await panel().locator('[data-step-connection="m_missing"][data-partner-state="missing"][data-mate-status="missing-part"]').waitFor();
  await panel().getByRole('button', { name: /^Details\b/ }).click();
  await shot('05-stale-and-conflict-status.png');

  // 11. Close steps clears overlays & restores full visibility
  page = await newSession();
  await openFile(savedFile, savedDecoded.doc.nodes.length);
  await openPaletteCommand('Assembly steps');
  await panel().waitFor();
  await btn('Go to step 5: Carrier 2').click();
  await settle();
  await btn('Close steps').click();
  await panel().waitFor({ state: 'hidden' });
  await settle();
  const afterClose = await page.evaluate(() => window.__studioStepConnections());
  assert.equal(afterClose.highlights, null);
  assert.equal(afterClose.overlay, null);
  const leftoverOverlayMeshes = await page.evaluate(() => window.__studioViewer.meshList.filter(m => m.name?.startsWith('overlay:steps:connections')).length);
  assert.equal(leftoverOverlayMeshes, 0, 'Close steps removes 3D step connection overlays');
  await shot('06-closed-steps-restored.png');

  assert.deepEqual(errors, [], `pageerrors: ${errors.join('; ')}`);
  assert.deepEqual(consoleErrors, [], `consoleErrors: ${consoleErrors.join('; ')}`);
  console.log(JSON.stringify({ status: 'PASS', port: PORT, renderer: 'webgpu', screenshots: [
    '01-opened-nested-scene.png',
    '02-step1-nested-base-connection.png',
    '03-step1-faded-waiting-nested.png',
    '04-step5-exploded-nested-connection.png',
    '05-stale-and-conflict-status.png',
    '06-closed-steps-restored.png',
  ], outDir }));
} finally {
  if (context) await context.close();
  await browser.close();
  await server.close();
}
