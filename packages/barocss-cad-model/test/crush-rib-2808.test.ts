import assert from 'node:assert/strict';
import test from 'node:test';
import { commands, editFields, type Ctx } from '../src/app';
import { emptyDoc, featureLabel, withNode } from '../src/doc';
import { evaluateDoc } from '../src/engine';

test('Plastic -> Enclosure -> Crush Rib adds press-fit bore ribs with 3D handles & live Inspector (#2808)', () => {
  const cmd = commands.find(c => c.id === 'crush-rib');
  assert.ok(cmd && cmd.build, 'crush-rib command must be registered');

  let doc0 = withNode(emptyDoc(), {
    kind: 'sketch',
    profile: 'circle',
    center: [0, 0],
    radius: 10,
    holes: [[{ kind: 'arc', start: [6, 0], center: [0, 0], direction: 'ccw' }]],
  });
  doc0 = withNode(doc0, { kind: 'extrude', sketch: 0, height: 16 });
  const ev0 = evaluateDoc(doc0);
  assert.equal(ev0.error, undefined, ev0.error?.detail);

  // Pick internal cylindrical bore face (radius ~ 6 mm, inward normal)
  const boreIdx = ev0.bodies[0].mesh.faces.findIndex(f => f.kind === 'curved' && Math.abs((f.radius ?? 0) - 6) < 0.2);
  assert.ok(boreIdx >= 0, 'hollow boss must have internal Ø12 mm bore face');

  const ctx: Ctx = {
    doc: doc0,
    bodies: ev0.bodies,
    selection: { bodies: [], faces: [{ body: 0, face: boreIdx }], edges: [], vertices: [], sketches: [] },
  };
  assert.equal(cmd.available(ctx).ok, true);
  const defaults = cmd.defaults!(ctx);
  const handles = cmd.handles?.(ctx, defaults) ?? [];
  assert.deepEqual(handles.map(h => h.key), ['height', 'len']);

  const doc1 = cmd.build(ctx, { ...defaults, count: 3, profile: 'pointed', height: 0.6, width: 1.4, leadIn: 1.5 });
  const idx = doc1.nodes.length - 1;
  assert.equal(doc1.nodes[idx].kind, 'crush-rib');
  assert.equal(featureLabel(doc1.nodes[idx], idx, doc1.nodes), 'Crush rib ×3');

  const ev1 = evaluateDoc(doc1);
  assert.equal(ev1.error, undefined, ev1.error?.detail);
  assert.equal(ev1.bodies.length, 1);

  // Verify live Inspector fields and edit count -> 4, profile -> flat
  const fields = editFields(doc1.nodes, idx, doc1.parameters);
  for (const k of ['profile', 'count', 'height', 'width', 'leadIn', 'len', 'startOffset', 'angle', 'end']) {
    assert.ok(fields.some(f => f.key === k), `missing Inspector field "${k}"`);
  }
  const countField = fields.find(f => f.key === 'count');
  assert.ok(countField && countField.kind === 'number');
  const nodes2 = countField.set(doc1.nodes, 4);
  const profField = editFields(nodes2, idx, doc1.parameters).find(f => f.key === 'profile');
  assert.ok(profField && profField.kind === 'choice');
  const nodes3 = profField.set(nodes2, 'flat');

  const ev2 = evaluateDoc({ ...doc1, nodes: nodes3 });
  assert.equal(ev2.error, undefined, ev2.error?.detail);
  assert.equal(featureLabel(nodes3[idx], idx, nodes3), 'Crush rib ×4 · flat');
});
