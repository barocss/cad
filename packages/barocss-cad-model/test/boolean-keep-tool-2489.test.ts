import assert from 'node:assert/strict';
import test from 'node:test';
import { commands, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { emptyDoc } from '../src/doc';
import { leafBodies, withNode } from '../src/doc/graph';
import { featureLabel } from '../src/doc/labels';
import { evaluateDoc } from '../src/engine/evaluate';

test('subtract-keep-tool and Inspector Tool body toggle preserve and restore the cutter body (#2489)', () => {
  const cmd = commands.find(c => c.id === 'subtract-keep-tool');
  assert.ok(cmd, 'subtract-keep-tool command must be registered');

  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 20 });
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [10, 10], max: [30, 30] });
  doc = withNode(doc, { kind: 'extrude', sketch: 2, height: 25 });
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok && ev.bodies.length === 2);

  const ctx: Ctx = { doc, bodies: ev.bodies, selection: { bodies: [0, 1], faces: [], edges: [], sketches: [] } };
  assert.equal(cmd.available(ctx).ok, true);

  const keptDoc = cmd.build!(ctx, {});
  const cutIdx = keptDoc.nodes.length - 1;
  assert.equal(featureLabel(keptDoc.nodes[cutIdx], cutIdx, keptDoc.nodes), 'Subtract (keep tool)');
  assert.equal(leafBodies(keptDoc.nodes).length, 2);

  const keptEv = evaluateDoc(keptDoc, 1);
  assert.ok(keptEv.ok, keptEv.ok ? '' : JSON.stringify(keptEv.error));
  assert.equal(keptEv.bodies.length, 2);

  // Toggle Tool body back to Consume in Inspector editFields -> 1 body!
  const fields = editFields(keptDoc.nodes, cutIdx, { doc: keptDoc });
  const keepField = fields.find(f => f.key === 'keepTool' && f.kind === 'choice');
  assert.ok(keepField && keepField.kind === 'choice', 'expected keepTool Inspector choice field');
  assert.equal(keepField.get(keptDoc.nodes), 'keep');

  const consumedNodes = keepField.set(keptDoc.nodes, 'consume');
  assert.equal(leafBodies(consumedNodes).length, 1);
  const consumedEv = evaluateDoc({ ...keptDoc, nodes: consumedNodes }, 1);
  assert.ok(consumedEv.ok && consumedEv.bodies.length === 1);
});
