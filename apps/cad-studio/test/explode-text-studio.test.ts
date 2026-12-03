import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { commands, type Ctx } from '@barocss/cad-model/app';
import { emptyDoc, pinBlobs } from '@barocss/cad-model/doc';
import {
  createSketchTextShape,
  explodeSketchDraftText,
  textShapePreviewOutlines,
  xyPlane,
  type SketchState,
} from '@barocss/cad-model/sketch';
import { FontUpload } from '../src/app/fontUpload';
import { TOOLS, switchTool } from '../src/app/sketchControls';
import { createDraftHistory, draftHistoryState, restoreDraftHistory } from '../src/sketch/draftHistory';
import { commandIconName } from '../src/ui/commandIcons';
import { paletteList } from '../src/ui/paletteList';
import { sketchStatus } from '../src/ui/sketchSettledStatus';

const FONT_PATH = resolve(import.meta.dirname, 'fixtures/fonts/abeezee/ABeeZee-Regular.ttf');

async function loadTestFont() {
  const bytes = new Uint8Array(readFileSync(FONT_PATH));
  const session = {};
  const uploader = new FontUpload();
  const font = await uploader.load(session, {
    name: 'ABeeZee-Regular.ttf',
    size: bytes.byteLength,
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  });
  assert.ok(font, 'fixture font loaded');
  return { font, release: () => uploader.sync(null) };
}

test('Studio registers Text sketch tool, icon aliases, palette availability, and status feedback', async t => {
  const textTool = TOOLS.find(item => item.tool === 'text');
  assert.ok(textTool, 'TOOLS includes text');
  assert.equal(textTool.key, 'G');
  assert.equal(textTool.label, 'Text');
  assert.equal(textTool.icon, 'cad-sk-text');
  assert.equal(commandIconName('explode-text', 'missing'), 'cad-explode-text');

  const { font, release } = await loadTestFont();
  t.after(release);

  const textShape = createSketchTextShape({ text: 'AB8O', font, size: 12, at: [2, 4] });
  const status = sketchStatus(textShape, null, 'text');
  assert.equal(status.warn, false);
  assert.match(status.text, /AB8O/);

  const ctx: Ctx = { doc: emptyDoc(), bodies: [], selection: { faces: [], edges: [], bodies: [] } };
  const withTextRows = paletteList('explode', ctx, commands, { hasGeometry: true, hasText: true });
  const explodeWithText = withTextRows.find(row => row.c.id === 'explode-text');
  assert.ok(explodeWithText);
  assert.equal(explodeWithText.a.ok, true);

  const withoutTextRows = paletteList('explode', ctx, commands, { hasGeometry: true, hasText: false });
  const explodeWithoutText = withoutTextRows.find(row => row.c.id === 'explode-text');
  assert.ok(explodeWithoutText);
  assert.equal(explodeWithoutText.a.ok, false);

  const draft: SketchState = { tool: 'text', shape: textShape, done: [], plane: xyPlane() };
  const switched = switchTool(draft, 'select');
  assert.equal(switched.shape, null);
  assert.equal(switched.done?.length, 1);
  assert.equal(switched.done?.[0].kind, 'text');
});

test('Studio DraftHistory restores sketch text entity from exploded curves in a single undo step', async t => {
  const { font, release } = await loadTestFont();
  t.after(release);

  const doc = emptyDoc();
  const textShape = createSketchTextShape({ text: 'AB8O', font, size: 12, at: [0, 0] });
  const before: SketchState = { tool: 'text', shape: textShape, done: [], plane: xyPlane() };
  const exploded = explodeSketchDraftText(before);
  assert.ok(!('error' in exploded));
  assert.equal(exploded.explodedCount, 1);
  assert.ok(exploded.shapes.length >= 8);

  const after: SketchState = { ...exploded.state, tool: 'select', picked: [], editDim: null };
  const history = createDraftHistory();
  history.push(draftHistoryState(doc, before), draftHistoryState(doc, after));

  const undoTarget = history.undo(draftHistoryState(doc, after));
  assert.ok(undoTarget);
  const undone = restoreDraftHistory(after, undoTarget);
  assert.equal(undone.shape?.kind, 'text');
  assert.equal(undone.done?.length ?? 0, 0);

  const redoTarget = history.redo(draftHistoryState(doc, undone));
  assert.ok(redoTarget);
  const redone = restoreDraftHistory(undone, redoTarget);
  assert.equal(redone.shape?.kind, 'polygon');
  assert.equal(redone.done?.length, exploded.shapes.length - 1);
});

test('Studio DraftHistory and preview treat Korean NFD identically to NFC and restore original NFD text on one-step undo', async t => {
  const bytes = new Uint8Array(readFileSync(resolve(import.meta.dirname, 'fixtures/fonts/nanum-gothic/NanumGothic-Regular.ttf')));
  const uploader = new FontUpload();
  const font = await uploader.load({}, {
    name: 'NanumGothic-Regular.ttf',
    size: bytes.byteLength,
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  });
  assert.ok(font, 'Nanum Gothic fixture loaded');
  t.after(() => uploader.sync(null));

  const nfc = '한글';
  const nfd = nfc.normalize('NFD');
  const nfcShape = createSketchTextShape({ text: nfc, font, size: 14, at: [8, 12], tolerance: 0.02 });
  const nfdShape = createSketchTextShape({ text: nfd, font, size: 14, at: [8, 12], tolerance: 0.02 });
  assert.deepEqual(textShapePreviewOutlines(nfdShape), textShapePreviewOutlines(nfcShape));

  const doc = emptyDoc();
  const nfcExploded = explodeSketchDraftText({ tool: 'text', shape: nfcShape, done: [], plane: xyPlane() });
  const beforeNfd: SketchState = { tool: 'text', shape: nfdShape, done: [], plane: xyPlane() };
  const nfdExploded = explodeSketchDraftText(beforeNfd);
  assert.ok(!('error' in nfcExploded) && !('error' in nfdExploded));
  assert.deepEqual(nfdExploded.shapes, nfcExploded.shapes);
  assert.deepEqual(nfdExploded.cubicCurves, nfcExploded.cubicCurves);

  const afterNfd: SketchState = { ...nfdExploded.state, tool: 'select', picked: [], editDim: null };
  const history = createDraftHistory();
  history.push(draftHistoryState(doc, beforeNfd), draftHistoryState(doc, afterNfd));
  const undoTarget = history.undo(draftHistoryState(doc, afterNfd));
  assert.ok(undoTarget);
  const undone = restoreDraftHistory(afterNfd, undoTarget);
  assert.equal(undone.shape?.kind, 'text');
  if (undone.shape?.kind === 'text') {
    assert.equal(undone.shape.text, nfd);
  }
});
