import assert from 'node:assert/strict';
import test from 'node:test';
import { commandById, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { featureLabel } from '../src/doc/labels';
import { emptyDoc } from '../src/doc/types';
import { evaluateDoc } from '../src/engine/evaluate';
import { parseCoreModelNode } from '../src/schema/nodes';

const EMPTY_SELECTION = { faces: [], edges: [], bodies: [] };

test('Sheet -> Bend -> Lofted Flange builds parametric square-to-round transition with 3D handles & live Inspector (#2707)', () => {
  const cmd = commandById('sheet-lofted-flange');
  assert.ok(cmd && cmd.build, 'sheet-lofted-flange command registered');

  const ctx: Ctx = { doc: emptyDoc(), bodies: [], selection: EMPTY_SELECTION };
  assert.equal(cmd.available(ctx).ok, true);
  const defaults = cmd.defaults(ctx);
  assert.equal(defaults.shape, 'square-to-round');
  assert.equal(defaults.forming, 'bent');

  const handles = cmd.handles?.(ctx, defaults) ?? [];
  assert.equal(handles.length, 3);
  assert.deepEqual(handles.map(h => h.key), ['height', 'baseW', 'topD']);

  const doc1 = cmd.build(ctx, { ...defaults, baseW: 60, baseD: 60, topD: 36, height: 45, t: 1.5, seamGap: 1.0 });
  const lfIdx = doc1.nodes.length - 1;
  const lfNode = doc1.nodes[lfIdx];
  assert.equal(lfNode.kind, 'sheet-lofted-flange');
  assert.doesNotThrow(() => parseCoreModelNode(lfNode));
  assert.equal(featureLabel(lfNode, lfIdx, doc1.nodes), 'Lofted Flange T1.5 · Bent');

  const ev1 = evaluateDoc(doc1, 0);
  assert.equal(ev1.ok, true, ev1.ok ? '' : JSON.stringify(ev1.error));
  if (!ev1.ok) return;
  assert.equal(ev1.bodies.length, 1);
  assert.equal(ev1.bodies[0].sheet?.thickness, 1.5);
  assert.ok(ev1.bodies[0].mesh.faces.length >= 48, 'expected faceted transition faces');

  // Live Inspector edit: switch to formed + closed seam (seamGap = 0)
  const fields = editFields(doc1.nodes, lfIdx);
  const formingField = fields.find(f => f.key === 'forming');
  const seamField = fields.find(f => f.key === 'seamGap');
  assert.ok(formingField && formingField.kind === 'choice', 'forming choice field present');
  assert.ok(seamField && seamField.kind === 'number', 'seamGap number field present');

  const nodes2 = formingField.set(doc1.nodes, 'formed');
  const nodes3 = seamField.set(nodes2, 0);
  const doc2 = { ...doc1, nodes: nodes3 };
  assert.equal(featureLabel(doc2.nodes[lfIdx], lfIdx, doc2.nodes), 'Lofted Flange T1.5 · Formed');
  const ev2 = evaluateDoc(doc2, 0);
  assert.equal(ev2.ok, true, ev2.ok ? '' : JSON.stringify(ev2.error));
});
