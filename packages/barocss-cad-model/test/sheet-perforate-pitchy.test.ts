import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, withNode } from '../src/engine/doc';
import { evaluatePart } from '../src/engine/evaluate';
import { commandById } from '../src/app/commands';
import { editFields } from '../src/app/editFields';

test('Sheet Perforate command exposes independent Row pitch (pitchY) in HUD and History edit', () => {
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 70] });
  doc = withNode(doc, { kind: 'sheet-base', sketch: 0, thickness: 1.5, bendRadius: 2, kFactor: 0.42 });
  const ev1 = evaluatePart(doc, doc.nodes.length - 1);
  assert.equal(ev1.ok, true);
  const topFaceIdx = ev1.bodies[0].mesh.faces.findIndex(f => f.normal[2] > 0.99);
  assert.ok(topFaceIdx >= 0);

  const cmd = commandById('sheet-perforate')!;
  const ctx = {
    doc,
    bodies: ev1.bodies,
    selection: { faces: [{ body: 0, face: topFaceIdx }], edges: [], bodies: [], sketches: [] },
    sketches: [],
    direct: [],
  };
  assert.equal(cmd.available(ctx as never).ok, true);
  const defs = cmd.defaults(ctx as never);
  assert.equal(defs.pitchY, 0);
  const fields = cmd.fields(ctx as never, defs);
  assert.ok(fields.some(f => f.key === 'pitchY'));

  const next = cmd.build!(ctx as never, { ...defs, pattern: 'round', holeSize: 4, pitch: 8, pitchY: 14 });
  const node = next.nodes[next.nodes.length - 1];
  assert.equal(node.kind, 'sheet-perforate');
  if (node.kind === 'sheet-perforate') assert.equal(node.pitchY, 14);

  const ev2 = evaluatePart(next, next.nodes.length - 1);
  assert.equal(ev2.ok, true);

  // History edit always shows pitchY even when initially omitted
  const uniformDoc = cmd.build!(ctx as never, { ...defs, pattern: 'round', holeSize: 4, pitch: 8, pitchY: 0 });
  const ef = editFields(uniformDoc.nodes, uniformDoc.nodes.length - 1);
  assert.ok(ef.some(f => f.key === 'pitchY'));
});
