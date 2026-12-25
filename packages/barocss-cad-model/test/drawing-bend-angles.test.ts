import test from 'node:test';
import assert from 'node:assert/strict';
import { bendTable } from '../src/drawing/tables';
import { cellText } from '../src/drawing/table';
import { emptyDoc, type StudioDoc } from '../src/engine/doc';
import type { BendTable } from '@barocss/cad';

test('D2026 bendTable separates BEND ANGLE (58°) and INCLUDED (122°) when requested while preserving default 8-column table and bend-table provenance', () => {
  const th = 58 * Math.PI / 180;
  const shopTable: BendTable = {
    id: 'shop-58',
    sources: [{ id: 'press', label: 'Shop brake chart (58 deg)' }],
    rows: [
      { thickness: 2, radius: 3, angle: 58, deduction: 2.1, source: 'press' },
      { thickness: 2, radius: 3, angle: 90, deduction: 4.2, source: 'press' },
    ],
  };
  const doc: StudioDoc = {
    ...emptyDoc(),
    nodes: [{
      kind: 'sheet-contour',
      id: 'n0',
      path: [[0, 0], [50, 0], [50 + 35 * Math.cos(th), 35 * Math.sin(th)]],
      side: 'left',
      width: 20,
      thickness: 2,
      bendRadius: 3,
      bendTable: shopTable,
    }],
    outputs: { b1: { node: 0, side: 'solid' } },
    nextId: 1,
  };

  // Default bendTable remains backward-compatible (8 columns).
  const legacy = bendTable({ doc });
  assert.ok(!('error' in legacy), JSON.stringify(legacy));
  assert.deepEqual(legacy.columns.map(c => c.label), ['BEND', 'DIR', 'ANGLE', 'R', 'K', 'BA', 'BD', 'TABLE ROWS']);
  assert.equal(cellText(legacy.rows[0][2], legacy.columns[2]), '58.0');

  // Explicit included-angle table separates BEND ANGLE (58.0°) and INCLUDED (122.0°) and preserves table provenance.
  const full = bendTable({ doc }, { includeIncludedAngle: true });
  assert.ok(!('error' in full), JSON.stringify(full));
  assert.deepEqual(full.columns.map(c => c.label), ['BEND', 'DIR', 'BEND ANGLE', 'INCLUDED', 'R', 'K', 'BA', 'BD', 'TABLE ROWS']);
  assert.equal(full.rows.length, 1);
  const row = full.rows[0];
  assert.ok(Math.abs((row[2] as number) - 58) < 1e-9);
  assert.ok(Math.abs((row[3] as number) - 122) < 1e-9);
  assert.equal(cellText(row[2], full.columns[2]), '58.0');
  assert.equal(cellText(row[3], full.columns[3]), '122.0');
  assert.ok(Math.abs((row[7] as number) - 2.1) < 1e-9);
  assert.match(String(row[8]), /^shop-58 row 0/);
});

test('#5312 BEND TABLE BD (3.288 mm) matches 2D flat pattern SSOT (0.000 mm mismatch) and burring/gusset notes classify cleanly', async () => {
  const { evaluatePart } = await import('../src/engine/evaluate');
  const doc: StudioDoc = {
    ...emptyDoc(),
    nodes: [
      { kind: 'sketch', id: 'n0', profile: 'rectangle', min: [0, 0], max: [120, 90] },
      { kind: 'sheet-base', id: 'n1', sketch: 0, thickness: 2, bendRadius: 2, kFactor: 0.5 },
      { kind: 'sheet-flange', id: 'n2', parent: { node: 1, side: 'solid' }, edges: ['n1.side1|n1.top'], length: 30, angleDegrees: 90 },
      { kind: 'sheet-gusset', id: 'n3', parent: { node: 2, side: 'solid' }, face: 'n2.bend.inner', width: 7, leg1: 10, leg2: 10, profile: 'triangular', stamped: true },
      { kind: 'sheet-extruded-hole', id: 'n4', parent: { node: 3, side: 'solid' }, face: 'n1.top', center: [60, 45], innerDiameter: 5, height: 4, count: 1, spacing: 15, angle: 0, direction: 'up' },
    ],
    outputs: { b1: { node: 4, side: 'solid' } },
    nextId: 5,
  };

  const evalRes = evaluatePart(doc, 0);
  assert.equal(evalRes.ok, true, evalRes.ok ? '' : evalRes.error.detail);
  const body = evalRes.bodies[0];
  assert.ok(body.flat && body.flat.bends.length === 1);
  const flatBend = body.flat.bends[0];

  // BEND TABLE must match flat pattern BA (4.712) and BD (3.288) with 0.000 mm mismatch
  const tbl = bendTable({ doc, bodies: evalRes.bodies });
  assert.ok(!('error' in tbl), JSON.stringify(tbl));
  assert.equal(tbl.rows.length, 1);
  const baCol = tbl.columns.findIndex(c => c.key === 'ba');
  const bdCol = tbl.columns.findIndex(c => c.key === 'bd');
  const tableBA = tbl.rows[0][baCol] as number;
  const tableBD = tbl.rows[0][bdCol] as number;
  assert.ok(Math.abs(tableBA - flatBend.allowance) < 1e-12, `BA mismatch: table=${tableBA} vs flat=${flatBend.allowance}`);
  assert.ok(Math.abs(tableBD - flatBend.deduction!) < 1e-12, `BD mismatch: table=${tableBD} vs flat=${flatBend.deduction}`);
  assert.equal(cellText(tableBA, tbl.columns[baCol]), '4.712');
  assert.equal(cellText(tableBD, tbl.columns[bdCol]), '3.288');

  // Gusset must be projected into flat.forms and bodyNotes must classify gusset + burring cleanly (not "rounded bead")
  assert.ok(body.flat.forms?.some(fm => fm.kind === 'gusset'), 'bend gusset must appear in flat.forms');
  assert.ok(body.flat.forms?.some(fm => fm.kind === 'extruded-hole' && typeof fm.pilotHoleDiameter === 'number'), 'burring must carry pilotHoleDiameter in flat.forms');
  assert.ok(body.notes?.some(n => /bend gusset 7 mm × 10 mm/.test(n.text)), `expected bend gusset note, got ${JSON.stringify(body.notes)}`);
  assert.ok(body.notes?.some(n => /burring \/ extruded hole Ø5 × 4 mm, pilot Ø/.test(n.text)), `expected burring note with pilot Ø, got ${JSON.stringify(body.notes)}`);
  assert.equal(body.notes?.some(n => /n4.*rounded bead/.test(n.text)), false, 'extruded-hole must never be labeled rounded bead');
});
