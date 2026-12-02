import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { emptyDoc, encodeStudioFile, readStudioFileWithCache, starterDoc, type StudioDoc } from '@barocss/cad-model/doc';
import { readRecovery, writeRecovery } from '../src/app/recovery';
import { saveDocumentFile } from '../src/files/documentFile';
import { useStudioDocumentFiles } from '../src/files/useStudioDocumentFiles';
import { saveBytes } from '../src/ui/files';

const boxDoc = (): StudioDoc => ({
  format: 'barocss-cad-model',
  schema: 3,
  units: 'mm',
  parameters: {},
  nodes: [
    { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [32, 32] },
    { id: 'n1', kind: 'extrude', sketch: 0, height: 16 },
  ],
  outputs: { b1: { node: 1, side: 'solid' } },
  nextId: 2,
});

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

class MemoryStorage {
  map = new Map<string, string>();
  getItem(k: string) { return this.map.get(k) ?? null; }
  setItem(k: string, v: string) { this.map.set(k, v); }
  removeItem(k: string) { this.map.delete(k); }
}

interface EnvCapture {
  downloads: { name: string; type: string; bytes: Uint8Array }[];
  pickerCalls: unknown[];
  storage: MemoryStorage;
}

async function withSaveEnv(
  showSaveFilePicker: ((opts?: unknown) => Promise<unknown>) | undefined,
  run: (env: EnvCapture) => Promise<void>,
) {
  const descriptors = {
    window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
    document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
    localStorage: Object.getOwnPropertyDescriptor(globalThis, 'localStorage'),
    createObjectURL: Object.getOwnPropertyDescriptor(URL, 'createObjectURL'),
    revokeObjectURL: Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL'),
  };
  const downloads: EnvCapture['downloads'] = [];
  const pickerCalls: unknown[] = [];
  const storage = new MemoryStorage();
  const blobs = new Map<string, Blob>();
  let urlSeq = 0;

  const win = showSaveFilePicker
    ? {
        hostname: '127.0.0.1',
        location: { hostname: '127.0.0.1' },
        showSaveFilePicker: (opts?: unknown) => {
          pickerCalls.push(opts);
          return showSaveFilePicker(opts);
        },
      }
    : {
        hostname: '127.0.0.1',
        location: { hostname: '127.0.0.1' },
      };

  Object.defineProperty(globalThis, 'window', { configurable: true, value: win });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement(tag: string) {
        assert.equal(tag, 'a');
        const anchor = {
          href: '',
          download: '',
          async click() {
            const blob = blobs.get(anchor.href);
            assert.ok(blob, 'download URL must reference created Blob');
            const bytes = new Uint8Array(await blob.arrayBuffer());
            downloads.push({ name: anchor.download, type: blob.type, bytes });
          },
        };
        return anchor;
      },
    },
  });
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: (blob: Blob) => {
      const url = `blob:test-${++urlSeq}`;
      blobs.set(url, blob);
      return url;
    },
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    value: (url: string) => { blobs.delete(url); },
  });

  try {
    await run({ downloads, pickerCalls, storage });
  } finally {
    const restore = (target: object, key: string | symbol, desc: PropertyDescriptor | undefined) => {
      if (desc) Object.defineProperty(target, key, desc);
      else Reflect.deleteProperty(target, key);
    };
    restore(globalThis, 'window', descriptors.window);
    restore(globalThis, 'document', descriptors.document);
    restore(globalThis, 'localStorage', descriptors.localStorage);
    restore(URL, 'createObjectURL', descriptors.createObjectURL);
    restore(URL, 'revokeObjectURL', descriptors.revokeObjectURL);
  }
}

