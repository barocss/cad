import { test } from 'node:test';
import assert from 'node:assert/strict';
import { commands, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { featureLabel } from '../src/doc/labels';
import { part } from '../src/api';
import { evaluateDoc } from '../src/engine/evaluate';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';

test('Hole blind-drill supports configurable Drill point angle (90°, 118°, 135°, 140°) with History edit and roundtrip (#2310)', async () => {
  const doc = part('Drill block').box({ w: 40, d: 30, h: 20 }).doc;
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok);
  const topIdx = ev.bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.9);
  const ctx: Ctx = { doc, bodies: ev.bodies, selection: { bodies: [], faces: [{ body: 0, face: topIdx }], edges: [] }, pick: [20, 15, 20] };
  const holeCmd = commands.find(c => c.id === 'hole')!;
  const defaults = holeCmd.defaults!(ctx);
  assert.equal(defaults.pointAngle, 118);

  // Build 135° stainless drill point
  const vals135 = { ...defaults, type: 'blind-drill', d: 8, drillDepth: 8, pointAngle: 135 };
  assert.ok(holeCmd.steps!(ctx, vals135).some(s => s.label === 'Total depth' && s.text.includes('135° point')));
  const doc135 = holeCmd.build!(ctx, vals135);
  const nodeIdx = doc135.nodes.length - 1;
  const node = doc135.nodes[nodeIdx];
  assert.equal(node.kind, 'blind-drill-hole');
  if (node.kind !== 'blind-drill-hole') throw new Error('expected blind-drill-hole');
  assert.equal(node.pointAngle, 135);
  assert.equal(featureLabel(node, nodeIdx, doc135.nodes), 'Blind drill Ø8 · 135°');

  const ev135 = evaluateDoc(doc135, nodeIdx);
  assert.equal(ev135.ok, true);

  // Build 90° spot drill point (deeper cone -> smaller remaining solid volume)
  const doc90 = holeCmd.build!(ctx, { ...vals135, pointAngle: 90 });
  const ev90 = evaluateDoc(doc90, nodeIdx);
  assert.equal(ev90.ok, true);
  assert.ok(ev90.ok && ev135.ok && ev90.bodies[0].volume! < ev135.bodies[0].volume!);

  // Save/reload round-trip preserves pointAngle
  const reopened = await readStudioFile(encodeStudioFile(doc135));
  assert.ok('doc' in reopened);
  assert.deepEqual(reopened.doc, doc135);

  // History edit exposes pointAngle and updates volume
  const angleField = editFields(doc135.nodes, nodeIdx).find(f => f.key === 'pointAngle');
  assert.ok(angleField?.kind === 'number');
  assert.equal(angleField.get(doc135.nodes), 135);
  const editedNodes = angleField.set(doc135.nodes, 90);
  const evEdited = evaluateDoc({ ...doc135, nodes: editedNodes }, nodeIdx);
  assert.equal(evEdited.ok, true);
  if (evEdited.ok && ev90.ok) assert.ok(Math.abs(evEdited.bodies[0].volume! - ev90.bodies[0].volume!) < 1e-6);

  // Invalid pointAngle refuses
  assert.throws(() => holeCmd.build!(ctx, { ...vals135, pointAngle: 40 }), /60° and 170°/);
});
