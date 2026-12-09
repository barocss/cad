import assert from 'node:assert/strict';
import test from 'node:test';
import { commands, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { emptyDoc } from '../src/doc';
import { withNode } from '../src/doc/graph';
import { featureLabel } from '../src/doc/labels';
import { evaluateDoc } from '../src/engine/evaluate';

test('surfaceExtrudeCommand builds open sheets for closed circle, open chain, symmetric, two-sided, draft, handles & Inspector edit (#2355)', () => {
  const cmd = commands.find(c => c.id === 'surface-extrude');
  assert.ok(cmd, 'surface-extrude command must be registered');

  // 1. Circle sketch -> symmetric open cylinder shroud
  const circleDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 15 });
  const circleCtx: Ctx = { doc: circleDoc, bodies: [], selection: { bodies: [], faces: [], edges: [], sketches: [0] } };
  assert.equal(cmd.available(circleCtx).ok, true);

  const defs = cmd.defaults!(circleCtx);
  const hOne = cmd.handles!(circleCtx, defs);
  assert.deepEqual(hOne.map(h => h.key), ['distance']);
  const hTwo = cmd.handles!(circleCtx, { ...defs, direction: 'two', distance: 20, distance2: 8 });
  assert.deepEqual(hTwo.map(h => h.key), ['distance', 'distance2']);
  assert.ok(hTwo[0].at[2] > 19 && hTwo[1].at[2] < -7);

  const symDoc = cmd.build!(circleCtx, { ...defs, distance: 30, direction: 'symmetric' });
  const idx = symDoc.nodes.length - 1;
  assert.equal(featureLabel(symDoc.nodes[idx], idx, symDoc.nodes), 'Extrude surface 30 · sym');
  const symEv = evaluateDoc(symDoc, 1);
  assert.ok(symEv.ok, symEv.ok ? '' : JSON.stringify(symEv.error));
  assert.equal(symEv.bodies.length, 1);
  assert.equal(symEv.bodies[0].topology?.kind, 'sheet');
  assert.ok(Math.abs(symEv.bodies[0].mesh.bounds.min[2] - -15) < 1e-3);
  assert.ok(Math.abs(symEv.bodies[0].mesh.bounds.max[2] - 15) < 1e-3);

  // 2. Inspector editFields switches Extent to two-sided & updates draftAngle
  const fields = editFields(symDoc.nodes, idx, { doc: symDoc });
  const dirField = fields.find(f => f.key === 'direction');
  assert.ok(dirField && dirField.kind === 'choice');
  assert.equal(dirField.get(symDoc.nodes), 'symmetric');
  const twoNodes = dirField.set(symDoc.nodes, 'two');
  const twoFields = editFields(twoNodes, idx, { doc: { ...symDoc, nodes: twoNodes } });
  const d2Field = twoFields.find(f => f.key === 'distance2');
  assert.ok(d2Field && d2Field.kind === 'number');
  const editedNodes = d2Field.set(twoNodes, 12);
  const editedEv = evaluateDoc({ ...symDoc, nodes: editedNodes }, 1);
  assert.ok(editedEv.ok);
  assert.ok(Math.abs(editedEv.bodies[0].mesh.bounds.min[2] - -12) < 1e-3);
  assert.ok(Math.abs(editedEv.bodies[0].mesh.bounds.max[2] - 30) < 1e-3);

  // 3. Open polyline sketch -> open ribbon sheet
  const openDoc = withNode(emptyDoc(), {
    kind: 'sketch',
    profile: 'polygon',
    closed: false,
    points: [[0, 0], [20, 0], [30, 15]],
  });
  const openCtx: Ctx = { doc: openDoc, bodies: [], selection: { bodies: [], faces: [], edges: [], sketches: [0] } };
  const openBuilt = cmd.build!(openCtx, { ...defs, distance: 18, draftAngle: 5 });
  const openEv = evaluateDoc(openBuilt, 1);
  assert.ok(openEv.ok, openEv.ok ? '' : JSON.stringify(openEv.error));
  assert.equal(openEv.bodies[0].topology?.kind, 'sheet');

  // 4. Composes with Thicken into a watertight solid
  const thickDoc = withNode(symDoc, { kind: 'thicken', parent: { node: idx, side: 'solid' }, thickness: 2 });
  const thickEv = evaluateDoc(thickDoc, 1);
  assert.ok(thickEv.ok, thickEv.ok ? '' : JSON.stringify(thickEv.error));
  assert.equal(thickEv.bodies[0].topology?.kind, 'solid');
});