function createHookHarness(initialDoc: StudioDoc, initialName: string, options?: {
  validateSave?: () => ReturnType<Parameters<typeof useStudioDocumentFiles>[0]['validateSave']>;
  onUnconfirmedSave?: () => void;
}) {
  let doc = initialDoc;
  let fileName = initialName;
  let dirty = true;
  const docNow = { current: doc };
  const fileNameNow = { current: fileName };
  const saveDocumentToken = { current: {} };
  const saveAcceptanceScope = saveDocumentToken.current;
  const openScope = {};
  const workerSessionNow = { current: 1 };
  type Notice = { title: string; hint: string; detail: string };
  const notices: (Notice | null)[] = [];
  let unconfirmedCalls = 0;

  let api!: ReturnType<typeof useStudioDocumentFiles>;
  function Probe() {
    api = useStudioDocumentFiles({
      document: {
        doc,
        docNow,
        fileName,
        fileNameNow,
        recoveryDoc: null,
        project: {
          view: { store: null, part: null, parts: [], log: null, offered: null, opening: false, busy: false, error: null } as never,
          save: async () => false,
          makeVersion: async () => false,
          readTaskSource: async () => { throw new Error('unused'); },
          taskSourceKey: () => undefined,
        },
      },
      ownership: {
        saveAcceptanceScope,
        saveDocumentToken,
        beginOpenIntent: () => openScope,
        currentOpenScope: () => openScope,
        isOpenCurrent: scope => scope === openScope,
        sessionBlocked: () => false,
        canOpenImport: () => true,
        requestNativeOpen() {},
        canReviewLocalCandidate: () => false,
      },
      worker: {
        engine: {} as never,
        workerSessionNow,
        nextRevision: () => 1,
        stopImport() {},
      },
      changes: {
        replaceDoc: next => { doc = next; docNow.current = next; return true; },
        setDocState: next => { doc = next; docNow.current = next; },
        setFileName: next => { fileName = next; fileNameNow.current = next; },
        setDirty: next => { dirty = next; },
        rememberRefProblems() {},
        onTaskRunReopened() {},
        onTaskRunDecided() {},
        onCheckpointOpened() {},
        onCandidateOpened() {},
        onLocalCandidateReviewIntent() {},
        onTaskRunStatus() {},
        commit: next => { doc = next; docNow.current = next; return true; },
        commitDirect: () => true,
      },
      validateSave: options?.validateSave ?? (() => undefined),
      onUnconfirmedSave: () => {
        unconfirmedCalls++;
        options?.onUnconfirmedSave?.();
      },
      fit() {},
      onNotice: next => {
        notices.push(typeof next === 'function' ? next(notices.at(-1) ?? null) : next);
      },
    });
    return null;
  }

  renderToStaticMarkup(createElement(Probe));
  return {
    api,
    getState: () => ({ doc, fileName, dirty, notices, unconfirmedCalls }),
    mutateDoc(next: StudioDoc, nextName = fileName) {
      doc = next;
      docNow.current = next;
      fileName = nextName;
      fileNameNow.current = nextName;
      saveDocumentToken.current = {};
    },
    rename(nextName: string) {
      fileName = nextName;
      fileNameNow.current = nextName;
    },
  };
}

