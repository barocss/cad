import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { createServer } from 'vite';
import { readSavedStudioFile } from './flow-helper.mjs';
import { installStudioOriginRoutes } from './flow-network.mjs';

const appDir = resolve(import.meta.dirname, '..');
const outputDir = resolve(process.argv[2] ?? '/tmp/cad-795-verify');
const port = Number(process.env.CAD_STUDIO_PORT ?? 5300);
const chromePath = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const pwDir = process.env.PW_DIR ?? join(process.env.HOME ?? '', '.cache/barocss-playwright');
const headless = process.env.CAD_HEADLESS === '1';

const line = [[19, 1, -18], [25, 10, 0]];
const cubicPoles = [[25, 10, 0], [43, -2, 6], [47, 7, 5], [55, 21, 0]];
const standalonePoles = [[0, 0, 0], [8, 12, 4], [18, 14, -2], [24, 4, 0]];

function curveSource(id, points, [from, to]) {
  const count = points.length;
  return `@model curve_input { version: 0; length-unit: mm; @curve #${id} { type: nurbs; degree: ${count - 1}; knots: [${Array(count).fill(from)},${Array(count).fill(to)}]; control-points: ${JSON.stringify(points)}; weights: [${Array(count).fill(1)}]; } }`;
}

function deCasteljau(points, u) {
  let work = points.map(point => [...point]);
  while (work.length > 1) {
    work = work.slice(1).map((right, index) => right.map((value, axis) => (1 - u) * work[index][axis] + u * value));
  }
  return work[0];
}

function formatRounded(values, digits = 3) {
  const scale = 10 ** digits;
  return values.map(value => String(Math.round(value * scale) / scale)).join(', ');
}

const seed = {
  format: 'barocss-cad-model',
  schema: 3,
  units: 'mm',
  parameters: {},
  nodes: [],
  outputs: {},
  nextId: 0,
  direct: {
    sources: {
      cubic: curveSource('rail', standalonePoles, [2, 4]),
      line: curveSource('path', line, [2, 4]),
      joinCubic: curveSource('path', cubicPoles, [10, 14]),
    },
    objects: [
      { id: 'cubic1', name: 'Cubic rail', source: 'cubic', geometry: 'rail' },
      { id: 'a', name: 'Straight reference', source: 'line', geometry: 'path' },
      { id: 'b', name: 'Cubic reference', source: 'joinCubic', geometry: 'path' },
    ],
  },
};

