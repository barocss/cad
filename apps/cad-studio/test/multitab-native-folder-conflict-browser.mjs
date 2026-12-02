// #621: Real Chrome Metal WebGPU verification of two-tab overlapping Save races on native folders
// (pickFolder + reopenFolder via FileSystemHandle.isSameEntry) and OPFS, including A/B reversed order,
// dirty/conflict/recovery UI, independent paths/same-named folders, and pending tab close lock release.
//
// Usage:
//   CHROME=/path/to/chrome PW_DIR=/path/to/playwright/package-parent CAD_STUDIO_PORT=5298 \
//     node test/multitab-native-folder-conflict-browser.mjs /tmp/cad621-verify
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { readSavedStudioFile } from './flow-helper.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const app = path.resolve(here, '..');
const output = process.argv[2];
assert.ok(process.env.CHROME && process.env.PW_DIR && output, 'CHROME, PW_DIR, and output dir are required');

await mkdir(output, { recursive: true });
const scratch = await mkdtemp(path.join(tmpdir(), 'cad621-native-folder-'));
const projectName = 'shared-project';
const projectDirA = path.join(scratch, 'root-a', projectName);
const projectDirB = path.join(scratch, 'root-b', projectName);
const profileDir = path.join(scratch, 'chrome-profile');
await mkdir(projectDirA, { recursive: true });
await mkdir(projectDirB, { recursive: true });
await mkdir(path.join(profileDir, 'Default'), { recursive: true });
await writeFile(path.join(profileDir, 'Default', 'Preferences'), JSON.stringify({
  profile: { default_content_setting_values: { file_system_write_guard: 1 } },
}));

const seed = JSON.parse(await readFile(path.join(here, 'fixtures/bracket.bcad'), 'utf8'));
seed.parameters.H = 10;
seed.nodes[1].height = { parameter: 'H' };
const seedDoc = (h) => ({ ...seed, parameters: { ...seed.parameters, H: h } });

const port = Number(process.env.CAD_STUDIO_PORT ?? 0);
const server = await createServer({
  root: app,
  configFile: path.join(app, 'vite.config.ts'),
  cacheDir: path.join(scratch, 'vite-cache'),
  server: { host: '127.0.0.1', port, strictPort: port > 0 },
  logLevel: 'error',
});
await server.listen();
const baseUrl = server.resolvedUrls.local[0];
if (port > 0) assert.equal(new URL(baseUrl).port, String(port));

const { chromium } = createRequire(path.join(process.env.PW_DIR, 'package.json'))('playwright');
const headless = process.env.CAD_HEADLESS === '0' ? false : true;
let context;
const report = { status: 'RUNNING', port: new URL(baseUrl).port, headless, gpu: null, cases: [], errors: [], consoleErrors: [] };

const button = (page, name) => page.getByRole('button', { name, exact: true });
const dirty = (page) => page.getByLabel('Unsaved changes', { exact: true });
const ready = (page) => page.waitForFunction(() => {
  const b = window.__studioBodies?.();
  return window.__studioFresh === true && b?.fresh && b.massReady === true;
}, null, { timeout: 60000 });

async function openTab(url) {
  const page = await context.newPage();
  page.on('pageerror', e => report.errors.push(e.stack ?? String(e)));
  page.on('console', m => { if (m.type() === 'error') report.consoleErrors.push(m.text()); });
  page.on('dialog', d => d.accept());
  await page.goto(url, { timeout: 30000 });
  await page.waitForSelector('.viewport[data-renderer="webgpu"]', { timeout: 30000 });
  await ready(page);
  return page;
}

