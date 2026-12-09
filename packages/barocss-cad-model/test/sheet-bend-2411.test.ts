import assert from 'node:assert/strict';
import test from 'node:test';
import { commands, type Ctx } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { bendTable } from '../src/drawing/tables';
import { emptyDoc } from '../src/doc';
import { withNode } from '../src/doc/graph';
import { featureLabel } from '../src/doc/labels';
import { evaluateDoc } from '../src/engine/evaluate';

test('sheetBendCommand folds a flat sheet plate along an interior bend line with 3D handle, exact flat blank length, Bend Table, and Inspector edit (#2411)', () => {
  const bendCmd = commands.find(c => c.id === 'sheet-bend');
  assert.ok(bendCmd, 'sheet-bend command must be registered');

  let baseDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 50] });
  baseDoc = withNode(baseDoc, { kind: 'sheet-base', sketch: 0, thickness: 1.5, bendRadius: 2, kFactor: 0.44 });
  const baseEv = evaluateDoc(baseDoc, 1);
  assert.ok(baseEv.ok && baseEv.bodies.length === 1);

  const edgeIdx = baseEv.bodies[0].mesh.edges.findIndex(e => e.straight && e.names.some(n => n.includes('.top')));
  assert.ok(edgeIdx >= 0);
  const edgeCtx: Ctx = { doc: baseDoc, bodies: baseEv.bodies, selection: { bodies: [], faces: [], edges: [{ body: 0, edge: edgeIdx }], sketches: [] } };
  assert.equal(bendCmd.available(edgeCtx).ok, true);

  const defaults = bendCmd.defaults!(edgeCtx);
  const hs = bendCmd.handles!(edgeCtx, defaults);
  assert.deepEqual(hs.map(h => h.key), ['distance']);

  // Build 90° UP interior bend at distance = 20 mm
  const bendUpDoc = bendCmd.build!(edgeCtx, { ...defaults, distance: 20, angle: 90, direction: 'up' });
  const bendIdx = bendUpDoc.nodes.length - 1;
  assert.equal(featureLabel(bendUpDoc.nodes[bendIdx], bendIdx, bendUpDoc.nodes), 'Bend 20');
  const evUp = evaluateDoc(bendUpDoc, 1);
  assert.ok(evUp.ok, evUp.ok ? '' : JSON.stringify(evUp.error));
  assert.equal(evUp.bodies[0].flat?.bends.length, 1);
  assert.equal(evUp.bodies[0].flat?.bends[0].direction, 'up');

  // Verify exact original flat blank dimensions (80 x 50 mm preserved!)
  const flatBox = evUp.bodies[0].flat!.box;
  const dims = [flatBox.max[0] - flatBox.min[0], flatBox.max[1] - flatBox.min[1]].sort((a, b) => a - b);
  assert.ok(Math.abs(dims[0] - 50) < 1e-4, `flat short dim must stay 50 mm (got ${dims[0]})`);
  assert.ok(Math.abs(dims[1] - 80) < 1e-4, `flat long dim must stay 80 mm (got ${dims[1]})`);

  // Verify Bend Table reports finite BA and BD
  const table = bendTable({ doc: bendUpDoc, bodies: evUp.bodies }, { includeIncludedAngle: true });
  assert.ok(!('error' in table), 'error' in table ? table.error : '');
  assert.equal(table.rows.length, 1);
  assert.ok(typeof table.rows[0][6] === 'number' && Number.isFinite(table.rows[0][6]));
  assert.ok(typeof table.rows[0][7] === 'number' && Number.isFinite(table.rows[0][7]));

  // Edit distance, angle, and direction -> Down (60°) via Inspector editFields
  const fields = editFields(bendUpDoc.nodes, bendIdx, bendUpDoc.parameters);
  const distField = fields.find(f => f.key === 'distance');
  const angField = fields.find(f => f.key === 'angle');
  const dirField = fields.find(f => f.key === 'direction');
  assert.ok(distField && angField && dirField);
  let edited = { ...bendUpDoc, nodes: distField.set(bendUpDoc.nodes, 25) };
  edited = { ...edited, nodes: angField.set(edited.nodes, 60) };
  edited = { ...edited, nodes: dirField.set(edited.nodes, 'down') };
  assert.equal(featureLabel(edited.nodes[bendIdx], bendIdx, edited.nodes), 'Bend 25 · 60° · down');
  const evDown = evaluateDoc(edited, 1);
  assert.ok(evDown.ok, evDown.ok ? '' : JSON.stringify(evDown.error));
  assert.equal(evDown.bodies[0].flat?.bends[0].direction, 'down');
});
