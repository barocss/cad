// Real Chrome Metal WebGPU qualification for #827 on dedicated Vite port 5311:
// Carries forward play, pause, seek, repeat, keyboard vs direct jump vs timed playback equivalence,
// saved camera transitions, manual camera reset / user orbit override (both paused and during playback),
// rapid input race safety, prefers-reduced-motion discrete handling, #826 nested+mated playback,
// and authored placement / file / BOM / STEP preservation.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { createServer } from 'vite';
import { installAssemblyRenderObserver } from './assembly-render-observer.mjs';

const APP_DIR = resolve(import.meta.dirname, '..');
const FIXTURE_PATH = join(APP_DIR, 'test', 'fixtures', 'assembly-steps.bcad');
const PORT = 5311;

const pwDir = process.env.PW_DIR || '/Users/user/.cache/barocss-playwright/node_modules/playwright';
const chromePath = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const outDir = resolve(process.argv[2] || '/tmp/issue-827-browser-artifacts');

// Fixture bounds [0,0,-4]..[100,60,33]; center [50,30,14.5]. Explode offsets in mm for scale k=1.
const EXPLODED_OFFSETS_K1 = {
  b1: [-30, -10, -9.5],
  b2: [30, -10, -9.5],
  post: [0, -10, 0.5],
  cap: [0, -10, 17],
};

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
      sourcefile: 'playback-827-helper.ts',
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

function closeVector(actual, expected, label, eps = 1e-5) {
  assert.equal(actual.length, expected.length, label);
  assert.ok(
    actual.every((v, i) => Math.abs(v - expected[i]) <= eps),
    `${label}: observed ${JSON.stringify(actual)}; expected ${JSON.stringify(expected)}`,
  );
}

function sameCamera(a, b, eps = 1e-5) {
  return a.ortho === b.ortho
    && Math.abs(a.distance - b.distance) <= eps
    && Math.abs(a.yaw - b.yaw) <= eps
    && Math.abs(a.pitch - b.pitch) <= eps
    && Math.abs(a.fovY - b.fovY) <= eps
    && a.target.every((v, i) => Math.abs(v - b.target[i]) <= eps);
}

function sceneKey(scene) {
  const mat = ({ meshId: _meshId, ...rest }) => rest;
  return {
    renderer: scene.renderer,
    visibleIds: scene.visibleIds,
    highlightedIds: scene.highlightedIds,
    selectedIds: scene.selectedIds,
    camera: scene.camera,
    instances: scene.instances
      .filter(i => scene.visibleIds.includes(i.id))
      .map(i => ({ id: i.id, surfaces: i.surfaces.map(mat), edges: i.edges.map(mat) })),
  };
}

function assertExplodeTransforms(scene, flatScene, scale, label) {
  for (const id of scene.visibleIds) {
    const inst = scene.instances.find(i => i.id === id);
    const flat = flatScene.instances.find(i => i.id === id);
    assert.ok(inst && flat, `${label}: missing instance ${id}`);
    const delta = EXPLODED_OFFSETS_K1[id].map(v => v * scale);
    for (const kind of ['surfaces', 'edges']) {
      assert.equal(inst[kind].length, flat[kind].length, `${label} ${id} ${kind} count`);
      inst[kind].forEach((mesh, idx) => {
        const expected = flat[kind][idx].transform.map((v, axis) => (axis >= 12 && axis <= 14 ? v + delta[axis - 12] : v));
        closeVector(mesh.transform, expected, `${label} ${id} ${kind}[${idx}]`);
      });
    }
  }
}

