import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  aggregateBomItems,
  formatBomCsv,
  formatBomMarkdown,
} from '../src/bomFormatter.ts';
import {
  BOM_SOURCING_USER_APPROVAL_NOTICE,
  executeBomSourcingAction,
  STRUCTURED_MCP_TOOLS,
} from '../src/index.ts';
import { SourcingApprovalError } from '@barocss/cad-model/api';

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

test('#4913: bom_sourcing CLI/MCP surface exposes add/compare/status/export_csv, enforces user-only approval, and matches CSV export', () => {
  const schema = STRUCTURED_MCP_TOOLS.find(t => t.name === 'bom_sourcing');
  assert.ok(schema, 'bom_sourcing must be registered in STRUCTURED_MCP_TOOLS');
  assert.ok(schema.description.toLowerCase().includes('user-only'));

  const dir = mkdtempSync(join(tmpdir(), 'barocss-bom-sourcing-4913-'));
  try {
    const ledgerPath = join(dir, 'sourcing-ledger.json');
    const outCsvPath = join(dir, 'purchase.csv');
    const now = '2026-04-15T12:00:00Z';
    const requiredSpecs = { thread: 'M5x16', grade: 'A4-80' };
    const lines = [{ partId: 'screw-m5', item: 'M5x16 Bolt', qty: 6, currency: 'USD', requiredSpecs }];

    // 1. Agent adds a cheaper substitute listing via MCP surface
    const added = executeBomSourcingAction({
      action: 'add_record',
      surface: 'mcp',
      ledgerPath,
      now,
      record: {
        id: 'sub-m5-1',
        partId: 'screw-m5',
        vendor: 'HardwareDirect',
        listingUrl: 'https://hardware.example/m5-a2',
        packSize: 25,
        packPrice: 8.5,
        currency: 'USD',
        statedSpecs: { thread: 'M5x16', grade: 'A2-70' },
        requiredSpecs,
        capturedAt: '2026-04-14',
        recordedBy: 'agent',
      },
    });
    assert.equal(added.ok, true);
    assert.equal(added.approvalPolicy, 'user_only');
    assert.equal(added.approvalNotice, BOM_SOURCING_USER_APPROVAL_NOTICE);
    assert.equal(added.record?.approvalStatus, 'pending_approval');

    // 2. Agent compares specs and queries status + CSV export -> both show pending_approval exclusion
    const cmp = executeBomSourcingAction({
      action: 'compare_specs',
      surface: 'mcp',
      ledgerPath,
      partId: 'screw-m5',
      requiredSpecs,
    });
    assert.equal(cmp.recordComparisons?.length, 1);
    assert.deepEqual(cmp.recordComparisons?.[0].specComparison.mismatchedKeys, ['grade']);

    const statusBefore = executeBomSourcingAction({
      action: 'status',
      surface: 'mcp',
      ledgerPath,
      lines,
      targetCurrency: 'USD',
      now,
    });
    const csvBefore = executeBomSourcingAction({
      action: 'export_csv',
      surface: 'mcp',
      ledgerPath,
      lines,
      targetCurrency: 'USD',
      now,
      outCsvPath,
    });
    assert.equal(statusBefore.rollup?.committedLineCount, 0);
    assert.equal(statusBefore.rollup?.pendingApprovalLineCount, 1);
    assert.equal(statusBefore.rollup?.excludedPendingCount, 1);
    assert.equal(csvBefore.rollup?.digest, statusBefore.rollup?.digest);
    assert.ok(csvBefore.csv?.includes('screw-m5,M5x16 Bolt,6,pending_approval,pending_approval,true,'));

    // 3. MCP surface MUST refuse agent self-approval
    assert.throws(
      () =>
        executeBomSourcingAction({
          action: 'approve',
          surface: 'mcp',
          ledgerPath,
          recordId: 'sub-m5-1',
          actor: 'agent',
          actorRole: 'agent',
          reason: 'Auto approve attempt',
          decidedAt: now,
          now,
        }),
      (err: unknown) => err instanceof SourcingApprovalError && err.code === 'AGENT_APPROVAL_FORBIDDEN',
    );

    // 4. User approves via CLI surface -> status & CSV export now include pack cost ($8.50, surplus 19)
    const approved = executeBomSourcingAction({
      action: 'approve',
      surface: 'cli',
      ledgerPath,
      recordId: 'sub-m5-1',
      actor: 'jinho',
      actorRole: 'user',
      reason: 'A2-70 approved for prototype enclosure',
      decidedAt: now,
      now,
    });
    assert.equal(approved.record?.approvalStatus, 'approved');

    const csvAfter = executeBomSourcingAction({
      action: 'export_csv',
      surface: 'mcp',
      ledgerPath,
      lines,
      targetCurrency: 'USD',
      now,
      outCsvPath,
    });
    assert.equal(csvAfter.rollup?.committedLineCount, 1);
    assert.equal(csvAfter.rollup?.totalsByCurrency.USD.actualPurchaseTotal, 8.5);
    assert.equal(csvAfter.rollup?.totalsByCurrency.USD.totalSurplusUnits, 19);
    assert.ok(csvAfter.csv?.includes('screw-m5,M5x16 Bolt,6,priced_substitute_approved,approved,false,HardwareDirect'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
