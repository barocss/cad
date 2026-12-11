import assert from 'node:assert/strict';
import test from 'node:test';
import { commands, editFields, type Ctx } from '../src/app';
import { emptyDoc, featureLabel, withNode } from '../src/doc';
import { evaluateDoc } from '../src/engine';

test('Solid -> Modify -> Knurl builds diamond & straight knurled cylinder with 3D handle & live Inspector (#2802)', () => {
  const cmd = commands.find(c => c.id === 'face-knurl');
  assert.ok(cmd && cmd.build, 'face-knurl command must be registered');

  let doc0 = withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 12 });
  doc0 = withNode(doc0, { kind: 'extrude', sketch: 0, height: 18 });
  const ev0 = evaluateDoc(doc0);
  assert.equal(ev0.error, undefined, ev0.error?.detail);

  const cylIdx = ev0.bodies[0].mesh.faces.findIndex(f => f.kind === 'curved');
  assert.ok(cylIdx >= 0, 'cylinder must have curved cylindrical side face');

  const ctx: Ctx = {
    doc: doc0,
    bodies: ev0.bodies,
    selection: { bodies: [], faces: [{ body: 0, face: cylIdx }], edges: [], vertices: [], sketches: [] },
  };
  assert.equal(cmd.available(ctx).ok, true);
  const defaults = cmd.defaults!(ctx);
  const handles = cmd.handles?.(ctx, defaults) ?? [];
  assert.equal(handles.length, 1);
  assert.equal(handles[0].key, 'len');

  const doc1 = cmd.build(ctx, { ...defaults, pattern: 'diamond', mode: 'raised', count: 20, depth: 0.7, startOffset: 1.5 });
  const idx = doc1.nodes.length - 1;
  assert.equal(doc1.nodes[idx].kind, 'face-knurl');
  assert.equal(featureLabel(doc1.nodes[idx], idx, doc1.nodes), 'Knurl diamond · 20T');

  const ev1 = evaluateDoc(doc1);
  assert.equal(ev1.error, undefined, ev1.error?.detail);
  assert.equal(ev1.bodies.length, 1);

  // Verify live Inspector fields and switch pattern -> straight, mode -> cut
  const fields = editFields(doc1.nodes, idx, doc1.parameters);
  for (const k of ['pattern', 'mode', 'count', 'depth', 'helixAngle', 'len', 'startOffset', 'end']) {
    assert.ok(fields.some(f => f.key === k), `missing Inspector field "${k}"`);
  }
  const patField = fields.find(f => f.key === 'pattern');
  assert.ok(patField && patField.kind === 'choice');
  const nodes2 = patField.set(doc1.nodes, 'straight');
  const modeField = editFields(nodes2, idx, doc1.parameters).find(f => f.key === 'mode');
  assert.ok(modeField && modeField.kind === 'choice');
  const nodes3 = modeField.set(nodes2, 'cut');

  const ev2 = evaluateDoc({ ...doc1, nodes: nodes3 });
  assert.equal(ev2.error, undefined, ev2.error?.detail);
  assert.equal(featureLabel(nodes3[idx], idx, nodes3), 'Knurl straight · 20T');
});