async function buildNestedMatedBaseline(model, raw) {
  const subLower = model.rectanglePart(18, 14, 10);
  const subUpper = model.rectanglePart(14, 10, 14);
  let subDoc = model.addPart(model.emptyDoc(), { name: 'Lower', doc: subLower, position: [0, 0, 0], grounded: true }).doc;
  subDoc = { ...subDoc, instances: [{ ...subDoc.instances[0], id: 'lower', part: { id: 'carrier-lower', rev: 'A' } }] };
  subDoc = model.addPart(subDoc, { name: 'Upper', doc: subUpper, position: [2, 2, 10] }).doc;
  subDoc = { ...subDoc, instances: [subDoc.instances[0], { ...subDoc.instances[1], id: 'upper', part: { id: 'carrier-upper', rev: 'A' } }] };

  let d = raw;
  d = model.addPart(d, { name: 'Carrier 1', doc: subDoc, position: [14, 38, 0] }).doc;
  const sub1Idx = d.instances.length - 1;
  d = { ...d, instances: d.instances.map((i, k) => (k === sub1Idx ? { ...i, id: 'sub1', part: { id: 'carrier', rev: 'A' } } : i)) };
  d = model.addPart(d, { name: 'Carrier 2', doc: subDoc, position: [64, 38, 0] }).doc;
  const sub2Idx = d.instances.length - 1;
  d = { ...d, instances: d.instances.map((i, k) => (k === sub2Idx ? { ...i, id: 'sub2', part: { id: 'carrier', rev: 'A' } } : i)) };

  d = model.addMate(d, { kind: 'coincident', a: { part: 'base', face: 'n1.top' }, b: { part: 'sub1/lower', face: 'n1.bottom' } }).doc;
  d = model.addMate(d, { kind: 'coincident', a: { part: 'post', face: 'n1.top' }, b: { part: 'cap', face: 'n1.bottom' } }).doc;
  d = model.addMate(d, { kind: 'coincident', a: { part: 'sub1/upper', face: 'n1.top' }, b: { part: 'sub2/lower', face: 'n1.bottom' } }).doc;
  d = {
    ...d,
    assemblySteps: [
      { id: 'step1', name: 'Lower 1', add: ['sub1/lower'] },
      { id: 'step2', name: 'Blocks', add: ['b1', 'b2'] },
      { id: 'step3', name: 'Post & Cap', add: ['post', 'cap'] },
      { id: 'step4', name: 'Upper 1', add: ['sub1/upper'] },
      { id: 'step5', name: 'Carrier 2', add: ['sub2'], explode: 1 },
    ],
  };
  return d;
}

const model = await loadCadModelHelper();
await mkdir(outDir, { recursive: true });
const rawOriginal = JSON.parse(await readFile(FIXTURE_PATH, 'utf8'));
const startPlainFile = join(outDir, 'assembly-steps-plain.bcad');
await writeFile(startPlainFile, JSON.stringify(rawOriginal, null, 2));

const nestedDoc = await buildNestedMatedBaseline(model, rawOriginal);
const nestedFile = join(outDir, 'nested-steps-playback.bcad');
await writeFile(nestedFile, JSON.stringify(nestedDoc, null, 2));

const server = process.env.STUDIO_URL
  ? null
  : await createServer({
      root: APP_DIR,
      configFile: join(APP_DIR, 'vite.config.ts'),
      cacheDir: join(outDir, 'vite-cache'),
      server: { host: '127.0.0.1', port: PORT, strictPort: true },
      logLevel: 'error',
    });
if (server) await server.listen();
const baseUrl = process.env.STUDIO_URL || `http://127.0.0.1:${PORT}`;
if (server) assert.equal(new URL(server.resolvedUrls.local[0]).port, String(PORT));

const { chromium } = createRequire(join(pwDir, 'package.json'))('playwright');
const browser = await chromium.launch({ executablePath: chromePath, headless: true, args: ['--enable-unsafe-webgpu'] });
const errors = [];
const consoleErrors = [];
let context = null;