async function buildInspector() {
  const inspectorTs = `
import { readFileSync } from 'node:fs';
import { curveDomain, evaluateCurve } from '@barocss/cad';
import { domainsOf, geometryOf } from '@barocss/cad-model/engine';
const direct = JSON.parse(readFileSync(process.argv[2], 'utf8')).direct;
const objects = direct.objects.map(item => {
  const curve = geometryOf(direct, item);
  if (curve.kind !== 'curve') throw new Error('Expected curve ' + item.id);
  const dom = domainsOf(direct, item.id);
  const [lo, hi] = curveDomain(curve);
  return {
    id: item.id,
    name: item.name,
    hidden: !!item.hidden,
    source: item.source,
    degree: curve.degree,
    knots: curve.knots,
    weights: curve.weights,
    domain: dom.t,
    samples: Array.from({ length: 33 }, (_, i) => ({
      t: lo + (hi - lo) * i / 32,
      point: evaluateCurve(curve, lo + (hi - lo) * i / 32),
    })),
  };
});
console.log(JSON.stringify({ sources: direct.sources, objects }));
`;
  const built = await build({
    stdin: { contents: inspectorTs, resolveDir: appDir, sourcefile: 'curve-param-inspector.ts', loader: 'ts' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    write: false,
  });
  const path = join(outputDir, 'inspector.mjs');
  await writeFile(path, built.outputFiles[0].contents);
  return async (label, doc) => {
    const file = join(outputDir, `${label}-doc.bcad`);
    await writeFile(file, JSON.stringify(doc));
    const { spawnSync } = await import('node:child_process');
    const run = spawnSync(process.execPath, [path, file], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    return JSON.parse(run.stdout);
  };
}

await mkdir(outputDir, { recursive: true });
const inspectDoc = await buildInspector();
const vite = await createServer({
  root: appDir,
  configFile: join(appDir, 'vite.config.ts'),
  cacheDir: join(outputDir, 'vite-cache'),
  server: { host: '127.0.0.1', port, strictPort: true },
  logLevel: 'error',
});

const { chromium } = createRequire(join(pwDir, 'package.json'))('playwright');
let browser = null;
let context = null;

try {
  await vite.listen();
  const studioUrl = `http://127.0.0.1:${port}/`;
  browser = await chromium.launch({
    executablePath: chromePath,
    headless,
    args: ['--enable-unsafe-webgpu'],
  });

  const errors = [];
  const consoleErrors = [];
  const observations = {};

  async function openFreshPage() {
    if (context) await context.close();
    context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    await installStudioOriginRoutes(context, studioUrl);
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.stack ?? String(error)));
    page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
    page.on('dialog', dialog => dialog.accept());
    await page.goto(studioUrl, { timeout: 30000 });
    await page.waitForSelector('.viewport[data-renderer="webgpu"]', { timeout: 30000 });
    await page.waitForFunction(() => {
      const s = window.__studioBodies?.();
      return window.__studioFresh === true && s?.fresh && s.massReady;
    }, null, { timeout: 60000 });
    const gpuInfo = await page.evaluate(async () => {
      const adapter = await navigator.gpu?.requestAdapter();
      const info = adapter?.info ? {
        vendor: adapter.info.vendor ?? '',
        architecture: adapter.info.architecture ?? '',
        device: adapter.info.device ?? '',
        description: adapter.info.description ?? '',
        isFallbackAdapter: Boolean(adapter.isFallbackAdapter ?? adapter.info.isFallbackAdapter),
      } : null;
      return {
        renderer: document.querySelector('.viewport')?.getAttribute('data-renderer'),
        hasAdapter: !!adapter,
        info,
      };
    });
    assert.equal(gpuInfo.renderer, 'webgpu');
    assert.equal(gpuInfo.hasAdapter, true, 'WebGPU adapter required');
    assert.ok(gpuInfo.info && !gpuInfo.info.isFallbackAdapter, `Real Metal GPU WebGPU adapter required, got ${JSON.stringify(gpuInfo)}`);
    assert.equal(gpuInfo.info.vendor, 'apple', `Expected Apple Metal WebGPU vendor, got ${JSON.stringify(gpuInfo)}`);
    observations.gpuInfo = gpuInfo;
    return page;
  }

  async function waitDoc(page, expected) {
    await page.waitForFunction(json => JSON.stringify(window.__studioDoc) === json, JSON.stringify(expected), { timeout: 60000 });
    await page.waitForFunction(() => {
      const s = window.__studioBodies?.();
      return window.__studioFresh === true && s?.fresh && s.massReady;
    }, null, { timeout: 60000 });
  }

  async function currentDoc(page) {
    return page.evaluate(() => JSON.parse(JSON.stringify(window.__studioDoc)));
  }

  async function openSeed(page, fileOrPayload) {
    await page.setInputFiles('input[aria-label="Model file"]', fileOrPayload);
    await page.waitForFunction(() => window.__studioDoc?.direct?.objects?.length >= 3, null, { timeout: 60000 });
    await page.waitForFunction(() => {
      const s = window.__studioBodies?.();
      return window.__studioFresh === true && s?.fresh && s.massReady;
    }, null, { timeout: 60000 });
  }

  const page = await openFreshPage();
  await openSeed(page, { name: 'curve-params.bcad', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(seed)) });
  await waitDoc(page, seed);
  await page.getByRole('button', { name: 'Top', exact: true }).click();
  await page.getByTitle('Frame all (F)', { exact: true }).click();

  const panel = () => page.getByRole('complementary', { name: 'Direct geometry' });
  const row = name => page.locator('.ol.direct').and(page.getByTitle(name, { exact: true }));
  const atInput = () => panel().getByLabel('At t', { exact: true });
  const splitButton = () => panel().getByRole('button', { name: 'Split', exact: true });
  const insertKnotButton = () => panel().getByRole('button', { name: 'Insert knot', exact: true });
  const removeKnotButton = () => panel().getByRole('button', { name: 'Remove the knot', exact: true });
  const pointKv = () => panel().locator('.kv').filter({ hasText: /^Point/ }).locator('b');
  const radiusKv = () => panel().locator('.kv').filter({ hasText: /^Radius/ }).locator('b');
  const angleKv = () => panel().locator('.kv').filter({ hasText: /^Tangent angle/ }).locator('b');

  // 1. Select authored cubic curve on [2, 4] and verify default midpoint readout.
  await row('Cubic rail').click();
  const initialSelection = await page.evaluate(() => window.__studioSelection);
  const initialDirectSel = await page.locator('.ol.direct.sel').evaluateAll(els => els.map(el => el.getAttribute('title')));
  assert.deepEqual(initialDirectSel, ['Cubic rail']);
  assert.equal(await atInput().inputValue(), '3');
  await pointKv().waitFor();
  assert.equal(await pointKv().innerText(), formatRounded(deCasteljau(standalonePoles, 0.5)));
  assert.equal(await splitButton().isEnabled(), true);

  // Move away from default midpoint before clearing so we prove neither old value nor default runs.
  await atInput().fill('2.5');
  await atInput().press('Tab');
  assert.equal(await pointKv().innerText(), formatRounded(deCasteljau(standalonePoles, 0.25)));

  // 2. Clear At t: readout disappears, Split/Insert knot/Remove knot stay disabled, document & selection stay exact.
  await atInput().fill('');
  await atInput().press('Tab');
  assert.equal(await atInput().inputValue(), '');
  assert.equal(await atInput().getAttribute('aria-invalid'), 'true');
  assert.equal(await pointKv().count(), 0);
  assert.equal(await radiusKv().count(), 0);
  assert.equal(await splitButton().isDisabled(), true);
  assert.equal(await insertKnotButton().isDisabled(), true);
  assert.equal(await removeKnotButton().isDisabled(), true);
  assert.equal(await panel().getByRole('button', { name: 'Reverse', exact: true }).isEnabled(), true);
  await waitDoc(page, seed);
  assert.deepEqual(await page.evaluate(() => window.__studioSelection), initialSelection);
  assert.deepEqual(await page.locator('.ol.direct.sel').evaluateAll(els => els.map(el => el.getAttribute('title'))), initialDirectSel);
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  await page.screenshot({ path: join(outputDir, '01-blank-at-t-blocked.png'), fullPage: true });
  observations.blankAtTBlocked = {
    inputValue: await atInput().inputValue(),
    ariaInvalid: await atInput().getAttribute('aria-invalid'),
    pointCount: await pointKv().count(),
    splitDisabled: await splitButton().isDisabled(),
    insertKnotDisabled: await insertKnotButton().isDisabled(),
    removeKnotDisabled: await removeKnotButton().isDisabled(),
  };

  // 3. Also confirm endpoint inspection keeps Point/Radius while keeping Split disabled, and blank interval/simplify inputs disable their buttons.
  await atInput().fill('2');
  await atInput().press('Tab');
  assert.equal(await atInput().getAttribute('aria-invalid'), null);
  assert.equal(await pointKv().innerText(), formatRounded(standalonePoles[0]));
  assert.equal(await splitButton().isDisabled(), true);
  await panel().getByText(/Split requires 2 < t < 4/).waitFor();

  for (const [label, btnName, restore] of [
    ['From t', 'Trim to interval', '2'],
    ['Within mm', 'Remove the knot', '0.01'],
    ['Poles', 'Refit the curve', '6'],
  ]) {
    const field = panel().getByLabel(label, { exact: true });
    await field.fill('');
    await field.press('Tab');
    assert.equal(await panel().getByRole('button', { name: btnName, exact: true }).isDisabled(), true);
    await field.fill(restore);
    await field.press('Tab');
  }

  // 4. Enter corrected exact authored parameter 2.75 (u = 0.375) and Split.
  await atInput().fill('2.75');
  await atInput().press('Tab');
  const expectedSplitPoint = deCasteljau(standalonePoles, 0.375);
  assert.equal(await pointKv().innerText(), formatRounded(expectedSplitPoint));
  assert.equal(await splitButton().isEnabled(), true);
  await splitButton().click();
  await page.waitForFunction(json => JSON.stringify(window.__studioDoc) !== json, JSON.stringify(seed), { timeout: 60000 });
  const splitDoc = await currentDoc(page);

  assert.equal(splitDoc.direct.sources.cubic, seed.direct.sources.cubic, 'original authored source preserved');
  assert.equal(splitDoc.direct.objects.find(o => o.id === 'cubic1').hidden, true);
  const splitChildren = splitDoc.direct.objects.slice(seed.direct.objects.length);
  assert.equal(splitChildren.length, 2);
  const selectedAfterSplit = await page.locator('.ol.direct.sel').evaluateAll(els => els.map(el => el.getAttribute('title')));
  assert.deepEqual(selectedAfterSplit, ['Cubic rail · lower', 'Cubic rail · upper']);
  await panel().locator('.card-title').filter({ hasText: '2 OBJECTS' }).waitFor();

  const proof = await inspectDoc('split', splitDoc);
  const lowerObj = proof.objects.find(o => o.id === splitChildren[0].id);
  const upperObj = proof.objects.find(o => o.id === splitChildren[1].id);
  assert.deepEqual(lowerObj.domain, [2, 2.75]);
  assert.deepEqual(upperObj.domain, [2.75, 4]);
  const maxSampleError = Math.max(
    ...lowerObj.samples.map(s => Math.hypot(...s.point.map((v, k) => v - deCasteljau(standalonePoles, (s.t - 2) / 2)[k]))),
    ...upperObj.samples.map(s => Math.hypot(...s.point.map((v, k) => v - deCasteljau(standalonePoles, (s.t - 2) / 2)[k]))),
  );
  assert.ok(maxSampleError < 1e-10, `expected exact split geometry, got maxSampleError=${maxSampleError}`);
  observations.splitExact275 = {
    lowerDomain: lowerObj.domain,
    upperDomain: upperObj.domain,
    maxSampleError,
    selectedTitles: selectedAfterSplit,
    selectedIds: splitChildren.map(o => o.id),
  };
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  await page.screenshot({ path: join(outputDir, '02-split-exact-275.png'), fullPage: true });

  // 5. Undo and Redo preserve exact documents and reset owned At t.
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitDoc(page, seed);
  await row('Cubic rail').click();
  assert.equal(await atInput().inputValue(), '3');
  assert.equal(await pointKv().innerText(), formatRounded(deCasteljau(standalonePoles, 0.5)));

  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await waitDoc(page, splitDoc);

  // 6. Select, inspect, copy (Duplicate) on split child, then Undo back to splitDoc.
  await row('Cubic rail · lower').click();
  assert.equal(await atInput().inputValue(), '2.375');
  assert.equal(await pointKv().innerText(), formatRounded(deCasteljau(standalonePoles, 0.1875)));
  await page.getByRole('button', { name: 'Duplicate', exact: true }).click();
  await page.waitForFunction(n => window.__studioDoc.direct.objects.length === n, splitDoc.direct.objects.length + 1, { timeout: 10000 });
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitDoc(page, splitDoc);

  // 7. Reuse #29 Join + Tangent angle inspection + blank At t clears Tangent angle cleanly, then Undo back to splitDoc.
  await row('Cubic reference').click();
  await row('Straight reference').click({ modifiers: ['Shift'] });
  await panel().getByRole('button', { name: 'Swap curve order', exact: true }).click();
  await panel().getByRole('button', { name: 'Join', exact: true }).click();
  await page.waitForFunction(n => window.__studioDoc.direct.objects.length === n, splitDoc.direct.objects.length + 1, { timeout: 10000 });
  await atInput().fill('4');
  await atInput().press('Tab');
  await angleKv().waitFor();
  assert.equal(await angleKv().innerText(), '76.757°');
  await atInput().fill('');
  await atInput().press('Tab');
  assert.equal(await angleKv().count(), 0);
  assert.equal(await pointKv().count(), 0);
  assert.equal(await splitButton().isDisabled(), true);
  await atInput().fill('4');
  await atInput().press('Tab');
  assert.equal(await angleKv().innerText(), '76.757°');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await waitDoc(page, splitDoc);

  // 8. Native Save and fresh Open in a new clean context.
  await page.evaluate(() => {
    const desc = Object.getOwnPropertyDescriptor(window, 'showSaveFilePicker');
    window.__prevSavePicker = desc ?? null;
    Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, writable: true, value: undefined });
  });
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Save', exact: true }).click(),
  ]);
  const savedFile = join(outputDir, 'split-curves.bcad');
  await download.saveAs(savedFile);
  const decoded = await readSavedStudioFile(await readFile(savedFile));
  assert.deepEqual(decoded.doc, splitDoc);

  const freshPage = await openFreshPage();
  await openSeed(freshPage, savedFile);
  await waitDoc(freshPage, splitDoc);
  const freshProof = await inspectDoc('reopened', await currentDoc(freshPage));
  assert.deepEqual(freshProof, proof);

  const freshPanel = freshPage.getByRole('complementary', { name: 'Direct geometry' });
  await freshPage.locator('.ol.direct').and(freshPage.getByTitle('Cubic rail · lower', { exact: true })).click();
  await freshPanel.locator('.kv').filter({ hasText: /^Point/ }).locator('b').waitFor();
  assert.equal(await freshPanel.getByLabel('At t', { exact: true }).inputValue(), '2.375');
  assert.equal(await freshPanel.locator('.kv').filter({ hasText: /^Point/ }).locator('b').innerText(), formatRounded(deCasteljau(standalonePoles, 0.1875)));
  await freshPanel.getByLabel('At t', { exact: true }).fill('');
  await freshPanel.getByLabel('At t', { exact: true }).press('Tab');
  assert.equal(await freshPanel.getByRole('button', { name: 'Split', exact: true }).isDisabled(), true);
  assert.equal(await freshPanel.locator('.kv').filter({ hasText: /^Point/ }).count(), 0);
  await freshPanel.getByLabel('At t', { exact: true }).fill('2.375');
  await freshPanel.getByLabel('At t', { exact: true }).press('Tab');
  await freshPanel.locator('.kv').filter({ hasText: /^Point/ }).locator('b').waitFor();
  await freshPage.getByRole('button', { name: 'Top', exact: true }).click();
  await freshPage.getByTitle('Frame all (F)', { exact: true }).click();
  await freshPage.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  await freshPage.screenshot({ path: join(outputDir, '03-fresh-open-reopened.png'), fullPage: true });

  assert.deepEqual(errors, [], `Unexpected page errors: ${errors.join('; ')}`);
  assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join('; ')}`);
  await writeFile(join(outputDir, 'report.json'), JSON.stringify({ status: 'PASS', port, observations }, null, 2));
  process.stdout.write(JSON.stringify({ status: 'PASS', port, outputDir, observations }) + '\n');
} finally {
  if (context) await context.close();
  if (browser) await browser.close();
  await vite.close();
}
