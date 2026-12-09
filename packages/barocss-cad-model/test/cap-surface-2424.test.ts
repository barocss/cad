import assert from 'node:assert/strict';
import test from 'node:test';
import { commands, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { emptyDoc } from '../src/doc';
import { withNode } from '../src/doc/graph';
import { featureLabel } from '../src/doc/labels';
import { evaluateDoc } from '../src/engine/evaluate';

test('capSurfaceCommand caps open Surface Loft into a watertight solid with Inspector mode toggle (#2424)', () => {
  const cmd = commands.find(c => c.id === 'cap-surface');
  assert.ok(cmd, 'cap-surface command must be registered');

  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [-15, -15], max: [15, 15] });
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'circle',
    center: [0, 0],
    radius: 10,
    plane: { origin: [0, 0, 30], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  });
  doc = withNode(doc, { kind: 'surface-loft', version: 1, sections: [0, 1] });
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok && ev.bodies.length === 1);
  assert.equal(ev.bodies[0].topology?.kind, 'sheet');

  const ctx: Ctx = { doc, bodies: ev.bodies, selection: { bodies: [0], faces: [], edges: [], sketches: [] } };
  assert.equal(cmd.available(ctx).ok, true);

  const solidDoc = cmd.build!(ctx, { mode: 'solid' });
  const capIdx = solidDoc.nodes.length - 1;
  assert.equal(featureLabel(solidDoc.nodes[capIdx], capIdx, solidDoc.nodes), 'Cap holes -> solid');
  const solidEv = evaluateDoc(solidDoc, 1);
  assert.ok(solidEv.ok, solidEv.ok ? '' : JSON.stringify(solidEv.error));
  assert.equal(solidEv.bodies.length, 1);
  assert.equal(solidEv.bodies[0].topology?.kind, 'solid');
  assert.ok((solidEv.bodies[0].volume ?? 0) > 15000);

  // Inspector edit: switch Result to Sheet
  const fields = editFields(solidDoc.nodes, capIdx, { doc: solidDoc });
  const modeField = fields.find(f => f.key === 'mode');
  assert.ok(modeField && modeField.kind === 'choice');
  const sheetNodes = modeField.set(solidDoc.nodes, 'sheet');
  assert.equal(featureLabel(sheetNodes[capIdx], capIdx, sheetNodes), 'Cap surface (sheet)');
  const sheetEv = evaluateDoc({ ...solidDoc, nodes: sheetNodes }, 1);
  assert.ok(sheetEv.ok, sheetEv.ok ? '' : JSON.stringify(sheetEv.error));
  assert.equal(sheetEv.bodies[0].topology?.kind, 'sheet');
});
