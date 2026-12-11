import assert from 'node:assert/strict';
import test from 'node:test';
import { commands, editFields, type Ctx } from '../src/app';
import { emptyDoc, featureLabel, withNode } from '../src/doc';
import { evaluateDoc } from '../src/engine';
import { parseCoreModelNode } from '../src/schema/nodes';

test('Sheet -> Form -> Extruded Hole builds flanged burring collars with 3D handles & live Inspector (#2795)', () => {
  const ehCmd = commands.find(c => c.id === 'sheet-extruded-hole');
  assert.ok(ehCmd, 'sheet-extruded-hole command must be registered');

  let doc1 = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [90, 60] });
  doc1 = withNode(doc1, { kind: 'sheet-base', sketch: 0, thickness: 2, bendRadius: 2, kFactor: 0.44 });
  const ev1 = evaluateDoc(doc1);
  assert.equal(ev1.error, undefined, ev1.error?.detail);
  const topIdx = ev1.bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.9);
  assert.ok(topIdx >= 0, 'sheet plate must have +Z top face');

  const pickCtx: Ctx = {
    doc: doc1,
    bodies: ev1.bodies,
    selection: { bodies: [], faces: [{ body: 0, face: topIdx }], edges: [], vertices: [], sketches: [] },
  };
  assert.equal(ehCmd.available(pickCtx).ok, true);

  const defaults = ehCmd.defaults!(pickCtx);
  const handles = ehCmd.handles?.(pickCtx, defaults) ?? [];
  assert.equal(handles.length, 3);
  assert.deepEqual(handles.map(h => h.key), ['u', 'height', 'innerDiameter']);

  // Build 2-collar burring row
  const doc2 = ehCmd.build!(pickCtx, {
    ...defaults,
    innerDiameter: 6,
    height: 4,
    wallThickness: 1.5,
    flare: 0.8,
    count: 2,
    spacing: 24,
    direction: 'up',
  });
  const ev2 = evaluateDoc(doc2);
  assert.equal(ev2.error, undefined, ev2.error?.detail);
  assert.equal(ev2.bodies.length, 1);

  const nodeIdx = doc2.nodes.length - 1;
  assert.equal(doc2.nodes[nodeIdx].kind, 'sheet-extruded-hole');
  assert.doesNotThrow(() => parseCoreModelNode(doc2.nodes[nodeIdx]));
  assert.equal(featureLabel(doc2.nodes[nodeIdx], nodeIdx, doc2.nodes), 'Extruded hole Ø6×4 × 2');

  // Verify live Inspector fields
  const fields = editFields(doc2.nodes, nodeIdx, doc2.parameters);
  const keys = fields.map(f => f.key);
  for (const k of ['innerDiameter', 'height', 'wallThickness', 'flare', 'count', 'spacing', 'angle', 'direction']) {
    assert.ok(keys.includes(k), `missing Inspector field "${k}" in [${keys.join(', ')}]`);
  }

  // Edit collar height via Inspector and verify re-evaluation
  const hField = fields.find(f => f.key === 'height');
  assert.ok(hField && hField.kind === 'number');
  const nextNodes = hField.set(doc2.nodes, 5.5);
  const ev3 = evaluateDoc({ ...doc2, nodes: nextNodes });
  assert.equal(ev3.error, undefined, ev3.error?.detail);
  const maxZ = Math.max(...Array.from(ev3.bodies[0].mesh.positions).filter((_, idx) => idx % 3 === 2));
  assert.ok(Math.abs(maxZ - 7.5) < 0.05, `expected edited collar rim at Z=2+5.5=7.5 mm, got ${maxZ}`);
});
