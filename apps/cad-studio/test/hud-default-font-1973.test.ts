import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { commandById, type Ctx, type Values } from '@barocss/cad-model/app';
import { emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/doc';
import { part } from '@barocss/cad-model/api';
import { evaluateDoc } from '@barocss/cad-model/engine';
import { FontUpload, type FontFile } from '../src/app/fontUpload.ts';
import {
  attachCommandDefaultFont,
  DEFAULT_HUD_TEXT,
  DEFAULT_SKETCH_FONT_NAME,
} from '../src/app/defaultSketchFont.ts';
import { prepareStudioFeatureCommand } from '../src/app/useStudioCommandEntry.ts';
import { createValueStore } from '../src/state/valueStore.ts';
import type { Active } from '../src/app/commandState.ts';
import { Hud } from '../src/ui/Hud.tsx';

function bundledFontFile(): FontFile {
  const bytes = readFileSync(resolve(process.cwd(), 'public/fonts', DEFAULT_SKETCH_FONT_NAME));
  const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return {
    name: DEFAULT_SKETCH_FONT_NAME,
    size: arrayBuffer.byteLength,
    arrayBuffer: async () => arrayBuffer.slice(0),
  };
}

function topFaceCtx(): Ctx {
  const doc = part().box({ w: 40, d: 30, h: 10 }).doc;
  const res = evaluateDoc(doc, 1);
  assert.ok(res.ok);
  const top = res.bodies[0].mesh.faces.findIndex(f => f.name === 'n1.top');
  assert.ok(top >= 0);
  return { doc, bodies: res.bodies, selection: { faces: [{ body: 0, face: top }], edges: [], bodies: [] } };
}

test('attachCommandDefaultFont auto-loads default font for text and text-relief without flashing refusal', async () => {
  const activeStore = createValueStore<Active | null>(null);
  const uploader = new FontUpload();
  let releaseLoad!: () => void;
  const gate = new Promise<void>(r => { releaseLoad = r; });
  let loadCalls = 0;
  const detach = attachCommandDefaultFont(activeStore, uploader, async (u, session) => {
    loadCalls++;
    await gate;
    const source = await u.load(session, bundledFontFile());
    return source ? { status: 'loaded', source } : { status: 'superseded' };
  });

  const cmd = commandById('text-relief')!;
  const ctx = topFaceCtx();
  const initialValues: Values = { ...cmd.defaults!(ctx), text: DEFAULT_HUD_TEXT };
  activeStore.set({ cmd, ctx, values: initialValues, preview: 'busy' });

  // Synchronously marked busy so preview queue does not flash "Font file is empty."
  const during = activeStore.get()!;
  assert.equal(during.upload, 'busy');
  assert.equal(during.preview, 'busy');
  assert.equal(during.error, undefined);
  assert.equal(loadCalls, 1);

  // User types a new text string while font is still loading — must be preserved!
  activeStore.set(a => a ? { ...a, values: { ...a.values, text: 'LOGO' } } : a);

  releaseLoad();
  for (let i = 0; i < 20 && activeStore.get()!.upload === 'busy'; i++) {
    await new Promise(r => setTimeout(r, 5));
  }

  const after = activeStore.get()!;
  assert.equal(after.upload, undefined);
  assert.equal(after.values.text, 'LOGO');
  assert.ok(typeof after.values.font === 'string' && after.values.font.includes(DEFAULT_SKETCH_FONT_NAME));
  const candidate = cmd.build!(ctx, after.values);
  assert.equal(candidate.nodes.at(-1)?.kind, 'text-relief');

  // If a subsequent manual upload fails (upload: 'error'), auto-load must NOT re-trigger for the same ctx.
  activeStore.set(a => a ? { ...a, values: { ...a.values, font: '' }, upload: 'error', preview: 'error' } : a);
  assert.equal(loadCalls, 1);
  assert.equal(activeStore.get()!.upload, 'error');

  detach();
});

test('attachCommandDefaultFont reuses an already-loaded document font synchronously', async () => {
  const uploader = new FontUpload();
  const token = {};
  const loaded = await uploader.load(token, bundledFontFile());
  assert.ok(loaded);

  const doc: StudioDoc = withNode(emptyDoc(), {
    kind: 'text',
    text: 'HI',
    font: loaded,
    size: 10,
    height: 2,
    tolerance: 0.01,
    tracking: 0,
  });
  const cmd = commandById('text')!;
  const ctx: Ctx = { doc, bodies: [], selection: { faces: [], edges: [], bodies: [] } };
  const activeStore = createValueStore<Active | null>(null);
  let loadCalls = 0;
  const detach = attachCommandDefaultFont(activeStore, uploader, async () => {
    loadCalls++;
    return { status: 'unavailable' };
  });

  activeStore.set({ cmd, ctx, values: { ...cmd.defaults!(ctx), text: DEFAULT_HUD_TEXT }, preview: 'busy' });
  const after = activeStore.get()!;
  assert.equal(loadCalls, 0);
  assert.equal(after.upload, undefined);
  assert.equal(after.values.font, JSON.stringify(loaded));

  detach();
});

test('attachCommandDefaultFont gracefully clears upload busy when font asset is unavailable', async () => {
  const activeStore = createValueStore<Active | null>(null);
  const uploader = new FontUpload();
  const detach = attachCommandDefaultFont(activeStore, uploader, async () => ({ status: 'unavailable' }));

  const cmd = commandById('text')!;
  const ctx: Ctx = { doc: emptyDoc(), bodies: [], selection: { faces: [], edges: [], bodies: [] } };
  const initialValues = { ...cmd.defaults!(ctx), text: DEFAULT_HUD_TEXT };
  activeStore.set({ cmd, ctx, values: initialValues, preview: 'busy' });
  const duringValues = activeStore.get()!.values;
  assert.equal(activeStore.get()!.upload, 'busy');

  await new Promise(r => setTimeout(r, 0));
  const after = activeStore.get()!;
  assert.equal(after.upload, undefined);
  // Fresh values object reference ensures useCommandPreview re-evaluates cleanly instead of staying stuck on busy.
  assert.notEqual(after.values, duringValues);

  detach();
});

test('prepareStudioFeatureCommand seeds starter text CAD for text and text-relief creation only', () => {
  const ctx = topFaceCtx();
  const makeEntry = (cmdId: string, initial?: Values) => prepareStudioFeatureCommand({
    launch: {
      command: commandById(cmdId)!,
      ctx,
      doc: ctx.doc,
      shownDoc: ctx.doc,
      selection: ctx.selection,
      cutSource: null,
      hasDirectSelection: false,
      nativePlaneReady: false,
      snapStep: 1,
    },
    evaluated: ctx.doc,
    viewport: { current: null },
    initial,
    rememberOpener: () => {},
    family: null,
    prepareFillet: () => {},
    join: { available: false, captureOwner: () => () => false, readScope: () => null },
  });

  assert.equal(makeEntry('text').values.text, DEFAULT_HUD_TEXT);
  assert.equal(makeEntry('text-relief').values.text, DEFAULT_HUD_TEXT);
  assert.equal(makeEntry('text', { text: 'CUSTOM' }).values.text, 'CUSTOM');
});

test('Hud renders Loading font… while auto-loading and filename once prepared', async () => {
  const cmd = commandById('text')!;
  const ctx: Ctx = { doc: emptyDoc(), bodies: [], selection: { faces: [], edges: [], bodies: [] } };
  const store = createValueStore<Active | null>({
    cmd,
    ctx,
    values: { ...cmd.defaults!(ctx), text: DEFAULT_HUD_TEXT },
    preview: 'busy',
    upload: 'busy',
  });
  const baseProps = {
    store,
    onChange: () => {},
    onApply: () => {},
    onCancel: () => {},
    onFile: () => {},
    onFilletType: () => {},
    onRadiusMode: () => {},
    onHoleOptions: () => false,
    onBoxPreset: () => false,
  };
  const loadingHtml = renderToStaticMarkup(createElement(Hud, baseProps));
  assert.match(loadingHtml, /Loading font…/);
  assert.doesNotMatch(loadingHtml, /No file prepared/);

  const uploader = new FontUpload();
  const loaded = await uploader.load(ctx, bundledFontFile());
  assert.ok(loaded);
  store.set({
    cmd,
    ctx,
    values: { ...cmd.defaults!(ctx), text: DEFAULT_HUD_TEXT, font: JSON.stringify(loaded) },
    preview: 'ok',
  });
  const readyHtml = renderToStaticMarkup(createElement(Hud, baseProps));
  assert.match(readyHtml, /ABeeZee-Regular\.ttf/);
});
