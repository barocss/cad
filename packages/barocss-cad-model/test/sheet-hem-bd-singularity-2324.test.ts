import assert from 'node:assert/strict';
import test from 'node:test';
import { commands, type Ctx } from '../src/app/commands';
import { bendTable } from '../src/drawing/tables';
import { emptyDoc } from '../src/doc';
import { withNode } from '../src/doc/graph';
import { evaluateDoc } from '../src/engine/evaluate';

test('bendTable emits null BD (not 1e16) for 180° closed hem and null includedAngle for 250° rolled hem', () => {
  const hemCmd = commands.find(c => c.id === 'sheet-hem')!;
  let baseDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 50] });
  baseDoc = withNode(baseDoc, { kind: 'sheet-base', sketch: 0, thickness: 1.5, bendRadius: 2, kFactor: 0.5 });
  const baseEv = evaluateDoc(baseDoc, 1);
  assert.ok(baseEv.ok && baseEv.bodies.length === 1);

  const edgeIdx = baseEv.bodies[0].mesh.edges.findIndex(e => e.straight && e.names.some(n => n.includes('.top')));
  assert.ok(edgeIdx >= 0);
  const edgeCtx: Ctx = { doc: baseDoc, bodies: baseEv.bodies, selection: { bodies: [], faces: [], edges: [{ body: 0, edge: edgeIdx }], sketches: [] } };

  // 180° Closed hem
  const closedDoc = hemCmd.build!(edgeCtx, { ...hemCmd.defaults!(edgeCtx), hemType: 'closed', length: 8 });
  const closedEv = evaluateDoc(closedDoc, 1);
  assert.ok(closedEv.ok);
  const closedTable = bendTable({ doc: closedDoc, bodies: closedEv.bodies }, { includeIncludedAngle: true });
  assert.ok(!('error' in closedTable), 'error' in closedTable ? closedTable.error : '');
  assert.equal(closedTable.rows.length, 1);
  // Columns: [bend, dir, angle, included, r, k, ba, bd, table]
  const closedRow = closedTable.rows[0];
  assert.ok(typeof closedRow[6] === 'number' && Number.isFinite(closedRow[6]), 'BA must be finite');
  assert.equal(closedRow[7], null, 'BD must be null for 180° hem');
  assert.ok(typeof closedRow[3] === 'number' && Math.abs(closedRow[3]) < 1e-6, 'Included angle for 180° hem is 0°');

  // 250° Rolled hem
  const rolledDoc = hemCmd.build!(edgeCtx, { ...hemCmd.defaults!(edgeCtx), hemType: 'rolled', rollRadius: 2.5, rollAngle: 250 });
  const rolledEv = evaluateDoc(rolledDoc, 1);
  assert.ok(rolledEv.ok);
  const rolledTable = bendTable({ doc: rolledDoc, bodies: rolledEv.bodies }, { includeIncludedAngle: true });
  assert.ok(!('error' in rolledTable), 'error' in rolledTable ? rolledTable.error : '');
  const rolledRow = rolledTable.rows[0];
  assert.equal(rolledRow[3], null, 'Included angle must be null for > 180° rolled hem (never negative)');
  assert.equal(rolledRow[7], null, 'BD must be null for > 180° rolled hem');
});
