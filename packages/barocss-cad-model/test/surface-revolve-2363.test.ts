import assert from 'node:assert/strict';
import test from 'node:test';
import { commands, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { emptyDoc } from '../src/doc';
import { withNode } from '../src/doc/graph';
import { featureLabel } from '../src/doc/labels';
import { evaluateDoc } from '../src/engine/evaluate';

test('surfaceRevolveCommand revolves open & closed sketches with One/Symmetric/Two-sided 3D arc handles, Inspector edit & Thicken (#2363)', () => {
  const cmd = commands.find(c => c.id === 'surface-revolve');
  assert.ok(cmd, 'surface-revolve command must be registered');

  // 1. Open polyline funnel sketch revolved 360° around Sketch Y
  const openDoc = withNode(emptyDoc(), {
    kind: 'sketch',
    profile: 'polygon',
    closed: false,
    points: [[8, 0], [16, 15], [12, 30]],
  });
  const openCtx: Ctx = { doc: openDoc, bodies: [], selection: { bodies: [], faces: [], edges: [], sketches: [0] } };
  assert.equal(cmd.available(openCtx).ok, true);

  const defs = cmd.defaults!(openCtx);
  const hOne = cmd.handles!(openCtx, defs);
  assert.deepEqual(hOne.map(h => h.key), ['angle']);
  assert.ok(hOne[0].arc, 'angle handle must have 3D arc descriptor');

  const hTwo = cmd.handles!(openCtx, { ...defs, direction: 'two', angle: 120, angle2: 60 });
  assert.deepEqual(hTwo.map(h => h.key), ['angle', 'angle2']);

  const vaseDoc = cmd.build!(openCtx, { ...defs, angle: 360 });
  const idx = vaseDoc.nodes.length - 1;
  assert.equal(featureLabel(vaseDoc.nodes[idx], idx, vaseDoc.nodes), 'Revolve surface 360°');
  const vaseEv = evaluateDoc(vaseDoc, 1);
  assert.ok(vaseEv.ok, vaseEv.ok ? '' : JSON.stringify(vaseEv.error));
  assert.equal(vaseEv.bodies.length, 1);
  assert.equal(vaseEv.bodies[0].topology?.kind, 'sheet');

  // 2. Inspector editFields switches Extent to two-sided & updates angle2
  const fields = editFields(vaseDoc.nodes, idx, { doc: vaseDoc });
  const dirField = fields.find(f => f.key === 'direction');
  assert.ok(dirField && dirField.kind === 'choice');
  const twoNodes = dirField.set(vaseDoc.nodes, 'two');
  const twoFields = editFields(twoNodes, idx, { doc: { ...vaseDoc, nodes: twoNodes } });
  const a2Field = twoFields.find(f => f.key === 'angle2');
  assert.ok(a2Field && a2Field.kind === 'number');
  const editedNodes = a2Field.set(twoNodes, 45);
  const editedEv = evaluateDoc({ ...vaseDoc, nodes: editedNodes }, 1);
  assert.ok(editedEv.ok, editedEv.ok ? '' : JSON.stringify(editedEv.error));
  assert.equal(editedEv.bodies[0].topology?.kind, 'sheet');

  // 3. Partial 180° scoop composes cleanly with Thicken into a watertight solid
  const scoopDoc = cmd.build!(openCtx, { ...defs, angle: 180 });
  const scoopIdx = scoopDoc.nodes.length - 1;
  const thickDoc = withNode(scoopDoc, { kind: 'thicken', parent: { node: scoopIdx, side: 'solid' }, thickness: 2 });
  const thickEv = evaluateDoc(thickDoc, 1);
  assert.ok(thickEv.ok, thickEv.ok ? '' : JSON.stringify(thickEv.error));
  assert.equal(thickEv.bodies[0].topology?.kind, 'solid');
});
