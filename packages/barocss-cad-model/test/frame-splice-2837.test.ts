import assert from 'node:assert/strict';
import test from 'node:test';
import { commands, editFields, type Ctx } from '../src/app';
import { withNode } from '../src/doc/graph';
import { emptyDoc } from '../src/doc/types';
import { featureLabel } from '../src/doc/labels';
import { evaluateDoc } from '../src/engine/evaluate';

function makeBeamDoc() {
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [-100, -25], max: [100, 25] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 50 });
  return doc;
}

function makeCtx(doc: ReturnType<typeof emptyDoc>): Ctx {
  const evaluated = evaluateDoc(doc);
  assert.equal(evaluated.error, undefined, evaluated.error?.message);
  const body = evaluated.bodies[0];
  assert.ok(body);
  const faceIdx = body.mesh.faces.findIndex(f => f.name.includes('top'));
  assert.ok(faceIdx >= 0);
  return {
    doc,
    bodies: evaluated.bodies,
    selection: {
      bodies: [],
      faces: [{ body: 0, face: faceIdx }],
      edges: [],
      vertices: [],
      sketches: [],
    },
  } as unknown as Ctx;
}

test('frame-splice command builds bolted splice plate with 3D handles and live Inspector edits (#2837)', () => {
  const cmd = commands.find(c => c.id === 'frame-splice');
  assert.ok(cmd, 'frame-splice command must be registered');

  const baseDoc = makeBeamDoc();
  const ctx = makeCtx(baseDoc);
  assert.equal(cmd.available(ctx).ok, true);

  const defaults = cmd.defaults!(ctx);
  assert.equal(defaults.thickness, 6);
  assert.equal(defaults.boltsPerSide, 2);
  assert.equal(defaults.boltRows, '2');

  const handles = cmd.handles!(ctx, defaults);
  assert.equal(handles.length, 4);
  assert.ok(handles.some(h => h.key === 'length'));
  assert.ok(handles.some(h => h.key === 'width'));
  assert.ok(handles.some(h => h.key === 'thickness'));

  const nextDoc = cmd.build(ctx, { ...defaults, length: 120, width: 44, boltDiameter: 8.4 });
  const evalSep = evaluateDoc(nextDoc);
  assert.equal(evalSep.error, undefined, evalSep.error?.message);
  assert.equal(evalSep.bodies.length, 2, 'separate bolted splice plate adds second body');

  const spliceIdx = nextDoc.nodes.length - 1;
  assert.equal(featureLabel(nextDoc.nodes[spliceIdx], spliceIdx, nextDoc.nodes), 'Splice plate 120 × 44 (8×Ø8.4)');

  // Edit via Inspector -> switch to 1 row, 3 bolts/side, length 140
  const fields = editFields(nextDoc.nodes, spliceIdx, undefined, nextDoc.parameters);
  let edited = fields.find(f => f.key === 'length')!.set(nextDoc.nodes, 140);
  edited = editFields(edited, spliceIdx, undefined, nextDoc.parameters).find(f => f.key === 'boltRows')!.set(edited, '1');
  edited = editFields(edited, spliceIdx, undefined, nextDoc.parameters).find(f => f.key === 'boltsPerSide')!.set(edited, 3);

  assert.equal(featureLabel(edited[spliceIdx], spliceIdx, edited), 'Splice plate 140 × 44 (6×Ø8.4)');
  const evalEdited = evaluateDoc({ ...nextDoc, nodes: edited });
  assert.equal(evalEdited.error, undefined, evalEdited.error?.message);
  assert.equal(evalEdited.bodies.length, 2);
});
