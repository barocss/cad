import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, withNode } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { commandById, type Ctx } from '../src/app/commands';

test('Convert to SubD (subd-from-body) converts a B-Rep box into a valid SubD cage with dihedral creases', () => {
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 14] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok);

  const ctx: Ctx = { doc, bodies: ev.bodies, selection: { bodies: [0], faces: [], edges: [] }, direct: [] };
  const cmd = commandById('subd-from-body')!;
  assert.ok(cmd, 'subd-from-body command should be registered');
  assert.deepEqual(cmd.available(ctx), { ok: true });

  const built = cmd.build!(ctx, { spansPerFace: 2, creaseAngleDeg: 30 });
  const node = built.nodes[built.nodes.length - 1];
  assert.equal(node.kind, 'subd');
  assert.ok(node.cage.faces.length >= 24, `expected at least 24 quad faces for 6-face box at 2x2 spans, got ${node.cage.faces.length}`);
  assert.ok((node.cage.creases?.length ?? 0) > 0, 'sharp 90° box edges should be detected as creases');

  const builtEv = evaluateDoc(built, 2);
  assert.ok(builtEv.ok, builtEv.ok ? '' : builtEv.error.detail);
  assert.equal(builtEv.bodies.length, 2);
});
