import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, withNode } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { commandById, type Ctx } from '../src/app/commands';

test('face-thread exposes flankAngle, toleranceClass, and startOffset in HUD fields and builds validated thread nodes', () => {
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 5 });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 24 });
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok);
  const sideFace = ev.bodies[0].mesh.faces.findIndex(f => f.kind === 'curved');
  assert.ok(sideFace >= 0);

  const ctx: Ctx = { doc, bodies: ev.bodies, selection: { bodies: [], faces: [{ body: 0, face: sideFace }], edges: [] }, direct: [] };
  const cmd = commandById('face-thread')!;
  const fieldKeys = cmd.fields!(ctx).map(f => f.key);
  assert.ok(fieldKeys.includes('flankAngle'), 'expected flankAngle field');
  assert.ok(fieldKeys.includes('toleranceClass'), 'expected toleranceClass field');
  assert.ok(fieldKeys.includes('startOffset'), 'expected startOffset field');

  const defaults = cmd.defaults!(ctx);
  assert.equal(defaults.flankAngle, 60);
  assert.equal(defaults.startOffset, 0);
  assert.equal(defaults.toleranceClass, '');

  const built = cmd.build!(ctx, { ...defaults, pitch: 1.5, flankAngle: 90, toleranceClass: '6g', startOffset: 2 });
  const node = built.nodes[built.nodes.length - 1];
  assert.equal(node.kind, 'face-thread');
  assert.equal(node.flankAngle, 90);
  assert.equal(node.toleranceClass, '6g');
  assert.equal(node.startOffset, 2);

  const builtEv = evaluateDoc(built, 2);
  assert.ok(builtEv.ok, builtEv.ok ? '' : builtEv.error.detail);
});
