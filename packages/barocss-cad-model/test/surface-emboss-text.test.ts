import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { part, fontFromBytes, type FontSource } from '../src/api';
import { commandById, type Ctx } from '../src/app/commands';
import { surfaceEmbossEditCommand } from '../src/app/surfaceEmbossCommand';
import { starterDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';

const fontFile = resolve(import.meta.dirname, '../../../apps/cad-studio/test/fixtures/fonts/abeezee/ABeeZee-Regular.ttf');
async function loadFont(): Promise<FontSource> {
  return fontFromBytes(new Uint8Array(readFileSync(fontFile)), { filename: 'ABeeZee-Regular.ttf', license: 'OFL-1.1' });
}

test('Surface emboss supports conformal Text mode without a sketch and allows History text edits', async () => {
  const doc = part().box({ w: 40, d: 30, h: 10 }).doc;
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok);
  const top = ev.bodies[0].mesh.faces.findIndex(f => f.name === 'n1.top');
  assert.ok(top >= 0);

  // Also verify with a SubD box created via command (zero sketches in the document!)
  const subdCmd = commandById('subd-box')!;
  const emptyCtx: Ctx = { doc: { ...doc, nodes: [], outputs: {}, nextId: 0 }, bodies: [], selection: { bodies: [], faces: [], edges: [] }, direct: [] };
  const sphereDoc = subdCmd.build!(emptyCtx, subdCmd.defaults!(emptyCtx));
  const sphereEv = evaluateDoc(sphereDoc, 1);
  assert.ok(sphereEv.ok);
  const sphereCtx: Ctx = {
    doc: sphereDoc,
    bodies: sphereEv.bodies,
    selection: { bodies: [], faces: [{ body: 0, face: 0 }], edges: [] },
    direct: [],
  };
  const cmd = commandById('surface-emboss')!;
  assert.equal(cmd.available(sphereCtx).ok, true, 'surface-emboss should be available on a face with no sketch');
  const sphereDefaults = cmd.defaults!(sphereCtx);
  assert.equal(sphereDefaults.source, 'text', 'should default to text mode when no sketch exists');

  const ctx: Ctx = {
    doc,
    bodies: ev.bodies,
    selection: { bodies: [], faces: [{ body: 0, face: top }], edges: [] },
    direct: [],
  };
  const font = await loadFont();
  const built = cmd.build!(ctx, {
    ...cmd.defaults!(ctx),
    source: 'text',
    text: 'HI',
    font: JSON.stringify(font),
    size: 8,
    textX: 8,
    textY: 10,
    depth: 1.5,
    mode: 'emboss',
  });
  const node = built.nodes[built.nodes.length - 1];
  assert.equal(node.kind, 'surface-emboss');
  assert.equal(node.sketch, undefined);
  assert.equal(node.text?.text, 'HI');
  assert.equal(node.text?.size, 8);
  assert.deepEqual(node.text?.at, [8, 10]);

  const builtEval = evaluateDoc(built, 2);
  assert.ok(builtEval.ok, builtEval.ok ? '' : builtEval.error.detail);

  const edit = surfaceEmbossEditCommand(built.nodes.length - 1, node);
  const edited = edit.build!(
    { doc: built, bodies: builtEval.bodies, selection: { bodies: [], faces: [], edges: [] }, direct: [] },
    { ...edit.defaults!(ctx), text: 'OK', size: 6, depth: 2 },
  );
  const editedNode = edited.nodes[edited.nodes.length - 1];
  assert.equal(editedNode.kind, 'surface-emboss');
  assert.equal(editedNode.text?.text, 'OK');
  assert.equal(editedNode.text?.size, 6);
  assert.equal(editedNode.depth, 2);
});

test('#2259 surface-emboss defaults to Text (BAROCSS) on face-only pick even when consumed sketches exist, and Sketch when a sketch is selected', () => {
  const doc = starterDoc();
  const ev = evaluateDoc(doc, doc.nodes.length - 1);
  assert.ok(ev.ok, ev.ok ? '' : ev.message);
  const cmd = commandById('surface-emboss')!;

  const faceOnlyCtx: Ctx = { doc, bodies: ev.bodies, selection: { faces: [{ body: 0, face: 0 }], edges: [], bodies: [] } };
  const faceOnlyDefs = cmd.defaults!(faceOnlyCtx);
  assert.equal(faceOnlyDefs.source, 'text');
  assert.equal(faceOnlyDefs.text, 'BAROCSS');

  const faceAndSketchCtx: Ctx = { doc, bodies: ev.bodies, selection: { faces: [{ body: 0, face: 0 }], edges: [], bodies: [], sketches: [0] } };
  assert.equal(cmd.defaults!(faceAndSketchCtx).source, 'sketch');
});

test('#2293 surface-emboss auto-places default Text inside Bracket-01 top face and vertical side faces with 3D Origin puck handle', async () => {
  const font = await loadFont();
  const cmd = commandById('surface-emboss')!;

  // 1) Bracket-01 top face (n1.top with central Ø8 hole): default placement must succeed with zero SURFACE_EMBOSS_MISS!
  const bracket = starterDoc();
  const bEv = evaluateDoc(bracket, bracket.nodes.length - 1);
  assert.ok(bEv.ok, bEv.ok ? '' : bEv.error.detail);
  const topIdx = bEv.bodies[0].mesh.faces.findIndex(f => f.name === 'n1.top');
  assert.ok(topIdx >= 0);

  const topCtx: Ctx = { doc: bracket, bodies: bEv.bodies, selection: { faces: [{ body: 0, face: topIdx }], edges: [], bodies: [] } };
  const topDefs = cmd.defaults!(topCtx);
  assert.equal(topDefs.source, 'text');
  assert.ok(Number(topDefs.textX) > 0 && Number(topDefs.textY) > 0, `expected interior origin, got (${topDefs.textX}, ${topDefs.textY})`);

  const handles = cmd.handles!(topCtx, topDefs);
  assert.deepEqual(handles.map(h => h.key), ['depth', 'textX']);
  assert.equal(handles[1].pair?.key, 'textY');

  const builtTop = cmd.build!(topCtx, { ...topDefs, font: JSON.stringify(font) });
  const evalTop = evaluateDoc(builtTop, builtTop.nodes.length - 1);
  assert.ok(evalTop.ok, evalTop.ok ? '' : evalTop.error.detail);
  assert.ok(evalTop.bodies[0].volume > bEv.bodies[0].volume, 'expected embossed BAROCSS volume to exceed base Bracket-01 volume');

  // 2) Vertical side face on a box: auto-orients text plane and succeeds with default values
  const boxDoc = part().box({ w: 60, d: 30, h: 16 }).doc;
  const boxEv = evaluateDoc(boxDoc, boxDoc.nodes.length - 1);
  assert.ok(boxEv.ok);
  const sideIdx = boxEv.bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && Math.abs(f.normal[1]) > 0.9);
  assert.ok(sideIdx >= 0);
  const sideCtx: Ctx = { doc: boxDoc, bodies: boxEv.bodies, selection: { faces: [{ body: 0, face: sideIdx }], edges: [], bodies: [] } };
  const sideDefs = cmd.defaults!(sideCtx);
  const builtSide = cmd.build!(sideCtx, { ...sideDefs, font: JSON.stringify(font) });
  const evalSide = evaluateDoc(builtSide, builtSide.nodes.length - 1);
  assert.ok(evalSide.ok, evalSide.ok ? '' : evalSide.error.detail);
  assert.ok(evalSide.bodies[0].volume > boxEv.bodies[0].volume);
});
