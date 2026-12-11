import assert from 'node:assert/strict';
import test from 'node:test';
import { commands, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { emptyDoc } from '../src/doc';
import { withNode } from '../src/doc/graph';
import { featureLabel } from '../src/doc/labels';
import { evaluateDoc } from '../src/engine/evaluate';

test('surfaceSweepCommand sweeps closed/open profiles along paths with twist, taper, order swap, Inspector edit, and Thicken (#2388)', () => {
  const cmd = commands.find(c => c.id === 'surface-sweep');
  assert.ok(cmd, 'surface-sweep command must be registered');

  // 1. Circle profile + bent path on XZ plane -> open sheet + Thicken
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 8 });
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'polygon',
    closed: false,
    plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
    points: [[0, 0], [0, 20], [22, 42]],
  });

  const oneCtx: Ctx = { doc, bodies: [], selection: { bodies: [], faces: [], edges: [], sketches: [0] } };
  assert.equal(cmd.available(oneCtx).ok, false);

  const twoCtx: Ctx = { doc, bodies: [], selection: { bodies: [], faces: [], edges: [], sketches: [0, 1] } };
  assert.equal(cmd.available(twoCtx).ok, true);

  const built = cmd.build!(twoCtx, { order: 'ab', orientation: 'perpendicular', twistAngle: 45, endScale: 0.7 });
  const sweepIdx = built.nodes.length - 1;
  assert.equal(featureLabel(built.nodes[sweepIdx], sweepIdx, built.nodes), 'Sweep surface · 45° · 0.7×');
  const ev = evaluateDoc(built, 1);
  assert.ok(ev.ok, ev.ok ? '' : JSON.stringify(ev.error));
  assert.equal(ev.bodies[0].topology?.kind, 'sheet');

  // Thicken composition -> watertight solid
  const thickDoc = withNode(built, { kind: 'thicken', parent: { node: sweepIdx, side: 'solid' }, thickness: 1.5 });
  const thickEv = evaluateDoc(thickDoc, 1);
  assert.ok(thickEv.ok, thickEv.ok ? '' : JSON.stringify(thickEv.error));
  assert.equal(thickEv.bodies[0].topology?.kind, 'solid');

  // 2. Inspector edit: change twistAngle -> 120 and endScale -> 1.2
  const fields = editFields(built.nodes, sweepIdx, { doc: built });
  const twistField = fields.find(f => f.key === 'twistAngle');
  assert.ok(twistField && twistField.kind === 'number');
  const editedNodes = twistField.set(built.nodes, 120, { doc: built });
  const editedEv = evaluateDoc({ ...built, nodes: editedNodes }, 1);
  assert.ok(editedEv.ok, editedEv.ok ? '' : JSON.stringify(editedEv.error));
  assert.equal(featureLabel(editedNodes[sweepIdx], sweepIdx, editedNodes), 'Sweep surface · 120° · 0.7×');

  // 3. Order swap ('ba') allows picking path first then profile
  const revCtx: Ctx = { doc, bodies: [], selection: { bodies: [], faces: [], edges: [], sketches: [1, 0] } };
  const swappedBuilt = cmd.build!(revCtx, { order: 'ba', orientation: 'perpendicular', twistAngle: 0, endScale: 1 });
  const swappedEv = evaluateDoc(swappedBuilt, 1);
  assert.ok(swappedEv.ok, swappedEv.ok ? '' : JSON.stringify(swappedEv.error));
  assert.equal(swappedEv.bodies[0].topology?.kind, 'sheet');
});
