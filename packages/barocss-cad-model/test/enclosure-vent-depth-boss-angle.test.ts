import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc } from '../src/engine/doc';
import { evaluatePart } from '../src/engine/evaluate';
import { commandById } from '../src/app/commands';
import { editFields } from '../src/app/editFields';

function plateDoc() {
  const boxCmd = commandById('box')!;
  const baseCtx = { doc: emptyDoc(), bodies: [], selection: { faces: [], edges: [], bodies: [], sketches: [] }, sketches: [], direct: [] };
  const doc = boxCmd.build!(baseCtx as never, { ...boxCmd.defaults(baseCtx as never), w: 80, d: 60, h: 8, x: 0, y: 0, z: 0 });
  const ev = evaluatePart(doc, doc.nodes.length - 1);
  assert.equal(ev.ok, true);
  const topIdx = ev.bodies[0].mesh.faces.findIndex(f => f.normal[2] > 0.99);
  assert.ok(topIdx >= 0);
  return { doc, bodies: ev.bodies, topIdx };
}

test('Mounting Boss command exposes ribAngle in HUD, node, and History edit', () => {
  const { doc, bodies, topIdx } = plateDoc();
  const cmd = commandById('mounting-boss');
  assert.ok(cmd);
  const ctx = {
    doc,
    bodies,
    selection: { faces: [{ body: 0, face: topIdx }], edges: [], bodies: [], sketches: [] },
    sketches: [],
    direct: [],
  };
  const defs = cmd.defaults(ctx as never);
  assert.equal(defs.ribAngle, 0);
  const fields = cmd.fields(ctx as never, defs);
  assert.ok(fields.some(f => f.key === 'ribAngle'));

  const next = cmd.build!(ctx as never, { ...defs, ribAngle: 45 });
  const node = next.nodes[next.nodes.length - 1];
  assert.equal(node.kind, 'mounting-boss');
  if (node.kind === 'mounting-boss') assert.equal(node.ribAngle, 45);

  const ev = evaluatePart(next, next.nodes.length - 1);
  assert.equal(ev.ok, true);

  const ef = editFields(next.nodes, next.nodes.length - 1);
  assert.ok(ef.some(f => f.key === 'ribAngle'));
});

test('Vent command exposes recessed depth (0 = through, >0 = blind pocket) in HUD and History edit', () => {
  const { doc, bodies, topIdx } = plateDoc();
  const cmd = commandById('vent');
  assert.ok(cmd);
  const ctx = {
    doc,
    bodies,
    selection: { faces: [{ body: 0, face: topIdx }], edges: [], bodies: [], sketches: [] },
    sketches: [],
    direct: [],
  };
  const defs = cmd.defaults(ctx as never);
  assert.equal(defs.depth, 0);
  const fields = cmd.fields(ctx as never, defs);
  assert.ok(fields.some(f => f.key === 'depth'));

  // Recessed blind vent (depth = 3 mm on 8 mm plate)
  const next = cmd.build!(ctx as never, { ...defs, width: 30, height: 20, depth: 3 });
  const node = next.nodes[next.nodes.length - 1];
  assert.equal(node.kind, 'vent');
  if (node.kind === 'vent') assert.equal(node.depth, 3);

  const ev = evaluatePart(next, next.nodes.length - 1);
  assert.equal(ev.ok, true);

  // Through vent omits depth
  const throughDoc = cmd.build!(ctx as never, { ...defs, width: 30, height: 20, depth: 0 });
  const throughNode = throughDoc.nodes[throughDoc.nodes.length - 1];
  assert.equal(throughNode.kind, 'vent');
  if (throughNode.kind === 'vent') assert.equal(throughNode.depth, undefined);

  // History edit exposes depth
  const ef = editFields(next.nodes, next.nodes.length - 1);
  assert.ok(ef.some(f => f.key === 'depth'));
});
