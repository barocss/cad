import assert from 'node:assert/strict';
import test from 'node:test';
import {
  aggregateBomItems,
  formatBomCsv,
  formatBomMarkdown,
} from '../src/bomFormatter.ts';

test('aggregateBomItems merges duplicate part numbers and sorts deterministically', () => {
  const rows = aggregateBomItems([
    { partNumber: 'BRK-02', name: 'Side Bracket', quantity: 2, material: '6061-T6', unitMassKg: 0.25, unitCost: 12.5 },
    { partNumber: 'FST-01', name: 'M6x20 Bolt', quantity: 4, material: 'A2-70', unitMassKg: 0.01, unitCost: 0.2 },
    { partNumber: 'BRK-02', name: 'Side Bracket', quantity: 1, unitMassKg: 0.25, unitCost: 12.5 },
  ]);

  assert.equal(rows.length, 2);
  assert.equal(rows[0].partNumber, 'BRK-02');
  assert.equal(rows[0].quantity, 3);
  assert.equal(rows[0].totalMassKg, 0.75);
  assert.equal(rows[0].totalCost, 37.5);

  assert.equal(rows[1].partNumber, 'FST-01');
  assert.equal(rows[1].quantity, 4);
  assert.equal(rows[1].totalMassKg, 0.04);
  assert.equal(rows[1].totalCost, 0.8);
});

test('formatBomCsv escapes commas, quotes, and newlines per RFC 4180', () => {
  const rows = aggregateBomItems([
    {
      partNumber: 'PLT-10',
      name: 'Plate, "Top" Rev A',
      quantity: 2,
      material: 'Steel',
      unitMassKg: 1.5,
      unitCost: 20,
    },
  ]);

  const csv = formatBomCsv(rows);
  const lines = csv.split('\n');
  assert.equal(lines.length, 2);
  assert.equal(lines[1], 'PLT-10,"Plate, ""Top"" Rev A",2,Steel,1.5000,3.0000,20.00,40.00');
});

test('formatBomMarkdown renders pipe-escaped table rows and totals', () => {
  const rows = aggregateBomItems([
    { partNumber: 'A|1', name: 'Bracket A', quantity: 2, unitMassKg: 0.5, unitCost: 10 },
    { partNumber: 'B-2', name: 'Spacer', quantity: 1 },
  ]);

  const md = formatBomMarkdown(rows);
  assert.ok(md.includes('| A\\|1 | Bracket A | 2 | - | 0.500 | 1.000 | 10.00 | 20.00 |'));
  assert.ok(md.includes('| B-2 | Spacer | 1 | - | - | - | - | - |'));
  assert.ok(md.includes('Total Mass: 1.000 kg | Total Cost: 20.00'));
});

test('aggregateBomItems rejects empty keys, non-integer quantities, and negative values', () => {
  assert.throws(
    () => aggregateBomItems([{ partNumber: '  ', name: 'Bad', quantity: 1 }]),
    RangeError,
  );
  assert.throws(
    () => aggregateBomItems([{ partNumber: 'P1', name: 'Bad', quantity: 1.5 }]),
    RangeError,
  );
  assert.throws(
    () => aggregateBomItems([{ partNumber: 'P1', name: 'Bad', quantity: 1, unitMassKg: -0.1 }]),
    RangeError,
  );
  assert.throws(
    () => aggregateBomItems([{ partNumber: 'P1', name: 'Bad', quantity: 1, unitCost: Number.NaN }]),
    RangeError,
  );
});
