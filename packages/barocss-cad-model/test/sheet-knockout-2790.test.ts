import test from 'node:test';
import assert from 'node:assert/strict';
import { commands, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { emptyDoc, withNode } from '../src/doc';
import { evaluateDoc } from '../src/engine/evaluate';

const EMPTY_SEL = { bodies: [], faces: [], edges: [], sketches: [], planes: [], axes: [], points: [], direct: [] };

test('Sheet -> Form -> Knock-out builds single and dual concentric conduit knockouts with 3D handles & live Inspector (#2790)', () => {
  const cmd = commands.find(c => c.id === 'sheet-knockout');
  assert.ok(cmd, 'sheet-knockout command must be registered');

  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [-40, -30], max: [40, 30] });
  doc = withNode(doc, { kind: 'sheet-base', sketch: 0, thickness: 1.5, bendRadius: 2, kFactor: 0.4 });
  const baseEval = evaluateDoc(doc);
  assert.equal(baseEval.error, undefined);
  assert.equal(baseEval.bodies.length, 1);

  const topFaceIdx = baseEval.bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.99);
  assert.ok(topFaceIdx >= 0, 'sheet plate must have a +Z top skin face');

  const ctx: Ctx = {
    doc,
    bodies: baseEval.bodies,
    sketches: baseEval.sketches,
    selection: { ...EMPTY_SEL, faces: [{ body: 0, face: topFaceIdx }] },
    pick: [0, 0, 1.5],
  };

  assert.equal(cmd.available(ctx).ok, true);
  const defaults = cmd.defaults(ctx);
  // Regression (#2803): centered plate [-40..40, -30..30] must default to world-UV [0, 0] and place handles at (0, 0, 1.5) & (10, 0, 1.5).
  assert.equal(defaults.u, 0, 'centered plate default u must be 0');
  assert.equal(defaults.v, 0, 'centered plate default v must be 0');
  const defaultHandles = cmd.handles?.(ctx, defaults) ?? [];
  assert.deepEqual(defaultHandles.map(h => h.key), ['u', 'diameter']);
  assert.deepEqual(defaultHandles[0].at, [0, 0, 1.5]);
  assert.deepEqual(defaultHandles[1].at, [10, 0, 1.5]);
  assert.deepEqual((cmd.handles?.(ctx, { ...defaults, outerDiameter: 28 }) ?? []).map(h => h.key), ['u', 'diameter', 'outerDiameter']);

  // Build single M20 knockout
  const builtDoc = cmd.build(ctx, { ...defaults, diameter: 20, outerDiameter: 0, kerfWidth: 0.8, tabCount: 2, tabWidth: 2.5, u: 0, v: 0 });
  const builtEval = evaluateDoc(builtDoc);
  assert.equal(builtEval.error, undefined);
  assert.equal(builtEval.bodies.length, 1);

  // Live edit in Inspector: upgrade to dual concentric M20/M28 3-tab knockout
  const nodeIndex = builtDoc.nodes.length - 1;
  const fields = editFields(builtDoc.nodes, nodeIndex, builtDoc.parameters);
  const outerField = fields.find(f => f.key === 'outerDiameter');
  assert.ok(outerField && outerField.kind === 'number', 'outerDiameter edit field must exist');
  let nextNodes = outerField.set(builtDoc.nodes, 28);
  const tabField = fields.find(f => f.key === 'tabCount');
  assert.ok(tabField && tabField.kind === 'number', 'tabCount edit field must exist');
  nextNodes = tabField.set(nextNodes, 3);
  const editedEval = evaluateDoc({ ...builtDoc, nodes: nextNodes });
  assert.equal(editedEval.error, undefined);
  assert.equal(editedEval.bodies.length, 1);
});
