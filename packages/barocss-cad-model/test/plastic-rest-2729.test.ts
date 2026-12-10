import test from 'node:test';
import assert from 'node:assert/strict';
import { commands, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { starterDoc } from '../src/doc';
import { evaluateDoc } from '../src/engine/evaluate';

const EMPTY_SEL = { bodies: [], faces: [], edges: [], sketches: [], planes: [], axes: [], points: [], direct: [] };

test('Plastic -> Enclosure -> Rest builds raised, recessed, and stepped pads with 3D handles & live Inspector (#2729)', () => {
  const cmd = commands.find(c => c.id === 'plastic-rest');
  assert.ok(cmd, 'plastic-rest command must be registered');

  const doc = starterDoc();
  const baseEval = evaluateDoc(doc);
  assert.equal(baseEval.bodies.length, 1);
  const topFaceIdx = baseEval.bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.99);
  assert.ok(topFaceIdx >= 0, 'starter Bracket-01 must have a +Z top face');

  const ctx: Ctx = {
    doc,
    bodies: baseEval.bodies,
    sketches: baseEval.sketches,
    selection: { ...EMPTY_SEL, faces: [{ body: 0, face: topFaceIdx }] },
    pick: [32, 16, 8],
  };

  assert.equal(cmd.available(ctx).ok, true);
  const defaults = cmd.defaults(ctx);
  const handles = cmd.handles?.(ctx, defaults) ?? [];
  assert.ok(handles.length >= 4, `expected 4 handles (x/y, height, width, length), got ${handles.length}`);
  assert.deepEqual(handles.map(h => h.key), ['x', 'height', 'width', 'length']);

  // Build raised rest
  const raisedDoc = cmd.build(ctx, { ...defaults, mode: 'raised', shape: 'rectangle', width: 20, length: 14, height: 3.5, cornerRadius: 2, draft: 1.5, x: 16, y: 16 });
  const raisedEval = evaluateDoc(raisedDoc);
  assert.equal(raisedEval.error, undefined);
  assert.equal(raisedEval.bodies.length, 1);

  // Live edit in Inspector: switch to stepped PCB seat and re-evaluate
  const nodeIndex = raisedDoc.nodes.length - 1;
  const fields = editFields(raisedDoc.nodes, nodeIndex, raisedDoc.parameters);
  const modeField = fields.find(f => f.key === 'mode');
  assert.ok(modeField && modeField.kind === 'choice', 'mode choice edit field must exist');
  const steppedNodes = modeField.set(raisedDoc.nodes, 'stepped');
  const steppedDoc = { ...raisedDoc, nodes: steppedNodes };
  const steppedEval = evaluateDoc(steppedDoc);
  assert.equal(steppedEval.error, undefined);
  assert.equal(steppedEval.bodies.length, 1);

  // Also test recessed stadium pocket
  const recessedDoc = cmd.build(ctx, { ...defaults, mode: 'recessed', shape: 'stadium', width: 18, length: 10, height: 2.5, draft: 2, x: 16, y: 16 });
  const recessedEval = evaluateDoc(recessedDoc);
  assert.equal(recessedEval.error, undefined);
  assert.equal(recessedEval.bodies.length, 1);
});
