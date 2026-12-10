import assert from 'node:assert/strict';
import test from 'node:test';
import { commandById, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { withNode } from '../src/doc/graph';
import { featureLabel } from '../src/doc/labels';
import { emptyDoc } from '../src/doc/types';
import { evaluateDoc } from '../src/engine/evaluate';
import { parseCoreModelNode } from '../src/schema/nodes';

test('Sheet -> Form -> Bridge Lance builds U-bridge cable-tie loops with 3D handles & live Inspector (#2760)', () => {
  const cmd = commandById('sheet-bridge-lance');
  assert.ok(cmd && cmd.build, 'sheet-bridge-lance command must be registered');

  let doc0 = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [90, 60] });
  doc0 = withNode(doc0, { kind: 'sheet-base', sketch: 0, thickness: 1.5, bendRadius: 2, kFactor: 0.44 });
  const ev0 = evaluateDoc(doc0, 0);
  assert.equal(ev0.ok, true);
  if (!ev0.ok) return;
  const topIdx = ev0.bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.99);
  assert.ok(topIdx >= 0, 'sheet plate must have +Z top face');

  const ctx: Ctx = {
    doc: doc0,
    bodies: ev0.bodies,
    selection: { faces: [{ body: 0, face: topIdx }], edges: [], bodies: [] },
  };
  assert.equal(cmd.available(ctx).ok, true);
  const defaults = cmd.defaults(ctx);
  const handles = cmd.handles?.(ctx, defaults) ?? [];
  assert.deepEqual(handles.map(h => h.key), ['u', 'height', 'length', 'width']);

  const doc1 = cmd.build(ctx, { ...defaults, length: 22, width: 6, height: 5, legAngle: 60 });
  const blIdx = doc1.nodes.length - 1;
  assert.equal(doc1.nodes[blIdx].kind, 'sheet-bridge-lance');
  assert.doesNotThrow(() => parseCoreModelNode(doc1.nodes[blIdx]));
  assert.equal(featureLabel(doc1.nodes[blIdx], blIdx, doc1.nodes), 'Bridge lance 22×6×5');

  const ev1 = evaluateDoc(doc1, 0);
  assert.equal(ev1.ok, true, ev1.ok ? '' : JSON.stringify(ev1.error));

  // Live Inspector edit: increase count to 3 bridges & flip direction down
  const fields = editFields(doc1.nodes, blIdx, {});
  const countField = fields.find(f => f.key === 'count');
  const dirField = fields.find(f => f.key === 'direction');
  assert.ok(countField && countField.kind === 'number', 'count field present');
  assert.ok(dirField && dirField.kind === 'choice', 'direction field present');
  let nodes2 = countField.set(doc1.nodes, 3);
  nodes2 = dirField.set(nodes2, 'down');
  const doc2 = { ...doc1, nodes: nodes2 };
  assert.equal(featureLabel(doc2.nodes[blIdx], blIdx, doc2.nodes), 'Bridge lance 22×6×5 × 3');
  const ev2 = evaluateDoc(doc2, 0);
  assert.equal(ev2.ok, true, ev2.ok ? '' : JSON.stringify(ev2.error));
});