const { build } = createRequire(join(process.cwd(), 'package.json'))('esbuild') as typeof import('esbuild');
const renderStudioTopBar = await (async () => {
  const temp = await mkdtemp(join(tmpdir(), 'cad-1288-topbar-'));
  try {
    const outfile = join(temp, 'topbar.mjs');
    await build({
      stdin: {
        contents: `
          import { createElement } from 'react';
          import { renderToStaticMarkup } from 'react-dom/server.edge';
          import { StudioTopBar } from './src/ui/StudioTopBar.tsx';
          export const render = (props) => renderToStaticMarkup(createElement(StudioTopBar, props));
        `,
        resolveDir: process.cwd(),
        loader: 'ts',
      },
      outfile,
      bundle: true,
      platform: 'node',
      format: 'esm',
      jsx: 'automatic',
      logLevel: 'silent',
      plugins: [{
        name: 'stub-vite-glob',
        setup(b) {
          b.onResolve({ filter: /^\.\.\/app\/samples$/ }, args => ({ path: args.path, namespace: 'stub-samples' }));
          b.onLoad({ filter: /.*/, namespace: 'stub-samples' }, () => ({
            contents: 'export const ROBOT_SAMPLES = []; export const robotSampleFile = async () => null;',
          }));
        },
      }],
    });
    const mod = await import(pathToFileURL(outfile).href);
    return mod.render as (props: unknown) => string;
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
})();

function topBarMarkup(name: string, dirty: boolean) {
  return renderStudioTopBar({
    file: { name, dirty, rename() {}, newPart() {}, async open() {}, save() {}, async insertPart() {} },
    workspace: {
      rendering: false, drawing: false, sketchButton: null, requestMode() {}, requestSketch() {},
      finishSketch() {}, finishBlocked: false, focus: { remember() {}, take: () => null, dialog: null },
    },
    history: { undo: { text: 'Undo', disabled: true }, redo: { text: 'Redo', disabled: true }, replay() {} },
    panels: {
      chat: { open: false, toggle() {} }, library: { open: false, toggle() {} },
      parameters: { open: false, toggle() {} }, versions: { open: false, toggle() {} },
    },
    template: { doc: emptyDoc(), onTemplate() {}, onNotice() {} },
    exchange: { stl() {}, async threeMf() {}, async step() {} },
  });
}

test('showSaveFilePicker cancelled (AbortError) returns cancelled, keeps dirty true, preserves recovery, and avoids download fallback', async () => {
  const doc = boxDoc();
  await withSaveEnv(async () => {
    throw Object.assign(new Error('The user aborted a request.'), { name: 'AbortError' });
  }, async env => {
    assert.equal(writeRecovery('box-32-32-16', doc), 'ok');
    const harness = createHookHarness(doc, 'box-32-32-16');

    const saved = await harness.api.save();
    assert.equal(saved, false);
    assert.equal(env.pickerCalls.length, 1);
    assert.equal(env.downloads.length, 0, 'AbortError must not trigger <a download> fallback');

    const state = harness.getState();
    assert.equal(state.dirty, true);
    assert.equal(state.unconfirmedCalls, 1);
    assert.deepEqual(state.notices, []);
    assert.deepEqual(readRecovery()?.doc, doc);
    assert.equal(readRecovery()?.fileName, 'box-32-32-16');

    const html = topBarMarkup(state.fileName, state.dirty);
    assert.match(html, /class="dot" role="status" aria-label="Unsaved changes"/);
  });
});

test('showSaveFilePicker accepted clears dirty ONLY after writable.close() resolves and writes exact .bcad round-trip bytes', async () => {
  const doc = boxDoc();
  const closeGate = deferred();
  const writes: Uint8Array[] = [];
  let closed = false;

  await withSaveEnv(async () => ({
    async createWritable() {
      return {
        async write(data: unknown) {
          if (!(data instanceof Uint8Array)) throw new Error('expected Uint8Array payload');
          writes.push(data.slice());
        },
        async close() {
          await closeGate.promise;
          closed = true;
        },
        async abort() {
          assert.fail('abort must not be called when close succeeds');
        },
      };
    },
  }), async env => {
    assert.equal(writeRecovery('box-32-32-16', doc), 'ok');
    const harness = createHookHarness(doc, 'box-32-32-16');

    const pending = Promise.resolve(harness.api.save());
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(closed, false);
    assert.equal(harness.getState().dirty, true, 'dirty must stay true before writable.close() settles');
    assert.ok(readRecovery(), 'recovery must stay intact before writable.close() settles');

    closeGate.resolve();
    const saved = await pending;
    assert.equal(saved, true);
    assert.equal(closed, true);
    assert.equal(env.downloads.length, 0);
    assert.equal(writes.length, 1);

    const decoded = await readStudioFileWithCache(writes[0]);
    assert.ok('doc' in decoded);
    assert.deepEqual(decoded.doc, doc);
    assert.deepEqual(writes[0], encodeStudioFile(doc));

    const state = harness.getState();
    assert.equal(state.dirty, false);
    assert.equal(readRecovery(), null, 'recovery clears after confirmed save');
    assert.deepEqual(state.notices, []);

    const html = topBarMarkup(state.fileName, state.dirty);
    assert.doesNotMatch(html, /Unsaved changes/);
    assert.doesNotMatch(html, /class="dot"/);
  });
});

test('fallback <a download> when showSaveFilePicker is unavailable returns unconfirmed, triggers download, and keeps dirty and recovery intact', async () => {
  const doc = boxDoc();
  await withSaveEnv(undefined, async env => {
    assert.equal(writeRecovery('safari-fallback', doc), 'ok');
    const harness = createHookHarness(doc, 'safari-fallback');

    const saved = await harness.api.save();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(saved, false);
    assert.equal(env.downloads.length, 1);
    assert.equal(env.downloads[0].name, 'safari-fallback.bcad');
    assert.deepEqual(env.downloads[0].bytes, encodeStudioFile(doc));

    const state = harness.getState();
    assert.equal(state.dirty, true, 'unconfirmed <a download> must never clear dirty');
    assert.equal(state.unconfirmedCalls, 1);
    assert.deepEqual(readRecovery()?.doc, doc);

    const outcome = await saveBytes(encodeStudioFile(doc), 'direct.bcad', 'application/json');
    assert.equal(outcome, 'unconfirmed');
  });
});

test('SecurityError and NotAllowedError on showSaveFilePicker fall back cleanly to unconfirmed download without marking clean', async () => {
  const doc = boxDoc();
  for (const errorName of ['SecurityError', 'NotAllowedError'] as const) {
    await withSaveEnv(async () => {
      throw Object.assign(new Error(`Blocked (${errorName})`), { name: errorName });
    }, async env => {
      assert.equal(writeRecovery(`fallback-${errorName}`, doc), 'ok');
      const harness = createHookHarness(doc, `fallback-${errorName}`);

      const saved = await harness.api.save();
      await new Promise(resolve => setTimeout(resolve, 0));
      assert.equal(saved, false);
      assert.equal(env.pickerCalls.length, 1);
      assert.equal(env.downloads.length, 1);
      assert.equal(env.downloads[0].name, `fallback-${errorName}.bcad`);
      assert.equal(harness.getState().dirty, true);
      assert.equal(harness.getState().unconfirmedCalls, 1);
      assert.ok(readRecovery(), `${errorName} fallback must preserve recovery`);
    });
  }
});

test('writable failure aborts swap file, keeps dirty true, preserves recovery, and reports error without download fallback', async () => {
  const doc = boxDoc();
  let aborted = 0;
  await withSaveEnv(async () => ({
    async createWritable() {
      return {
        async write() { throw new Error('Disk full'); },
        async close() { assert.fail('close must not run after write failure'); },
        async abort() { aborted++; },
      };
    },
  }), async env => {
    assert.equal(writeRecovery('disk-full', doc), 'ok');
    const harness = createHookHarness(doc, 'disk-full');

    const saved = await harness.api.save();
    assert.equal(saved, false);
    assert.equal(aborted, 1);
    assert.equal(env.downloads.length, 0);
    assert.equal(harness.getState().dirty, true);
    assert.ok(readRecovery());
    assert.equal(harness.getState().notices.at(-1)?.title, 'Could not save');
    assert.match(harness.getState().notices.at(-1)?.hint ?? '', /Disk full/);
  });
});

test('round-trip guard (#1218) rejects corrupted document before opening Save picker and keeps dirty + recovery intact', async () => {
  const bad: StudioDoc = {
    ...starterDoc(),
    nodes: [...starterDoc().nodes, { kind: 'corrupted-node-kind' } as never],
  };
  await withSaveEnv(async () => {
    assert.fail('showSaveFilePicker must not open when round-trip validation fails');
  }, async env => {
    const valid = boxDoc();
    assert.equal(writeRecovery('corrupt-check', valid), 'ok');
    const harness = createHookHarness(bad, 'corrupt-check');

    await assert.rejects(() => saveDocumentFile(bad, 'corrupt-check.bcad'), /round-trip read validation failed/i);
    const saved = await harness.api.save();
    assert.equal(saved, false);
    assert.equal(env.pickerCalls.length, 0);
    assert.equal(env.downloads.length, 0);
    assert.equal(harness.getState().dirty, true);
    assert.deepEqual(readRecovery()?.doc, valid);
    assert.equal(harness.getState().notices.at(-1)?.title, 'Could not save');
  });
});

test('late async Save completion does not clear dirty or recovery if the document or file name changed mid-dialog', async () => {
  const first = boxDoc();
  const second = { ...first, parameters: { W: 40 } };
  const closeGate = deferred();

  await withSaveEnv(async () => ({
    async createWritable() {
      return {
        async write() {},
        async close() { await closeGate.promise; },
        async abort() {},
      };
    },
  }), async () => {
    assert.equal(writeRecovery('first-name', first), 'ok');
    const harness = createHookHarness(first, 'first-name');
    const pending = Promise.resolve(harness.api.save());
    await Promise.resolve();

    // User edits/replaces document while Save dialog is settling.
    harness.mutateDoc(second, 'second-name');
    assert.equal(writeRecovery('second-name', second), 'ok');
    closeGate.resolve();

    assert.equal(await pending, false);
    assert.equal(harness.getState().dirty, true, 'stale Save completion must not clear newer document dirty state');
    assert.equal(readRecovery()?.fileName, 'second-name');
  });
});

test('StudioTopBar keeps File name label isolated from Unsaved changes indicator and syncs dot with dirty flag', () => {
  const dirtyHtml = topBarMarkup('box-32-32-16', true);
  assert.match(dirtyHtml, /<div class="doc-tab"><label class="doc-tab-label"><span class="sr">File name<\/span><input[^>]*value="box-32-32-16"[^>]*\/><\/label><span class="dot" role="status" aria-label="Unsaved changes"><\/span><\/div>/);

  const cleanHtml = topBarMarkup('box-32-32-16', false);
  assert.match(cleanHtml, /<div class="doc-tab"><label class="doc-tab-label"><span class="sr">File name<\/span><input[^>]*value="box-32-32-16"[^>]*\/><\/label><\/div>/);
  assert.doesNotMatch(cleanHtml, /Unsaved changes/);
  assert.doesNotMatch(cleanHtml, /class="dot"/);
});