async function openDroppedFolder(page, directory, fileToOpen) {
  await page.evaluate(() => {
    const target = document.createElement('div');
    target.style.cssText = 'position:fixed;inset:0;z-index:2147483647';
    document.body.append(target);
    const swallow = event => { event.preventDefault(); event.stopImmediatePropagation(); };
    for (const type of ['dragenter', 'dragover']) target.addEventListener(type, swallow);
    target.addEventListener('drop', event => {
      swallow(event);
      window.__testDroppedFolder = event.dataTransfer.items[0].getAsFileSystemHandle();
      target.remove();
    }, { once: true });
  });
  const cdp = await context.newCDPSession(page);
  try {
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await cdp.send('Input.dispatchDragEvent', { type, x: 100, y: 100, data: { items: [], files: [directory], dragOperationsMask: 1 } });
    }
    await page.waitForFunction(() => !!window.__testDroppedFolder);
    const info = await page.evaluate(async () => {
      const dir = await window.__testDroppedFolder;
      delete window.__testDroppedFolder;
      window.showDirectoryPicker = async () => dir;
      return { kind: dir?.kind, write: await dir?.queryPermission({ mode: 'readwrite' }), hasSameEntry: typeof dir?.isSameEntry === 'function' };
    });
    assert.deepEqual(info, { kind: 'directory', write: 'granted', hasSameEntry: true });
  } finally { await cdp.detach(); }
  const panel = page.getByRole('complementary', { name: 'Versions panel', exact: true });
  if (!(await panel.isVisible())) await button(page, 'Project and versions').click();
  await panel.getByRole('button', { name: 'Open folder', exact: true }).click();
  await panel.getByRole('button', { name: 'Open ' + fileToOpen, exact: true }).click();
  await page.waitForFunction(() => typeof window.__studioDoc?.parameters?.H === 'number');
  await ready(page);
}

async function reopenRecentFolder(page, folderDisplayName, fileToOpen) {
  const panel = page.getByRole('complementary', { name: 'Versions panel', exact: true });
  if (!(await panel.isVisible())) await button(page, 'Project and versions').click();
  const reopenBtn = panel.getByRole('button', { name: `Reopen ${folderDisplayName}`, exact: true });
  await reopenBtn.waitFor({ timeout: 15000 });
  await reopenBtn.click();
  await panel.getByRole('button', { name: 'Open ' + fileToOpen, exact: true }).click();
  await page.waitForFunction(() => typeof window.__studioDoc?.parameters?.H === 'number');
  await ready(page);
}

async function setHeight(page, height) {
  await ready(page);
  await button(page, 'Parameters').click();
  const panel = page.locator('aside[aria-label="Parameters panel"]');
  await panel.waitFor();
  const field = panel.getByLabel('Value of H', { exact: true });
  await field.waitFor();
  await field.fill(String(height));
  await field.press('Enter');
  await page.waitForFunction(h => window.__studioDoc?.parameters?.H === h, height, { timeout: 60000 });
  await ready(page);
  await page.click('[aria-label="Close parameters"]');
  await panel.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => !!document.querySelector('[aria-label="Unsaved changes"]'));
}

async function holdPrimaryClose(page, folderName, fileName = 'part.bcad') {
  await page.evaluate(({ folderName, fileName }) => {
    const files = new WeakSet();
    const get = FileSystemDirectoryHandle.prototype.getFileHandle;
    const create = FileSystemFileHandle.prototype.createWritable;
    window.__primaryHeld = false;
    FileSystemDirectoryHandle.prototype.getFileHandle = async function (n, ...args) {
      const file = await get.call(this, n, ...args);
      if (this.name === folderName && n === fileName) files.add(file);
      return file;
    };
    FileSystemFileHandle.prototype.createWritable = async function (...args) {
      const w = await create.call(this, ...args);
      if (files.has(this) && !window.__primaryHeld) {
        const close = w.close.bind(w);
        w.close = async () => {
          window.__primaryHeld = true;
          await new Promise(resolve => { window.__releasePrimary = resolve; });
          return close();
        };
      }
      return w;
    };
  }, { folderName, fileName });
}

const readDiskDoc = async (dir, file) => (await readSavedStudioFile(await readFile(path.join(dir, file)))).doc;

