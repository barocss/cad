/* eslint-disable no-console */
// Real Chrome Metal WebGPU end-to-end verification for Issue #40:
// Interference scope/selection + Print Panel custom printer addition, Group/Plug/Join/Dimension live placement recalculation.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createServer } from 'vite';

assert.ok(process.env.PW_DIR && process.env.CHROME, 'PW_DIR and CHROME env vars are required');
const outDir = resolve(process.argv[2] ?? '/tmp/cad-issue40-browser');
await mkdir(outDir, { recursive: true });
const port = Number(process.env.FLOW_PORT || 5299);
const appDir = resolve(import.meta.dirname, '..');

const server = await createServer({
  root: appDir,
  configFile: join(appDir, 'vite.config.ts'),
  cacheDir: join(outDir, 'vite-cache'),
  server: { host: '127.0.0.1', port, strictPort: true },
  logLevel: 'error',
});
await server.listen();

const { chromium } = createRequire(join(process.env.PW_DIR, 'package.json'))('playwright');
const browser = await chromium.launch({
  executablePath: process.env.CHROME,
  headless: true,
  args: ['--enable-unsafe-webgpu'],
});

const errors = [];
const consoleErrors = [];
const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 1 });
const page = await context.newPage();
page.on('pageerror', e => errors.push(e.stack ?? String(e)));
page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
page.on('crash', () => errors.push('PAGE CRASHED'));
page.on('dialog', d => d.accept());

async function freshSession() {
  if (page.url().startsWith('http')) {
    await page.evaluate(() => { try { localStorage.clear(); } catch { /* ignore storage unavailable */ } });
  }
  await page.goto(server.resolvedUrls.local[0], { timeout: 30000 });
  await page.waitForSelector('.viewport[data-renderer="webgpu"]', { timeout: 30000 });
  await ready();
}

async function ready() {
  await page.waitForFunction(() => {
    const s = window.__studioBodies?.();
    return window.__studioFresh === true && s?.fresh && s.massReady;
  }, null, { timeout: 60000 });
}

async function openDoc(name, docObj) {
  const filePath = join(outDir, name);
  await writeFile(filePath, JSON.stringify(docObj));
  await page.setInputFiles('input[aria-label="Model file"]', filePath);
  const expectedNames = JSON.stringify(docObj.bodies ?? null);
  const expectedPrinter = docObj.printer ?? null;
  await page.waitForFunction(
    ([n, bodiesJson, printer]) =>
      window.__studioDoc?.nodes?.length === n
      && JSON.stringify(window.__studioDoc?.bodies ?? null) === bodiesJson
      && (window.__studioDoc?.printer ?? null) === printer,
    [docObj.nodes.length, expectedNames, expectedPrinter],
    { timeout: 60000 },
  );
  await ready();
}

async function waitSettled() {
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
}

async function pickBody(name, shift = false) {
  const btn = page.locator('.ol-row button.ol').filter({ hasText: new RegExp(`^${name}$`) });
  await btn.waitFor();
  await btn.click(shift ? { modifiers: ['Shift'] } : undefined);
}

async function runPaletteCommand(query) {
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('Space');
  const input = page.locator('.palette input');
  await input.waitFor();
  await input.fill(query);
  await page.keyboard.press('Enter');
}

