import assert from 'node:assert/strict';
import test from 'node:test';
import { commands, editFields, type Ctx } from '../src/app';
import { emptyDoc, type StudioDoc } from '../src/doc';
import { evaluateDoc } from '../src/engine';

function makeCtx(doc: StudioDoc): Ctx {
  const evaluated = evaluateDoc(doc);
  return {
    doc,
    bodies: evaluated.bodies,
    selection: { bodies: [], faces: [], edges: [], vertices: [], sketches: [] },
  };
}

test('Surface -> Create -> Network Surface creates sculpted Gordon sheet with 3D handles & live Inspector (#2786)', () => {
  const cmd = commands.find(c => c.id === 'network-surface');
  assert.ok(cmd, 'network-surface command must be registered');

  const doc0 = emptyDoc();
  const ctx0 = makeCtx(doc0);
  assert.equal(cmd.available(ctx0).ok, true);

  const defaults = cmd.defaults(ctx0);
  assert.equal(defaults.width, 80);
  assert.equal(defaults.depth, 60);
  assert.equal(defaults.centerHeight, 16);

  const handles = cmd.handles?.(ctx0, defaults) ?? [];
  assert.equal(handles.length, 3);
  assert.deepEqual(handles.map(h => h.key), ['centerHeight', 'width', 'depth']);

  // Apply sculpted saddle + twist
  assert.ok(cmd.build, 'network-surface command must define build()');
  const doc1 = cmd.build(ctx0, {
    ...defaults,
    width: 100,
    depth: 70,
    uCrown: 14,
    vCrown: -8,
    centerHeight: 20,
    twist: 10,
    mode: 'smooth',
  });
  assert.equal(doc1.nodes.length, 1);
  assert.equal(doc1.nodes[0].kind, 'network-surface');

  const ev1 = evaluateDoc(doc1);
  assert.equal(ev1.error, undefined, ev1.error?.detail ?? ev1.error?.title);
  assert.equal(ev1.bodies.length, 1);
  assert.ok(ev1.bodies[0].mesh.positions.length > 30, 'sculpted surface mesh should be tessellated');

  // Verify live History Edit / Inspector fields
  const fields = editFields(doc1.nodes, 0, doc1.parameters);
  const keys = fields.map(f => f.key);
  for (const expected of ['width', 'depth', 'uCrown', 'vCrown', 'centerHeight', 'twist', 'mode', 'flip']) {
    assert.ok(keys.includes(expected), `missing Inspector field "${expected}" in [${keys.join(', ')}]`);
  }

  // Edit centerHeight and switch blending to ruled via Inspector
  const centerField = fields.find(f => f.key === 'centerHeight');
  assert.ok(centerField && centerField.kind === 'number');
  const nodesAfterCenter = centerField.set(doc1.nodes, 28);
  const modeField = editFields(nodesAfterCenter, 0, doc1.parameters).find(f => f.key === 'mode');
  assert.ok(modeField && modeField.kind === 'choice');
  const nodesAfterMode = modeField.set(nodesAfterCenter, 'ruled');

  const doc2: StudioDoc = { ...doc1, nodes: nodesAfterMode };
  const ev2 = evaluateDoc(doc2);
  assert.equal(ev2.error, undefined, ev2.error?.detail ?? ev2.error?.title);
  assert.equal(ev2.bodies.length, 1);
  const maxZ = Math.max(...Array.from(ev2.bodies[0].mesh.positions).filter((_, idx) => idx % 3 === 2));
  assert.ok(maxZ > 27 && maxZ < 30, `expected edited peak near 28 mm, got ${maxZ}`);
});
