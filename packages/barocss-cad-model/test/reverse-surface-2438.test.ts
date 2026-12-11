import assert from 'node:assert/strict';
import test from 'node:test';
import { commands, type Ctx } from '../src/app/commands';
import { emptyDoc } from '../src/doc';
import { withNode } from '../src/doc/graph';
import { featureLabel } from '../src/doc/labels';
import { evaluateDoc } from '../src/engine/evaluate';

test('reverseSurfaceCommand flips an open surface normal and reverses downstream Thicken side (#2438)', () => {
  const cmd = commands.find(c => c.id === 'reverse-surface');
  assert.ok(cmd, 'reverse-surface command must be registered');

  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 });
  doc = withNode(doc, { kind: 'surface-extrude', version: 1, sketch: 0, distance: 20 });
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok && ev.bodies.length === 1);
  assert.equal(ev.bodies[0].topology?.kind, 'sheet');

  const ctx: Ctx = { doc, bodies: ev.bodies, selection: { bodies: [0], faces: [], edges: [], sketches: [] } };
  assert.equal(cmd.available(ctx).ok, true);

  const flippedDoc = cmd.build!(ctx, {});
  const flipIdx = flippedDoc.nodes.length - 1;
  assert.equal(featureLabel(flippedDoc.nodes[flipIdx], flipIdx, flippedDoc.nodes), 'Reverse normal');
  const flipEv = evaluateDoc(flippedDoc, 1);
  assert.ok(flipEv.ok, flipEv.ok ? '' : JSON.stringify(flipEv.error));
  assert.equal(flipEv.bodies.length, 1);
  assert.equal(flipEv.bodies[0].topology?.kind, 'sheet');

  // Downstream Thicken on original vs flipped sheet yields different outer diameter (outward vs inward growth)
  const thOrigEv = evaluateDoc(withNode(doc, { kind: 'thicken', parent: { node: 1, side: 'solid' }, thickness: 2 }), 1);
  const thFlipEv = evaluateDoc(withNode(flippedDoc, { kind: 'thicken', parent: { node: flipIdx, side: 'solid' }, thickness: 2 }), 1);
  assert.ok(thOrigEv.ok && thFlipEv.ok);
  const spanOrig = thOrigEv.bodies[0].mesh.bounds.max[0] - thOrigEv.bodies[0].mesh.bounds.min[0];
  const spanFlip = thFlipEv.bodies[0].mesh.bounds.max[0] - thFlipEv.bodies[0].mesh.bounds.min[0];
  assert.ok(Math.abs(spanOrig - spanFlip) > 1.5, `expected opposite thicken growth (${spanOrig} vs ${spanFlip})`);
});
