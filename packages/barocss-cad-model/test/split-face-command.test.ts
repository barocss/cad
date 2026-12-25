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

test('#5320: split-face command splits a Sphere primitive along Z parting axis without [AMBIGUOUS]', () => {
  const sphereCmd = commandById('sphere')!;
  const doc = sphereCmd.build!({ doc: emptyDoc(), bodies: [], selection: { bodies: [], faces: [], edges: [] }, direct: [] }, { r: 15, x: 0, y: 0, z: 0 });
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok);
  const ctx: Ctx = { doc, bodies: ev.bodies, selection: { bodies: [], faces: [{ body: 0, face: 0 }], edges: [] }, direct: [] };
  const splitCmd = commandById('split-face')!;
  assert.deepEqual(splitCmd.available(ctx), { ok: true });
  const built = splitCmd.build!(ctx, { ...splitCmd.defaults!(ctx), method: 'pull', pullAxis: 'z' });
  const builtEv = evaluateDoc(built, 2);
  assert.ok(builtEv.ok, builtEv.ok ? '' : builtEv.error.detail);
  assert.equal(builtEv.bodies[0].mesh.faces.length, 4);
  const expectedVol = (4 / 3) * Math.PI * 15 ** 3;
  assert.ok(Math.abs((builtEv.bodies[0].volume ?? 0) - expectedVol) / expectedVol < 1e-4);
});
