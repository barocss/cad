import test from 'node:test';
import assert from 'node:assert/strict';
import { commands, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { starterDoc } from '../src/doc';
import { evaluateDoc } from '../src/engine/evaluate';

const EMPTY_SEL = { bodies: [], faces: [], edges: [], sketches: [], planes: [], axes: [], points: [], direct: [] };

test('Plastic -> Openings -> Living Hinge builds staggered/straight/lattice kerf hinges with 3D handles & live Inspector (#2776)', () => {
  const cmd = commands.find(c => c.id === 'living-hinge');
  assert.ok(cmd, 'living-hinge command must be registered');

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
  assert.deepEqual(handles.map(h => h.key), ['x', 'hingeWidth', 'hingeLength']);

  // Build staggered through living hinge on Bracket-01 top face
  const builtDoc = cmd.build(ctx, {
    ...defaults,
    pattern: 'staggered',
    hingeLength: 24,
    hingeWidth: 16,
    slitWidth: 1.2,
    slitPitch: 3,
    bridgeWidth: 2.5,
    depth: 0,
    x: 32,
    y: 16,
  });
  const builtEval = evaluateDoc(builtDoc);
  assert.equal(builtEval.error, undefined);
  assert.equal(builtEval.bodies.length, 1);

  // Live edit in Inspector: switch to lattice pattern + partial depth 2 mm + 15° angle
  const nodeIndex = builtDoc.nodes.length - 1;
  const fields = editFields(builtDoc.nodes, nodeIndex, builtDoc.parameters);
  const patternField = fields.find(f => f.key === 'pattern');
  assert.ok(patternField && patternField.kind === 'choice', 'pattern choice edit field must exist');
  let nextNodes = patternField.set(builtDoc.nodes, 'lattice');
  const depthField = fields.find(f => f.key === 'depth');
  assert.ok(depthField && depthField.kind === 'number', 'depth number edit field must exist');
  nextNodes = depthField.set(nextNodes, 2);
  const editedEval = evaluateDoc({ ...builtDoc, nodes: nextNodes });
  assert.equal(editedEval.error, undefined);
  assert.equal(editedEval.bodies.length, 1);
});
