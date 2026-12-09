import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, withNode } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { commandById, type Ctx } from '../src/app/commands';

test('split-face command splits a curved cylinder face along a parting pull vector and evaluates cleanly', () => {
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 12 });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 24 });
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok);
  const sideFace = ev.bodies[0].mesh.faces.findIndex(f => f.kind === 'curved');
  assert.ok(sideFace >= 0);

  const ctx: Ctx = { doc, bodies: ev.bodies, selection: { bodies: [], faces: [{ body: 0, face: sideFace }], edges: [] }, direct: [] };
  const cmd = commandById('split-face')!;
  assert.ok(cmd, 'split-face command should be registered');
  assert.deepEqual(cmd.available(ctx), { ok: true });

  const defaults = cmd.defaults!(ctx);
  assert.equal(defaults.method, 'pull');
  const built = cmd.build!(ctx, { ...defaults, method: 'pull', pullAxis: 'x' });
  const node = built.nodes[built.nodes.length - 1];
  assert.equal(node.kind, 'split-face');
  assert.deepEqual(node.pull, [1, 0, 0]);

  const builtEv = evaluateDoc(built, 2);
  assert.ok(builtEv.ok, builtEv.ok ? '' : builtEv.error.detail);
  assert.ok(builtEv.bodies[0].mesh.faces.length > ev.bodies[0].mesh.faces.length,
    `expected split-face to increase face count (${builtEv.bodies[0].mesh.faces.length} vs ${ev.bodies[0].mesh.faces.length})`);
});
