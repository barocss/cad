import assert from 'node:assert/strict';
import test from 'node:test';
import { commands, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { bendTable } from '../src/drawing/tables';
import { emptyDoc } from '../src/doc';
import { withNode } from '../src/doc/graph';
import { featureLabel } from '../src/doc/labels';
import { evaluateDoc } from '../src/engine/evaluate';

test('sheetJogCommand builds 90° and 45° Z-bends with 3D handles, flat pattern, bend table, and History edit (#2332)', () => {
  const jogCmd = commands.find(c => c.id === 'sheet-jog');
  assert.ok(jogCmd, 'sheet-jog command must be registered');

  let baseDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 50] });
  baseDoc = withNode(baseDoc, { kind: 'sheet-base', sketch: 0, thickness: 1.5, bendRadius: 2, kFactor: 0.5 });
  const baseEv = evaluateDoc(baseDoc, 1);
  assert.ok(baseEv.ok && baseEv.bodies.length === 1);

  const edgeIdx = baseEv.bodies[0].mesh.edges.findIndex(e => e.straight && e.names.some(n => n.includes('.top')));
  assert.ok(edgeIdx >= 0);
  const edgeCtx: Ctx = { doc: baseDoc, bodies: baseEv.bodies, selection: { bodies: [], faces: [], edges: [{ body: 0, edge: edgeIdx }], sketches: [] } };
  assert.equal(jogCmd.available(edgeCtx).ok, true);

  const defaults = jogCmd.defaults!(edgeCtx);
  const hs = jogCmd.handles!(edgeCtx, defaults);
  assert.deepEqual(hs.map(h => h.key), ['offset', 'length']);

  // Build 90° Z-bend
  const jog90Doc = jogCmd.build!(edgeCtx, { ...defaults, offset: 10, length: 15, angle: 90 });
  const jogIdx = jog90Doc.nodes.length - 1;
  assert.equal(featureLabel(jog90Doc.nodes[jogIdx], jogIdx, jog90Doc.nodes), 'Jog 10 × 15');
  const ev90 = evaluateDoc(jog90Doc, 1);
  assert.ok(ev90.ok, ev90.ok ? '' : JSON.stringify(ev90.error));
  assert.equal(ev90.bodies[0].flat?.bends.length, 2, 'flat pattern must unfold both jog bends');

  // Verify Bend Table reports finite BA and BD for both 90° bends
  const table = bendTable({ doc: jog90Doc, bodies: ev90.bodies }, { includeIncludedAngle: true });
  assert.ok(!('error' in table), 'error' in table ? table.error : '');
  assert.equal(table.rows.length, 2);
  for (const row of table.rows) {
    assert.ok(typeof row[6] === 'number' && Number.isFinite(row[6]), 'BA must be finite');
    assert.ok(typeof row[7] === 'number' && Number.isFinite(row[7]), 'BD must be finite for 90° jog bends');
  }

  // Edit offset & angle in History editFields to 45° ramp jog
  const fields = editFields(jog90Doc.nodes, jogIdx, jog90Doc.parameters);
  const offField = fields.find(f => f.key === 'offset');
  const lenField = fields.find(f => f.key === 'length');
  const angField = fields.find(f => f.key === 'angle');
  assert.ok(offField && lenField && angField);
  let edited = { ...jog90Doc, nodes: offField.set(jog90Doc.nodes, 8) };
  edited = { ...edited, nodes: lenField.set(edited.nodes, 12) };
  edited = { ...edited, nodes: angField.set(edited.nodes, 45) };
  assert.equal(featureLabel(edited.nodes[jogIdx], jogIdx, edited.nodes), 'Jog 8 × 12 · 45°');
  const ev45 = evaluateDoc(edited, 1);
  assert.ok(ev45.ok, ev45.ok ? '' : JSON.stringify(ev45.error));
  assert.equal(ev45.bodies[0].flat?.bends.length, 2);
});