try {
  // 1) Interference scope + hidden body + selection change
  await freshSession();
  const interferenceDoc = {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: {},
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 10 },
      { id: 'n2', kind: 'sketch', profile: 'rectangle', min: [5, 0], max: [15, 10] },
      { id: 'n3', kind: 'extrude', sketch: 2, height: 10 },
      { id: 'n4', kind: 'sketch', profile: 'rectangle', min: [30, 0], max: [40, 10] },
      { id: 'n5', kind: 'extrude', sketch: 4, height: 10 },
    ],
    outputs: { b1: { node: 1, side: 'solid' }, b3: { node: 3, side: 'solid' }, b5: { node: 5, side: 'solid' } },
    nextId: 6,
    bodies: { b1: { name: 'A' }, b3: { name: 'B', hidden: true }, b5: { name: 'C' } },
  };
  await openDoc('interference-scope.bcad', interferenceDoc);
  await pickBody('C');
  await runPaletteCommand('Interference');
  const interferencePanel = page.getByLabel('Interference', { exact: true });
  await interferencePanel.waitFor();
  await page.waitForFunction(() => /All base bodies/.test(document.querySelector('[aria-label="Interference"]')?.textContent ?? ''), null, { timeout: 30000 });
  const initialInterferenceText = await interferencePanel.innerText();
  assert.match(initialInterferenceText, /All base bodies/);
  assert.match(initialInterferenceText, /B.*hidden \(included\)/i);
  await pickBody('A');
  await pickBody('C', true);
  assert.match(await interferencePanel.innerText(), /Results belong to this check\. Changing selection does not rerun it\./);
  await runPaletteCommand('Interference');
  await page.waitForFunction(() => /Selected base bodies/.test(document.querySelector('[aria-label="Interference"]')?.textContent ?? ''), null, { timeout: 30000 });
  const updatedInterferenceText = await interferencePanel.innerText();
  assert.match(updatedInterferenceText, /Selected base bodies/);
  assert.match(updatedInterferenceText, /No bodies overlap\./);
  await waitSettled();
  await page.screenshot({ path: join(outDir, '01-interference-scope.png'), fullPage: true });
  await readFile(join(outDir, '01-interference-scope.png'));

  // 2) Manufacture -> Print: 300 mm bar exceeds fdm-256 -> split-bed (Plug) fits -> + Add printer Mini 155 recalculates immediately to Exceeds (+5 mm)
  await freshSession();
  const longBarDoc = {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: {},
    process: 'fdm',
    printer: 'fdm-256',
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [300, 40] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 20 },
    ],
    outputs: { b1: { node: 1, side: 'solid' } },
    nextId: 2,
    bodies: { b1: { name: 'Long Bar' } },
  };
  await openDoc('long-bar.bcad', longBarDoc);
  await page.locator('[data-workspace-btn="Manufacture"]').click();
  const printPanel = page.getByLabel('Print layers', { exact: true });
  await printPanel.waitFor();
  assert.equal(await printPanel.getByLabel('Print placement status').textContent(), 'Exceeds bed');
  assert.match(await printPanel.getByLabel('Print bed fit result').innerText(), /Exceeds Generic FDM 256/);

  // Run Split to fit the bed with Plug connector
  await page.getByRole('tabpanel', { name: 'Print', exact: true }).getByRole('button', { name: /Split to fit the bed/i }).click();
  const hud = page.locator('.hud');
  await hud.waitFor();
  await hud.getByLabel('Connector', { exact: true }).selectOption('plug');
  await hud.getByRole('button', { name: 'Apply', exact: true }).click();
  await page.waitForFunction(() => window.__studioDoc?.nodes?.length > 2, null, { timeout: 30000 });
  await ready();
  await page.waitForFunction(() => document.querySelector('[aria-label="Print placement status"]')?.textContent === 'Current · Fits', null, { timeout: 15000 });
  await page.waitForFunction(() => window.__studioPrint?.()?.stage === 'ready', null, { timeout: 15000 });
  assert.match(await printPanel.getByLabel('Print bed fit result').innerText(), /All 2 bodies fit Generic FDM 256/);
  await waitSettled();
  await page.screenshot({ path: join(outDir, '02-print-plug-fits.png'), fullPage: true });

  // Add custom Mini 155 printer right inside the same Print panel -> protruding 160 mm Plug piece fails immediately (+5 mm) while 150 mm piece fits!
  await printPanel.getByLabel('Add printer', { exact: true }).click();
  await printPanel.getByLabel('Printer name', { exact: true }).fill('Mini 155');
  await printPanel.getByLabel('Printer process', { exact: true }).selectOption('fdm');
  await printPanel.getByLabel('Build width X', { exact: true }).fill('155');
  await printPanel.getByLabel('Build depth Y', { exact: true }).fill('155');
  await printPanel.getByLabel('Build height Z', { exact: true }).fill('155');
  await printPanel.getByLabel('Custom printer layer height', { exact: true }).fill('0.2');
  await printPanel.getByLabel('Save printer', { exact: true }).click();

  assert.equal(await printPanel.getByLabel('Print placement status').textContent(), 'Exceeds bed');
  const fitTextMini = await printPanel.getByLabel('Print bed fit result').innerText();
  const bodiesMiniText = await printPanel.getByLabel('Print checked bodies').innerText();
  assert.match(fitTextMini, /Exceeds Mini 155/);
  assert.match(bodiesMiniText, /Exceeds \(\+5 mm\)/);
  assert.match(bodiesMiniText, /150 × 40 × 20 mm · Fits/);
  await waitSettled();
  await page.screenshot({ path: join(outDir, '03-print-custom-printer-exceeds.png'), fullPage: true });

  // 3) Hidden / Bought / Placed scope + Group ('body' <-> 'component') + Join (Union) + Dimension edit recalculation
  await freshSession();
  const groupJoinDimDoc = {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: { span: 150 },
    process: 'fdm',
    printer: 'fdm-256',
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [{ expr: 'span' }, 40] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 20 },
      { id: 'n2', kind: 'sketch', profile: 'rectangle', min: [140, 0], max: [290, 40] },
      { id: 'n3', kind: 'extrude', sketch: 2, height: 20 },
      { id: 'n4', kind: 'sketch', profile: 'rectangle', min: [350, 0], max: [750, 10] },
      { id: 'n5', kind: 'extrude', sketch: 4, height: 5 },
      { id: 'n6', kind: 'sketch', profile: 'rectangle', min: [800, 0], max: [1200, 10] },
      { id: 'n7', kind: 'extrude', sketch: 6, height: 5, bought: true },
    ],
    outputs: {
      b1: { node: 1, side: 'solid' },
      b3: { node: 3, side: 'solid' },
      b5: { node: 5, side: 'solid' },
      b7: { node: 7, side: 'solid' },
    },
    nextId: 8,
    bodies: {
      b1: { name: 'Left Bar' },
      b3: { name: 'Right Bar' },
      b5: { name: 'Hidden Long', hidden: true },
      b7: { name: 'Bought Huge' },
    },
    instances: [
      {
        id: 'inst1',
        name: 'Fastener',
        doc: {
          format: 'barocss-cad-model',
          schema: 3,
          units: 'mm',
          parameters: {},
          nodes: [
            { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
            { id: 'n1', kind: 'extrude', sketch: 0, height: 10 },
          ],
          outputs: { b1: { node: 1, side: 'solid' } },
          nextId: 2,
        },
        position: [0, 60, 0],
        rotation: [0, 0, 0],
      },
    ],
  };
  await openDoc('group-join-dim.bcad', groupJoinDimDoc);
  await page.locator('[data-workspace-btn="Manufacture"]').click();
  await printPanel.waitFor();
  assert.equal(await printPanel.getByLabel('Print placement status').textContent(), 'Current · Fits');
  const scopeText = await printPanel.getByLabel('Print part scope').innerText();
  const checkedText = await printPanel.getByLabel('Print checked bodies').innerText();
  assert.match(scopeText, /hidden \(excluded\)/);
  assert.match(scopeText, /bought \(excluded\)/);
  assert.match(scopeText, /1 placed part \(excluded\)/);
  assert.match(checkedText, /Hidden Long[\s\S]*hidden \(excluded\)/);
  assert.match(checkedText, /Bought Huge[\s\S]*bought \(excluded\)/);

  // Switch Group: Per body -> Component group
  await printPanel.getByLabel('Placement grouping', { exact: true }).selectOption('component');
  assert.equal(await printPanel.getByLabel('Print placement status').textContent(), 'Exceeds bed');
  assert.match(await printPanel.getByLabel('Print bed fit result').innerText(), /Group \(290 × 40 × 20 mm\) exceeds Generic FDM 256/);
  assert.equal(await page.getByLabel('3MF object structure', { exact: true }).inputValue(), 'component');
  await waitSettled();
  await page.screenshot({ path: join(outDir, '04-print-group-component-exceeds.png'), fullPage: true });

  // Switch back to Per body, Join Left Bar + Right Bar via Union -> becomes one 290 mm body -> Exceeds bed
  await printPanel.getByLabel('Placement grouping', { exact: true }).selectOption('body');
  assert.equal(await printPanel.getByLabel('Print placement status').textContent(), 'Current · Fits');
  await page.locator('[data-workspace-btn="Design"]').click();
  await pickBody('Left Bar');
  await pickBody('Right Bar', true);
  await page.keyboard.press('u');
  await page.waitForFunction(() => window.__studioDoc?.nodes?.some(n => n.kind === 'union'), null, { timeout: 15000 });
  await ready();
  await page.locator('[data-workspace-btn="Manufacture"]').click();
  await printPanel.waitFor();
  assert.equal(await printPanel.getByLabel('Print placement status').textContent(), 'Exceeds bed');
  assert.match(await printPanel.getByLabel('Print bed fit result').innerText(), /290 × 40 × 20 mm/);
  await waitSettled();
  await page.screenshot({ path: join(outDir, '05-print-after-join-exceeds.png'), fullPage: true });

  // Edit dimension parameter `span` (150 -> 280 on single remaining box after Undo join? Wait: `span` moves minX=0..span; let's Undo Join first, test dimension edit on single box, or set `span = 110` on joined bar with Left+Right moved? Actually Right Bar is 140..290! Wait let's undo Join cleanly and shrink `Right` / edit parameter!):
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await ready();
  assert.equal(await printPanel.getByLabel('Print placement status').textContent(), 'Current · Fits');
  // Edit `span` from 150 -> 280 via Parameters panel -> Left Bar immediately recalculates to Exceeds bed!
  await page.click('[aria-label="Parameters"]');
  const paramPanel = page.locator('aside[aria-label="Parameters panel"]');
  await paramPanel.waitFor();
  const spanField = paramPanel.getByLabel('Value of span', { exact: true });
  await spanField.fill('280');
  await spanField.press('Enter');
  await page.waitForFunction(() => window.__studioDoc?.parameters?.span === 280, null, { timeout: 15000 });
  await ready();
  await page.click('[aria-label="Close parameters"]');
  await printPanel.waitFor();
  assert.equal(await printPanel.getByLabel('Print placement status').textContent(), 'Exceeds bed');
  assert.match(await printPanel.getByLabel('Print bed fit result').innerText(), /Left Bar \(280 × 40 × 20 mm/);
  await waitSettled();
  await page.screenshot({ path: join(outDir, '06-print-dimension-recalc.png'), fullPage: true });

  assert.deepEqual(errors, []);
  assert.deepEqual(consoleErrors, []);
  console.log(JSON.stringify({ status: 'PASS', port, outDir, renderer: 'webgpu' }));
} finally {
  if (errors.length || consoleErrors.length) console.error('DIAG:', { errors, consoleErrors });
  await context.close();
  await browser.close();
  await server.close();
}