try {
  context = await chromium.launchPersistentContext(profileDir, {
    executablePath: process.env.CHROME,
    headless,
    viewport: { width: 1440, height: 1000 },
    deviceScaleFactor: 1,
    acceptDownloads: true,
    args: ['--enable-unsafe-webgpu'],
  });

  // Case 1 & 2: Native folder A-wins/B-conflicts (pickFolder + reopenFolder) AND B-wins/A-conflicts (pickFolder + pickFolder).
  for (const reverse of [false, true]) {
    await writeFile(path.join(projectDirA, 'part.bcad'), JSON.stringify(seedDoc(10)));
    await writeFile(path.join(projectDirA, 'other.bcad'), JSON.stringify(seedDoc(20)));
    await writeFile(path.join(projectDirB, 'part.bcad'), JSON.stringify(seedDoc(30)));

    const a = await openTab(baseUrl);
    if (!report.gpu) {
      report.gpu = await a.evaluate(async () => {
        const renderer = document.querySelector('.viewport')?.getAttribute('data-renderer') ?? null;
        const adapter = await navigator.gpu?.requestAdapter();
        const info = adapter?.info ? {
          vendor: adapter.info.vendor,
          architecture: adapter.info.architecture,
          device: adapter.info.device,
          description: adapter.info.description,
          isFallbackAdapter: adapter.info.isFallbackAdapter ?? false,
        } : null;
        return { renderer, info };
      });
      assert.equal(report.gpu.renderer, 'webgpu');
      assert.equal(report.gpu.info?.isFallbackAdapter, false, `Expected hardware WebGPU adapter, got: ${JSON.stringify(report.gpu)}`);
      assert.ok(!/swiftshader|software/i.test(report.gpu.info?.description ?? ''), `Unexpected software WebGPU adapter: ${JSON.stringify(report.gpu)}`);
    }

    await openDroppedFolder(a, projectDirA, 'part.bcad');
    const b = await openTab(baseUrl);
    if (!reverse) await reopenRecentFolder(b, projectName, 'part.bcad');
    else await openDroppedFolder(b, projectDirA, 'part.bcad');

    const winner = reverse ? b : a;
    const loser = reverse ? a : b;
    const winH = reverse ? 15 : 17;
    const loseH = reverse ? 17 : 15;

    await setHeight(winner, winH);
    await setHeight(loser, loseH);

    // Hold winner's real native close() inside the shared folder+path Web Lock.
    await holdPrimaryClose(winner, projectName, 'part.bcad');
    await button(winner, 'Save').click();
    await winner.waitForFunction(() => window.__primaryHeld === true, null, { timeout: 15000 });

    // Loser clicks Save: must block on the Web Lock and NOT touch part.bcad on disk.
    await button(loser, 'Save').click();
    await loser.waitForTimeout(250);
    assert.equal((await readDiskDoc(projectDirA, 'part.bcad')).parameters.H, 10);
    assert.equal(await dirty(loser).count(), 1);

    // While winner holds projectDirA/part.bcad, independent path other.bcad in same folder AND
    // another same-named native folder projectDirB/part.bcad both save without blocking!
    const independentOther = await openTab(baseUrl);
    await openDroppedFolder(independentOther, projectDirA, 'other.bcad');
    await setHeight(independentOther, 24);
    await button(independentOther, 'Save').click();
    await dirty(independentOther).waitFor({ state: 'detached', timeout: 15000 });
    assert.equal((await readDiskDoc(projectDirA, 'other.bcad')).parameters.H, 24);

    const independentSameNameFolder = await openTab(baseUrl);
    await openDroppedFolder(independentSameNameFolder, projectDirB, 'part.bcad');
    await setHeight(independentSameNameFolder, 34);
    await button(independentSameNameFolder, 'Save').click();
    await dirty(independentSameNameFolder).waitFor({ state: 'detached', timeout: 15000 });
    assert.equal((await readDiskDoc(projectDirB, 'part.bcad')).parameters.H, 34);

    await independentOther.close();
    await independentSameNameFolder.close();

    if (!reverse) {
      await loser.screenshot({ path: path.join(output, '01-native-folder-winner-held-loser-waiting.png'), fullPage: true });
    }

    // Release winner: winner becomes clean with winH on disk; loser rejects with conflict notice & stays dirty with loseH.
    await winner.evaluate(() => window.__releasePrimary());
    await dirty(winner).waitFor({ state: 'detached', timeout: 15000 });
    assert.equal((await readDiskDoc(projectDirA, 'part.bcad')).parameters.H, winH);

    await loser.getByText('part.bcad changed elsewhere', { exact: true }).waitFor({ timeout: 15000 });
    await loser.getByText(/click Close, change File name, then click Save/).waitFor({ timeout: 15000 });
    assert.equal(await dirty(loser).count(), 1);
    assert.equal((await loser.evaluate(() => window.__studioDoc)).parameters.H, loseH);
    assert.equal((await readDiskDoc(projectDirA, 'part.bcad')).parameters.H, winH);

    if (!reverse) {
      await loser.screenshot({ path: path.join(output, '02-native-folder-conflict-preserved.png'), fullPage: true });
    }

    // Retrying Save directly in loser must STILL refuse and never overwrite winner's file.
    await button(loser, 'Save').click();
    await loser.waitForTimeout(200);
    assert.equal((await readDiskDoc(projectDirA, 'part.bcad')).parameters.H, winH);
    assert.equal(await dirty(loser).count(), 1);

    // Follow recovery instructions: Close project -> change File name -> Save (downloads copy, preserves part.bcad).
    const panel = loser.getByRole('complementary', { name: 'Versions panel', exact: true });
    if (!(await panel.isVisible())) await button(loser, 'Project and versions').click();
    await panel.getByRole('button', { name: 'Close project', exact: true }).click();
    await loser.locator('.doc-tab input').fill(`Recovered-${reverse ? 'A' : 'B'}`);
    await loser.evaluate(() => {
      window.__savedPickerBytes = null;
      window.showSaveFilePicker = async () => ({
        async createWritable() {
          let staged = new Uint8Array(0);
          return {
            async write(data) { staged = new Uint8Array(data); },
            async close() { window.__savedPickerBytes = Array.from(staged); },
            async abort() {},
          };
        },
      });
    });
    await button(loser, 'Save').click();
    await dirty(loser).waitFor({ state: 'detached', timeout: 15000 });
    const recoveredBytes = await loser.evaluate(() => window.__savedPickerBytes);
    const { doc: downloadedDoc } = await readSavedStudioFile(new Uint8Array(recoveredBytes));
    assert.equal(downloadedDoc.parameters.H, loseH);
    assert.equal((await readDiskDoc(projectDirA, 'part.bcad')).parameters.H, winH);

    if (!reverse) {
      await loser.screenshot({ path: path.join(output, '03-native-folder-recovered-copy.png'), fullPage: true });
    }

    report.cases.push({
      name: reverse ? 'native-folder-B-wins-A-conflicts' : 'native-folder-A-wins-B-conflicts',
      winnerDiskH: winH,
      loserRecoveredH: downloadedDoc.parameters.H,
      independentOtherH: 24,
      independentSameNamedFolderH: 34,
    });

    await a.close();
    await b.close();
  }

  // Case 3: Pending tab close while holding lock before commit releases Web Lock so waiting tab commits cleanly.
  {
    await writeFile(path.join(projectDirA, 'part.bcad'), JSON.stringify(seedDoc(10)));
    const a = await openTab(baseUrl);
    await openDroppedFolder(a, projectDirA, 'part.bcad');
    const b = await openTab(baseUrl);
    await reopenRecentFolder(b, projectName, 'part.bcad');

    await setHeight(a, 17);
    await setHeight(b, 15);

    await holdPrimaryClose(a, projectName, 'part.bcad');
    await button(a, 'Save').click();
    await a.waitForFunction(() => window.__primaryHeld === true, null, { timeout: 15000 });

    await button(b, 'Save').click();
    await b.waitForTimeout(250);
    assert.equal((await readDiskDoc(projectDirA, 'part.bcad')).parameters.H, 10);
    assert.equal(await dirty(b).count(), 1);

    // Close the pending lock-owning tab before commit -> lock releases -> B completes Save cleanly.
    await a.close();
    await dirty(b).waitFor({ state: 'detached', timeout: 15000 });
    assert.equal((await readDiskDoc(projectDirA, 'part.bcad')).parameters.H, 15);
    await b.screenshot({ path: path.join(output, '04-native-folder-pending-tab-closed-B-saved.png'), fullPage: true });
    report.cases.push({ name: 'native-folder-pending-tab-close-releases-lock', savedH: 15 });
    await b.close();
  }

  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.consoleErrors, []);
  report.status = 'PASS';
} catch (error) {
  report.status = 'FAIL';
  report.failure = error?.stack ?? String(error);
  process.exitCode = 1;
} finally {
  await writeFile(path.join(output, 'receipt.json'), JSON.stringify(report, null, 2));
  await context?.close().catch(() => {});
  await server.close().catch(() => {});
  await rm(scratch, { recursive: true, force: true }).catch(() => {});
  // eslint-disable-next-line no-console
  console.log(JSON.stringify({ status: report.status, port: report.port, gpu: report.gpu, cases: report.cases, failure: report.failure }));
}
