import assert from 'node:assert/strict';
import test from 'node:test';
import { commands, type Ctx } from '../src/app/commands';
import { emptyDoc } from '../src/doc';
import { withNode } from '../src/doc/graph';
import { featureLabel } from '../src/doc/labels';
import { evaluateDoc } from '../src/engine/evaluate';

test('unstitchSurfaceCommand explodes a solid box into 6 open sheets and detaches a single selected face (#2456)', () => {
  const cmd = commands.find(c => c.id === 'unstitch-surface');
  assert.ok(cmd, 'unstitch-surface command must be registered');

  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 20 });
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok && ev.bodies.length === 1);
  assert.equal(ev.bodies[0].topology?.kind, 'solid');

  // 1) Explode all faces from whole-body selection
  const allCtx: Ctx = { doc, bodies: ev.bodies, selection: { bodies: [0], faces: [], edges: [], sketches: [] } };
  assert.equal(cmd.available(allCtx).ok, true);
  const explodedDoc = cmd.build!(allCtx, { scope: 'all' });
  const explodedIdx = explodedDoc.nodes.length - 1;
  assert.equal(featureLabel(explodedDoc.nodes[explodedIdx], explodedIdx, explodedDoc.nodes), 'Unstitch surface');
  const explodedEv = evaluateDoc(explodedDoc, 1);
  assert.ok(explodedEv.ok, explodedEv.ok ? '' : JSON.stringify(explodedEv.error));
  assert.equal(explodedEv.bodies.length, 6);
  for (const b of explodedEv.bodies) {
    assert.equal(b.topology?.kind, 'sheet');
  }
  const uniqueKeys = new Set(explodedEv.bodies.map(b => b.key));
  assert.equal(uniqueKeys.size, 6, 'each unstitched sheet must have a unique body key');

  // 2) Downstream Flip on one unstitched sheet panel (b2_part0) succeeds cleanly
  const flipCmd = commands.find(c => c.id === 'reverse-surface');
  assert.ok(flipCmd);
  const panelCtx: Ctx = { doc: explodedDoc, bodies: explodedEv.bodies, selection: { bodies: [0], faces: [], edges: [], sketches: [] } };
  assert.equal(flipCmd.available(panelCtx).ok, true);
  const flippedDoc = flipCmd.build!(panelCtx, {});
  const flippedEv = evaluateDoc(flippedDoc, 1);
  assert.ok(flippedEv.ok, flippedEv.ok ? '' : JSON.stringify(flippedEv.error));
  assert.equal(flippedEv.bodies.length, 6);

  // 3) Detach a single picked face (leaves 5-face open shell + 1 detached face sheet)
  const faceCtx: Ctx = { doc, bodies: ev.bodies, selection: { bodies: [], faces: [{ body: 0, face: 0 }], edges: [], sketches: [] } };
  assert.equal(cmd.available(faceCtx).ok, true);
  const detachedDoc = cmd.build!(faceCtx, { scope: 'selected' });
  const detachedIdx = detachedDoc.nodes.length - 1;
  assert.equal(featureLabel(detachedDoc.nodes[detachedIdx], detachedIdx, detachedDoc.nodes), 'Unstitch 1 face');
  const detachedEv = evaluateDoc(detachedDoc, 1);
  assert.ok(detachedEv.ok, detachedEv.ok ? '' : JSON.stringify(detachedEv.error));
  assert.equal(detachedEv.bodies.length, 2);
  for (const b of detachedEv.bodies) {
    assert.equal(b.topology?.kind, 'sheet');
  }
});
