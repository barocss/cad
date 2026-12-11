import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sheetHemCommand } from '../src/app/sheetCommands';
import { editFields } from '../src/app/editFields';
import { featureLabel } from '../src/doc/labels';
import { emptyDoc } from '../src/engine/doc';
import { withNode } from '../src/doc/graph';
import { evaluateDoc } from '../src/engine/evaluate';
import type { Ctx } from '../src/app/commands';
import type { StudioDoc } from '../src/doc/types';

function makeSheetPlateCtx(): { doc: StudioDoc; ctx: Ctx } {
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] });
  doc = withNode(doc, { kind: 'sheet-base', sketch: 0, thickness: 1.5, bendRadius: 1.5, kFactor: 0.5 });
  const ev = evaluateDoc(doc, 1);
  assert.equal(ev.ok, true);
  assert.equal(ev.bodies.length, 1);
  const body = ev.bodies[0];
  const edgeIdx = body.mesh.edges.findIndex(e => e.straight && e.names.some(n => n.includes('top') && n.includes('side1')));
  assert.ok(edgeIdx >= 0, 'Expected straight top skin edge on sheet plate');
  const ctx: Ctx = {
    doc,
    bodies: ev.bodies,
    selection: { bodies: [], faces: [], edges: [{ body: 0, edge: edgeIdx }], sketches: [] },
  };
  return { doc, ctx };
}

test('sheetHemCommand builds Open, Closed, Teardrop, and Rolled hems with 3D handles, flat pattern, and History edit (#2306)', () => {
  const { ctx } = makeSheetPlateCtx();
  assert.equal(sheetHemCommand.available(ctx).ok, true);

  // 1. Open hem (default)
  const openVals = sheetHemCommand.defaults!(ctx);
  assert.equal(openVals.hemType, 'open');
  const openHandles = sheetHemCommand.handles!(ctx, openVals);
  assert.deepEqual(openHandles.map(h => h.key), ['length', 'gap']);
  const openDoc = sheetHemCommand.build!(ctx, openVals);
  const openEv = evaluateDoc(openDoc, openDoc.nodes.length - 1);
  assert.equal(openEv.ok, true, `openEv failed: ${openEv.ok ? '' : JSON.stringify(openEv.error)}`);
  assert.equal(openEv.bodies.length, 1);
  assert.ok(openEv.bodies[0].flat, 'Open hem must unfold cleanly in flat pattern');
  assert.equal(featureLabel(openDoc.nodes[openDoc.nodes.length - 1], openDoc.nodes.length - 1, openDoc.nodes), 'Hem · open 8');

  // 2. Closed hem
  const closedVals = sheetHemCommand.derive!(ctx, { ...openVals, hemType: 'closed' }, ['hemType']);
  const closedHandles = sheetHemCommand.handles!(ctx, closedVals);
  assert.deepEqual(closedHandles.map(h => h.key), ['length']);
  const closedDoc = sheetHemCommand.build!(ctx, closedVals);
  const closedEv = evaluateDoc(closedDoc, closedDoc.nodes.length - 1);
  assert.equal(closedEv.ok, true);
  assert.ok(closedEv.bodies[0].flat, 'Closed hem must unfold cleanly in flat pattern');

  // 3. Teardrop hem
  const tearVals = sheetHemCommand.derive!(ctx, { ...openVals, hemType: 'teardrop' }, ['hemType']);
  assert.equal(tearVals.angle, 220);
  const tearHandles = sheetHemCommand.handles!(ctx, tearVals);
  assert.deepEqual(tearHandles.map(h => h.key), ['radius', 'length']);
  const tearDoc = sheetHemCommand.build!(ctx, tearVals);
  const tearEv = evaluateDoc(tearDoc, tearDoc.nodes.length - 1);
  assert.equal(tearEv.ok, true);
  assert.ok(tearEv.bodies[0].flat, 'Teardrop hem must unfold cleanly in flat pattern');

  // 4. Rolled hem
  const rolledVals = sheetHemCommand.derive!(ctx, { ...openVals, hemType: 'rolled' }, ['hemType']);
  assert.equal(rolledVals.angle, 250);
  const rolledHandles = sheetHemCommand.handles!(ctx, rolledVals);
  assert.deepEqual(rolledHandles.map(h => h.key), ['radius']);
  const rolledDoc = sheetHemCommand.build!(ctx, rolledVals);
  const rolledEv = evaluateDoc(rolledDoc, rolledDoc.nodes.length - 1);
  assert.equal(rolledEv.ok, true);
  assert.ok(rolledEv.bodies[0].flat, 'Rolled hem must unfold cleanly in flat pattern');

  // 5. History edit fields switch hemType & adjust dimensions
  const hemIdx = openDoc.nodes.length - 1;
  const fields = editFields(openDoc.nodes, hemIdx);
  assert.deepEqual(fields.map(f => f.key), ['hemType', 'length', 'gap']);
  const typeField = fields.find(f => f.key === 'hemType')!;
  assert.equal(typeField.kind, 'choice');
  if (typeField.kind === 'choice') {
    const editedNodes = typeField.set(openDoc.nodes, 'rolled');
    const editedEv = evaluateDoc({ ...openDoc, nodes: editedNodes }, hemIdx);
    assert.equal(editedEv.ok, true);
    assert.ok(editedEv.bodies[0].flat);
  }
});