try {
  const newSession = async ({ reducedMotion } = {}) => {
    if (context) await context.close();
    context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 1,
      ...(reducedMotion ? { reducedMotion } : {}),
    });
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(e.stack ?? String(e)));
    page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
    page.on('dialog', d => d.accept());
    await page.goto(baseUrl, { timeout: 30000 });
    await page.waitForSelector('.viewport[data-renderer="webgpu"]', { timeout: 30000 });
    await page.waitForFunction(() => {
      const s = window.__studioBodies?.();
      return window.__studioFresh === true && s?.fresh && s.massReady;
    }, null, { timeout: 60000 });
    return page;
  };

  let page = await newSession();
  const ready = () => page.waitForFunction(() => {
    const s = window.__studioBodies?.();
    return window.__studioFresh === true && s?.fresh && s.massReady;
  }, null, { timeout: 60000 });
  const settle = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  const docNow = () => page.evaluate(() => JSON.parse(JSON.stringify(window.__studioDoc)));
  const cameraNow = () => page.evaluate(() => window.__studioCamera());
  const panel = () => page.getByRole('complementary', { name: 'Assembly steps panel', exact: true });
  const btn = name => panel().getByRole('button', { name, exact: true });
  const statusPos = async () => (await panel().getByRole('status', { name: 'Step position', exact: true }).textContent()).trim();
  const playbackGroup = () => panel().getByRole('group', { name: 'Step playback', exact: true });
  const shot = async name => { await ready(); await settle(); await page.screenshot({ path: join(outDir, name), fullPage: true }); };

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
  const pickOutliner = async id => {
    const row = page.locator(`[data-browser-instance-path="${id}"]`);
    await row.click();
    await page.locator(`[data-browser-instance-path="${id}"].sel`).waitFor();
  };
  const renderedAction = async action => {
    const prevFrame = (await page.evaluate(() => window.__assemblyRenderObserver.read()?.frame)) ?? 0;
    await action();
    await ready();
    await page.waitForFunction(f => window.__assemblyRenderObserver.read()?.frame > f, prevFrame, { timeout: 10000 });
    await settle();
    return page.evaluate(() => window.__assemblyRenderObserver.read());
  };
  const waitForStepRendered = async (stepIndex1Based, timeout = 10000) => {
    await page.waitForFunction(
      expected => document.querySelector('[aria-label="Assembly steps panel"] [aria-label="Step position"]')?.textContent?.trim().startsWith(`Step ${expected} of `),
      stepIndex1Based,
      { timeout },
    );
    await ready();
    await settle();
    return page.evaluate(() => window.__assemblyRenderObserver.read());
  };

  // Phase 1: Open baseline 4-occurrence fixture, capture flatScene, author saved steps + distinct cameras + explode, native Save & fresh Open
  await installAssemblyRenderObserver(page);
  await openFile(startPlainFile, rawOriginal.nodes.length);
  await page.waitForFunction(
    () => window.__assemblyRenderObserver.read()?.visibleIds?.length === 4,
    null,
    { timeout: 15000 },
  );
  await settle();
  const flatScene = await page.evaluate(() => window.__assemblyRenderObserver.read());
  assert.deepEqual(flatScene.visibleIds, ['b1', 'b2', 'cap', 'post']);

  await openPaletteCommand('Assembly steps');
  await panel().waitFor();

  await pickOutliner('b1');
  await edit(() => btn('New step from selection').click());
  const nameInput = panel().getByLabel('Step name', { exact: true });
  await nameInput.fill('Blocks');
  await edit(() => nameInput.press('Enter'));
  await pickOutliner('b2');
  await edit(() => btn('Add selected parts to this step').click());
  const views = page.getByRole('group', { name: 'Views', exact: true });
  await views.getByRole('button', { name: 'Front', exact: true }).click();
  await edit(() => btn('Capture view').click());

  await pickOutliner('post');
  await edit(() => btn('New step from selection').click());
  await nameInput.fill('Post');
  await edit(() => nameInput.press('Enter'));
  await views.getByRole('button', { name: 'Iso', exact: true }).click();
  await edit(() => btn('Capture view').click());
  await edit(() => panel().getByLabel('Step explode', { exact: true }).selectOption('1'));

  await pickOutliner('cap');
  await edit(() => btn('New step from selection').click());
  await nameInput.fill('Cap');
  await edit(() => nameInput.press('Enter'));
  await views.getByRole('button', { name: 'Right', exact: true }).click();
  await edit(() => btn('Capture view').click());
  const authoredDoc = await edit(() => panel().getByLabel('Step explode', { exact: true }).selectOption('0.5'));

  // Native Save + fresh Open in new Chrome session
  await page.evaluate(() => {
    const desc = Object.getOwnPropertyDescriptor(window, 'showSaveFilePicker');
    window.__prevSavePicker = desc ?? null;
    Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, writable: true, value: undefined });
  });
  const savedStepsFile = join(outDir, 'assembly-steps-saved-827.bcad');
  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Save', exact: true }).click(),
  ]);
  await dl.saveAs(savedStepsFile);
  const decodedSaved = await model.readStudioFile(new Uint8Array(await readFile(savedStepsFile)));
  assert.ok('doc' in decodedSaved);
  assert.deepEqual(decodedSaved.doc.assemblySteps, authoredDoc.assemblySteps);

  page = await newSession();
  await installAssemblyRenderObserver(page);
  await openFile(savedStepsFile, authoredDoc.nodes.length);
  await openPaletteCommand('Assembly steps');
  await panel().waitFor();
  await page.waitForFunction(
    () => {
      const s = window.__assemblyRenderObserver.read();
      return s?.visibleIds?.length === 2 && s.highlightedIds?.length === 2;
    },
    null,
    { timeout: 15000 },
  );
  await settle();
  const [step1Meta, step2Meta, step3Meta] = authoredDoc.assemblySteps;

  // Phase 2: Direct Jump vs Keyboard Navigation vs Seek Scrubber equivalence
  const direct1 = await page.evaluate(() => window.__assemblyRenderObserver.read());
  assert.equal(await statusPos(), 'Step 1 of 3');
  assert.deepEqual(direct1.visibleIds, ['b1', 'b2']);
  assert.deepEqual(direct1.highlightedIds, ['b1', 'b2']);
  closeVector(direct1.camera.position, step1Meta.view.eye, 'Step 1 saved eye');
  assertExplodeTransforms(direct1, flatScene, 0, 'Direct Step 1');
  await shot('01-step1-blocks-saved-view.png');

  const direct3 = await renderedAction(() => btn('Go to step 3: Cap').click());
  assert.equal(await statusPos(), 'Step 3 of 3');
  assert.deepEqual(direct3.visibleIds, ['b1', 'b2', 'cap', 'post']);
  assert.deepEqual(direct3.highlightedIds, ['cap']);
  closeVector(direct3.camera.position, step3Meta.view.eye, 'Step 3 saved eye');
  assertExplodeTransforms(direct3, flatScene, 0.5, 'Direct Step 3');

  const direct2 = await renderedAction(() => btn('Go to step 2: Post').click());
  assert.equal(await statusPos(), 'Step 2 of 3');
  assert.deepEqual(direct2.visibleIds, ['b1', 'b2', 'post']);
  assert.deepEqual(direct2.highlightedIds, ['post']);
  closeVector(direct2.camera.position, step2Meta.view.eye, 'Step 2 saved eye');
  assertExplodeTransforms(direct2, flatScene, 1, 'Direct Step 2');

  const direct1Returned = await renderedAction(() => btn('Go to step 1: Blocks').click());
  assert.deepEqual(sceneKey(direct1Returned), sceneKey(direct1), 'Direct jump return to Step 1 matches initial Step 1');

  // Keyboard navigation while panel button focused
  await btn('Go to step 1: Blocks').focus();
  const kbd2 = await renderedAction(() => page.keyboard.press('ArrowRight'));
  assert.equal(await statusPos(), 'Step 2 of 3');
  assert.deepEqual(sceneKey(kbd2), sceneKey(direct2), 'Keyboard ArrowRight -> Step 2 matches direct jump');

  const kbd3 = await renderedAction(() => page.keyboard.press('ArrowRight'));
  assert.equal(await statusPos(), 'Step 3 of 3');
  assert.deepEqual(sceneKey(kbd3), sceneKey(direct3), 'Keyboard ArrowRight -> Step 3 matches direct jump');

  const kbdBack2 = await renderedAction(() => page.keyboard.press('ArrowLeft'));
  assert.equal(await statusPos(), 'Step 2 of 3');
  assert.deepEqual(sceneKey(kbdBack2), sceneKey(direct2), 'Keyboard ArrowLeft -> Step 2 matches direct jump');

  const kbdHome = await renderedAction(() => page.keyboard.press('Home'));
  assert.equal(await statusPos(), 'Step 1 of 3');
  assert.deepEqual(sceneKey(kbdHome), sceneKey(direct1), 'Keyboard Home -> Step 1 matches direct jump');

  const kbdEnd = await renderedAction(() => page.keyboard.press('End'));
  assert.equal(await statusPos(), 'Step 3 of 3');
  assert.deepEqual(sceneKey(kbdEnd), sceneKey(direct3), 'Keyboard End -> Step 3 matches direct jump');

  // Global viewport keyboard navigation (panel blurred) + typing guard inside Step name
  await page.evaluate(() => document.activeElement?.blur());
  const globalBack2 = await renderedAction(() => page.keyboard.press('ArrowLeft'));
  assert.equal(await statusPos(), 'Step 2 of 3');
  assert.deepEqual(sceneKey(globalBack2), sceneKey(direct2));
  await renderedAction(() => page.keyboard.press('Home'));
  assert.equal(await statusPos(), 'Step 1 of 3');

  const nameBox = panel().getByLabel('Step name', { exact: true });
  await nameBox.focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('End');
  await settle();
  assert.equal(await statusPos(), 'Step 1 of 3', 'Typing in Step name ignores step keyboard navigation');
  await page.evaluate(() => document.activeElement?.blur());

  // Seek scrubber path
  const seekSlider = panel().getByLabel('Seek assembly step', { exact: true });
  const seekTo = async value => renderedAction(() => seekSlider.fill(String(value)));
  assert.deepEqual(sceneKey(await seekTo(2)), sceneKey(direct3), 'Seek -> Step 3 matches direct jump');
  assert.deepEqual(sceneKey(await seekTo(1)), sceneKey(direct2), 'Seek -> Step 2 matches direct jump');
  assert.deepEqual(sceneKey(await seekTo(0)), sceneKey(direct1), 'Seek -> Step 1 matches direct jump');

  // Phase 3: Timed playback (Play, Pause, Resume, Stop at End, Repeat Loop)
  await panel().getByLabel('Playback speed', { exact: true }).selectOption('2');
  assert.equal(await btn('Repeat steps').getAttribute('aria-pressed'), 'false');
  await btn('Play steps').click();
  assert.equal(await playbackGroup().getAttribute('data-playback-state'), 'playing');

  const play2 = await waitForStepRendered(2);
  assert.deepEqual(sceneKey(play2), sceneKey(direct2), 'Timed playback Step 2 matches direct jump');
  await btn('Pause steps').click();
  assert.equal(await playbackGroup().getAttribute('data-playback-state'), 'paused');
  await shot('02-paused-step2-post-exploded.png');

  // Verify Pause holds position and does not advance
  await page.waitForTimeout(900);
  assert.equal(await statusPos(), 'Step 2 of 3');
  assert.equal(await playbackGroup().getAttribute('data-playback-state'), 'paused');

  // Resume Play -> advances to Step 3 and stops cleanly at end when Repeat is off
  await btn('Play steps').click();
  const play3 = await waitForStepRendered(3);
  assert.deepEqual(sceneKey(play3), sceneKey(direct3), 'Timed playback Step 3 matches direct jump');
  await page.waitForFunction(
    () => document.querySelector('[aria-label="Step playback"]')?.getAttribute('data-playback-state') === 'paused',
    null,
    { timeout: 5000 },
  );
  assert.equal(await statusPos(), 'Step 3 of 3');

  // Enable Repeat -> pressing Play from last step restarts at Step 1 and wraps 1 -> 2 -> 3 -> 1
  await btn('Repeat steps').click();
  assert.equal(await btn('Repeat steps').getAttribute('aria-pressed'), 'true');
  await btn('Play steps').click();
  assert.equal(await statusPos(), 'Step 1 of 3', 'Play from last step restarts from Step 1');
  await waitForStepRendered(2);
  await waitForStepRendered(3);
  const looped1 = await waitForStepRendered(1);
  assert.deepEqual(sceneKey(looped1), sceneKey(direct1), 'Repeat wrap back to Step 1 matches direct jump');
  await btn('Pause steps').click();
  await shot('03-repeat-loop-step1.png');

  // Phase 4: Saved camera, manual user orbit override (paused + active playback), and Reset view
  await renderedAction(() => btn('Go to step 2: Post').click());
  const savedStep2Cam = await cameraNow();
  const canvasBox = await page.locator('.vp-canvas').boundingBox();
  assert.ok(canvasBox);
  const cx = canvasBox.x + canvasBox.width * 0.5;
  const cy = canvasBox.y + canvasBox.height * 0.5;
  await page.mouse.move(cx, cy);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(cx + 95, cy - 45, { steps: 6 });
  await page.mouse.up({ button: 'right' });
  await settle();
  const orbitedPausedCam = await cameraNow();
  assert.equal(sameCamera(orbitedPausedCam, savedStep2Cam), false, 'Right-drag orbit changed camera');
  assert.equal(await playbackGroup().getAttribute('data-camera-overridden'), 'true');

  // Faded waiting parts preserves manual orbit override
  await panel().getByRole('button', { name: /^Details\b/ }).click();
  const fadedCheck = panel().getByLabel('Show waiting parts faded');
  await fadedCheck.check();
  await settle();
  assert.equal(sameCamera(await cameraNow(), orbitedPausedCam), true, 'Faded toggle preserves user manual orbit');
  const fadedScene = await page.evaluate(() => window.__assemblyRenderObserver.read());
  assert.equal(fadedScene.instances.find(i => i.id === 'cap').surfaces[0].opacity.toFixed(2), '0.15');
  await shot('04-user-orbit-override-faded.png');
  await fadedCheck.uncheck();
  await settle();

  // Manual Reset view restores exact saved camera
  await renderedAction(() => btn('Reset view').click());
  assert.equal(sameCamera(await cameraNow(), savedStep2Cam), true, 'Reset view restores exact saved step camera');
  assert.equal(await playbackGroup().getAttribute('data-camera-overridden'), 'false');

  // User orbit override DURING active playback: playback updates parts & explode without overriding user orbit
  await renderedAction(() => btn('Go to step 1: Blocks').click());
  await panel().getByLabel('Playback speed', { exact: true }).selectOption('1');
  await btn('Play steps').click();
  await page.mouse.move(cx, cy);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(cx - 85, cy + 35, { steps: 6 });
  await page.mouse.up({ button: 'right' });
  await settle();
  const playbackOrbitCam = await cameraNow();
  assert.equal(await playbackGroup().getAttribute('data-camera-overridden'), 'true');

  const playOrbit2 = await waitForStepRendered(2, 6000);
  assert.deepEqual(playOrbit2.visibleIds, ['b1', 'b2', 'post']);
  assert.deepEqual(playOrbit2.highlightedIds, ['post']);
  assertExplodeTransforms(playOrbit2, flatScene, 1, 'Playback with user orbit Step 2');
  assert.equal(sameCamera(await cameraNow(), playbackOrbitCam), true, 'Step 2 playback keeps user manual orbit');

  const playOrbit3 = await waitForStepRendered(3, 6000);
  assert.deepEqual(playOrbit3.visibleIds, ['b1', 'b2', 'cap', 'post']);
  assert.deepEqual(playOrbit3.highlightedIds, ['cap']);
  assertExplodeTransforms(playOrbit3, flatScene, 0.5, 'Playback with user orbit Step 3');
  assert.equal(sameCamera(await cameraNow(), playbackOrbitCam), true, 'Step 3 playback keeps user manual orbit');
  await shot('05-playback-preserves-user-orbit.png');

  await renderedAction(() => btn('Reset view').click());
  const resetStep3Scene = await page.evaluate(() => window.__assemblyRenderObserver.read());
  closeVector(resetStep3Scene.camera.position, step3Meta.view.eye, 'Reset view during playback restores Step 3 saved eye');
  closeVector(resetStep3Scene.camera.target, step3Meta.view.target, 'Reset view during playback restores Step 3 saved target');
  await btn('Pause steps').click();

  // Phase 5: Rapid input / debouncing / race safety
  await renderedAction(() => btn('Go to step 1: Blocks').click());
  // Fire 5 synchronous DOM Next clicks within one batch (must clamp cleanly at Step 3 without dropping/corrupting state)
  await page.evaluate(() => {
    const nextBtn = document.querySelector('[aria-label="Assembly steps panel"] button[aria-label="Next step"]');
    for (let i = 0; i < 5; i++) nextBtn.click();
  });
  await ready();
  await settle();
  assert.equal(await statusPos(), 'Step 3 of 3', 'Rapid Next clicks clamp cleanly at Step 3');
  assert.deepEqual(sceneKey(await page.evaluate(() => window.__assemblyRenderObserver.read())), sceneKey(direct3), 'Rapid Next clicks match Step 3 scene');

  // Rapid Play -> Prev -> Play -> Seek(0) -> Pause -> wait for stale timer window
  await panel().getByLabel('Playback speed', { exact: true }).selectOption('2');
  await btn('Play steps').click();
  await btn('Previous step').click();
  await btn('Play steps').click();
  await seekSlider.fill('0');
  await btn('Pause steps').click();
  await page.waitForTimeout(1000);
  assert.equal(await statusPos(), 'Step 1 of 3', 'No stale timer fires after rapid Play/Seek/Pause');
  assert.equal(await playbackGroup().getAttribute('data-playback-state'), 'paused');

  // Race ViewCube lookFrom animation against immediate Reset view
  await page.getByRole('button', { name: 'View cube directions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Top', exact: true }).click();
  await btn('Reset view').click();
  await page.waitForTimeout(350);
  await settle();
  closeVector((await page.evaluate(() => window.__assemblyRenderObserver.read())).camera.position, step1Meta.view.eye, 'Reset view cancels in-flight ViewCube turn');

  // Phase 6: prefers-reduced-motion: reduce
  page = await newSession({ reducedMotion: 'reduce' });
  await installAssemblyRenderObserver(page);
  await openFile(savedStepsFile, authoredDoc.nodes.length);
  await openPaletteCommand('Assembly steps');
  await panel().waitFor();
  await page.waitForFunction(
    () => window.__assemblyRenderObserver.read()?.visibleIds?.length === 2,
    null,
    { timeout: 15000 },
  );
  await settle();
  assert.equal(await playbackGroup().getAttribute('data-reduced-motion'), 'true');
  assert.equal(await playbackGroup().getAttribute('data-playback-state'), 'paused', 'Reduced motion never auto-plays on open');
  await panel().getByText(/Reduced motion: discrete step transitions\./).waitFor();

  // Under reduced motion, ViewCube turn snaps immediately without a 260ms ramp
  const beforeCubeCam = await cameraNow();
  await page.getByRole('button', { name: 'View cube directions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Top', exact: true }).click();
  await page.evaluate(() => new Promise(done => requestAnimationFrame(done)));
  const immediateCubeCam = await cameraNow();
  await page.waitForTimeout(320);
  const settledCubeCam = await cameraNow();
  assert.equal(sameCamera(immediateCubeCam, beforeCubeCam), false);
  assert.equal(sameCamera(immediateCubeCam, settledCubeCam, 1e-6), true, 'ViewCube snaps instantaneously under prefers-reduced-motion: reduce');

  await renderedAction(() => btn('Reset view').click());
  await panel().getByLabel('Playback speed', { exact: true }).selectOption('2');
  await btn('Play steps').click();
  await waitForStepRendered(2);
  await waitForStepRendered(3);
  await btn('Pause steps').click();
  await shot('06-reduced-motion-discrete.png');

  // Phase 7: #826 nested+mated playback & authored placement / file / BOM / STEP preservation
  page = await newSession();
  await installAssemblyRenderObserver(page);
  await openFile(nestedFile, nestedDoc.nodes.length);
  await openPaletteCommand('Assembly steps');
  await panel().waitFor();
  await panel().getByLabel('Playback speed', { exact: true }).selectOption('2');
  await btn('Repeat steps').click();
  await btn('Play steps').click();
  const nestedStep3 = await waitForStepRendered(3, 8000);
  assert.equal(nestedStep3.visibleIds.includes('post'), true);
  assert.equal(nestedStep3.visibleIds.includes('cap'), true);
  const nestedStep5 = await waitForStepRendered(5, 8000);
  assert.equal(nestedStep5.visibleIds.includes('sub2'), true);
  assert.deepEqual(nestedStep5.highlightedIds, ['sub2']);
  const connStep5 = await page.evaluate(() => window.__studioStepConnections());
  assert.deepEqual(connStep5.highlights?.instances, ['sub1#1']);
  await shot('07-nested-mated-playback.png');
  await btn('Pause steps').click();

  // Verify authored placement, mates, nodes, BOM, and STEP output invariance on the saved file
  const savedFinalDoc = decodedSaved.doc;
  assert.deepEqual(savedFinalDoc.instances, rawOriginal.instances);
  assert.deepEqual(savedFinalDoc.nodes, rawOriginal.nodes);
  assert.deepEqual(savedFinalDoc.mates, rawOriginal.mates);
  const evalFn = async d => model.evaluateDoc(d, 1);
  assert.equal(
    model.exportStudioStep(savedFinalDoc, { name: 'check', timestamp: '2026-10-31T00:00:00' }).text,
    model.exportStudioStep(rawOriginal, { name: 'check', timestamp: '2026-10-31T00:00:00' }).text,
  );
  assert.deepEqual(
    model.deriveBom(await model.bomView(savedFinalDoc, evalFn)),
    model.deriveBom(await model.bomView(rawOriginal, evalFn)),
  );

  assert.deepEqual(errors, [], `pageerrors: ${errors.join('; ')}`);
  assert.deepEqual(consoleErrors, [], `consoleErrors: ${consoleErrors.join('; ')}`);
  console.log(JSON.stringify({
    status: 'PASS',
    port: PORT,
    renderer: 'webgpu',
    outDir,
    screenshots: [
      '01-step1-blocks-saved-view.png',
      '02-paused-step2-post-exploded.png',
      '03-repeat-loop-step1.png',
      '04-user-orbit-override-faded.png',
      '05-playback-preserves-user-orbit.png',
      '06-reduced-motion-discrete.png',
      '07-nested-mated-playback.png',
    ],
  }));
} finally {
  if (context) await context.close();
  await browser.close();
  if (server) await server.close();
}
