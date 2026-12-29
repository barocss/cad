import test from 'node:test';
import assert from 'node:assert/strict';
import { carryOver, emptyDoc, rectanglePart, withNode, type Bom, type StudioDoc } from '../src/engine/doc';
import { readStudioDoc } from '../src/engine/migrate';
import { deleteFeature, duplicateBody, moveFeature, replaceRange } from '../src/chat/features';
import {
  PROCUREMENT_MANIFEST_SCHEMA,
  bomLineProcurementKey,
  exportProcurementManifest,
  parseProcurementManifest,
  setProcurementItemStatus,
  summarizeProcurement,
  syncProcurementManifest,
  type ProcurementManifest,
} from '../src/api';

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value as Record<string, unknown>)) {
      deepFreeze(v);
    }
  }
  return value;
}

function makeSampleBom(opts: { boltQty?: number; includeBearing?: boolean; includeMotor?: boolean } = {}): Bom {
  const boltQty = opts.boltQty ?? 4;
  const includeBearing = opts.includeBearing ?? true;
  const includeMotor = opts.includeMotor ?? false;
  const lines: Bom['lines'] = [
    {
      item: 'socket-screw M4 × 12',
      parts: Array.from({ length: boltQty }, (_, i) => `b${i + 1}`),
      qty: boltQty,
      material: 'steel',
      mass: 2.4 * boltQty,
      source: 'ISO 4762',
      kind: 'fastener',
      size: 'M4 × 12',
      row: 'ISO4762-M4x12',
      partNumber: 'SCR-M4-12',
    },
    ...(includeBearing
      ? [{
        item: 'bearing 608-2RS',
        parts: ['brg1', 'brg2'],
        qty: 2,
        material: 'steel',
        mass: 24,
        source: 'SKF 608-2RS',
        kind: 'bearing',
        size: '8×22×7',
        row: '608-2RS',
        partNumber: 'BRG-608-2RS',
      }]
      : []),
    ...(includeMotor
      ? [{
        item: 'NEMA17 Stepper',
        parts: ['mot1'],
        qty: 1,
        material: null,
        mass: 280,
        source: 'catalog/nema17',
        partNumber: 'MOT-NEMA17-40',
      }]
      : []),
    {
      item: 'BaseBracket',
      parts: ['p_bracket'],
      qty: 1,
      material: 'aluminum-6061',
      mass: 42.5,
      source: null,
    },
  ];
  return {
    lines,
    totalQty: lines.reduce((s, l) => s + l.qty, 0),
    totalMass: lines.reduce((s, l) => s + l.mass, 0),
  };
}

test('procurement manifest: status/notes round-trip across JSON, CSV, and Markdown restores identically into a new document', () => {
  const bom = makeSampleBom({ boltQty: 4, includeBearing: true });
  const screwKey = bomLineProcurementKey(bom.lines[0]);
  const bearingKey = bomLineProcurementKey(bom.lines[1]);
  assert.equal(screwKey, 'SCR-M4-12');
  assert.equal(bearingKey, 'BRG-608-2RS');

  let docA: StudioDoc = { ...rectanglePart(40, 20, 8) };
  docA = setProcurementItemStatus(docA, screwKey, {
    status: 'ordered',
    quantityFulfilled: 4,
    vendor: 'McMaster-Carr',
    orderRef: 'PO-2026-101',
    unitPrice: 0.25,
    currency: 'usd',
    sourcingApproval: 'approved',
    notes: 'Box of 100, "Class 12.9"\nLine 2 | pipe \\ slash',
    updatedAt: '2026-12-28',
  });
  docA = setProcurementItemStatus(docA, bearingKey, {
    status: 'to_buy',
    vendor: 'DigiKey',
    unitPrice: 3.5,
    currency: 'USD',
    sourcingApproval: 'approved',
    notes: 'Need ABEC-5',
    updatedAt: '2026-12-28',
  });

  // Deterministic export across all 3 formats
  const expJson1 = exportProcurementManifest({ doc: docA, bom }, { format: 'json', defaultCurrency: 'USD' });
  const expJson2 = exportProcurementManifest({ doc: docA, bom }, { format: 'json', defaultCurrency: 'USD' });
  assert.equal(expJson1.text, expJson2.text);
  assert.equal(expJson1.sha256, expJson2.sha256);
  assert.equal(expJson1.textSha256, expJson2.textSha256);
  assert.equal(expJson1.manifest.schema, PROCUREMENT_MANIFEST_SCHEMA);

  const expCsv = exportProcurementManifest({ doc: docA, bom }, { format: 'csv', defaultCurrency: 'USD' });
  const expMd = exportProcurementManifest({ doc: docA, bom }, { format: 'markdown', defaultCurrency: 'USD' });

  // Verify JSON digest & parse
  const parsedJson = parseProcurementManifest(expJson1.text, { verifyDigest: true });
  assert.equal(parsedJson.digestMatches, true);
  assert.equal(parsedJson.computedDigest, expJson1.sha256);

  // Verify CSV round-trip preserves commas, quotes, newlines, pipes, and backslashes
  const parsedCsv = parseProcurementManifest(expCsv.text);
  assert.equal(parsedCsv.format, 'csv');
  const csvScrew = parsedCsv.manifest.items.find((i) => i.partId === screwKey)!;
  assert.equal(csvScrew.notes, 'Box of 100, "Class 12.9"\nLine 2 | pipe \\ slash');
  assert.equal(csvScrew.unitPrice, 0.25);
  assert.equal(csvScrew.currency, 'USD');

  // Verify Markdown round-trip preserves escaped pipes, backslashes, newlines, AND passes verifyDigest: true
  const parsedMd = parseProcurementManifest(expMd.text, { verifyDigest: true });
  assert.equal(parsedMd.format, 'markdown');
  assert.equal(parsedMd.digestMatches, true);
  assert.equal(parsedMd.computedDigest, expMd.sha256);
  const mdScrew = parsedMd.manifest.items.find((i) => i.partId === screwKey)!;
  assert.equal(mdScrew.notes, 'Box of 100, "Class 12.9"\nLine 2 | pipe \\ slash');
  assert.throws(
    () => parseProcurementManifest(expMd.text.replace('| ordered |', '| on_hand |'), { verifyDigest: true }),
    /\[PROCUREMENT_MANIFEST_DIGEST_MISMATCH\]/,
  );

  // Restore into a brand-new document (Doc B) and verify identical remaining purchase summary
  const freshDocB: StudioDoc = deepFreeze({ ...rectanglePart(40, 20, 8) });
  const syncedB = syncProcurementManifest(freshDocB, bom, expJson1.text);
  assert.equal(syncedB.ok, true);
  assert.equal(syncedB.receipt.hasConflicts, false);

  const summaryDocA = summarizeProcurement({ doc: docA, bom }, { defaultCurrency: 'USD' });
  const summaryDocB = summarizeProcurement({ doc: syncedB.doc, bom }, { defaultCurrency: 'USD' });
  assert.deepEqual(summaryDocB, summaryDocA);
  assert.deepEqual(syncedB.summary, summaryDocA);
  assert.equal(summaryDocB.remainingToBuyRows, 1);
  assert.equal(summaryDocB.remainingToBuyQty, 2);
  assert.equal(summaryDocB.totalsByCurrency.length, 1);
  assert.equal(summaryDocB.totalsByCurrency[0].currency, 'USD');
  assert.equal(summaryDocB.totalsByCurrency[0].approvedTotalAmount, 8); // 4*0.25 + 2*3.5
  assert.equal(summaryDocB.totalsByCurrency[0].approvedRemainingToBuyAmount, 7); // 2*3.5

  // Single-row file edit changes ONLY that row
  const editedObj: ProcurementManifest = JSON.parse(expJson1.text);
  const editedItems = editedObj.items.map((row) =>
    row.partId === bearingKey ? { ...row, status: 'on_hand' as const, notes: 'Pulled from drawer B2', updatedAt: '2026-12-29' } : row,
  );
  const editedText = JSON.stringify({ ...editedObj, items: editedItems }, null, 2);
  const syncedEdit = syncProcurementManifest(syncedB.doc, bom, editedText);
  assert.equal(syncedEdit.receipt.updatedItems.length, 1);
  assert.equal(syncedEdit.receipt.updatedItems[0].partId, bearingKey);
  assert.equal(syncedEdit.summary.remainingToBuyRows, 0);
  assert.equal(syncedEdit.summary.totalsByCurrency[0].approvedRemainingToBuyAmount, 0);
});

test('procurement sync: BOM quantity growth (4 -> 6 while 4 on_hand) computes exact shortfall=2 without overwriting human notes, handles orphaned, new, and manual items', () => {
  const bomV1 = makeSampleBom({ boltQty: 4, includeBearing: true, includeMotor: false });
  const screwKey = bomLineProcurementKey(bomV1.lines[0]);
  const bearingKey = bomLineProcurementKey(bomV1.lines[1]);

  let doc: StudioDoc = { ...emptyDoc() };
  doc = setProcurementItemStatus(doc, screwKey, {
    status: 'on_hand',
    quantityFulfilled: 4,
    vendor: 'Fastenal',
    orderRef: 'INV-88',
    unitPrice: 0.5,
    currency: 'USD',
    notes: 'In stock bin A3',
    updatedAt: '2026-12-28',
  });
  doc = setProcurementItemStatus(doc, bearingKey, {
    status: 'ordered',
    quantityFulfilled: 2,
    vendor: 'SKF Direct',
    orderRef: 'PO-99',
    unitPrice: 4.0,
    currency: 'USD',
    notes: 'Already shipped',
    updatedAt: '2026-12-28',
  });

  const exportedV1 = exportProcurementManifest({ doc, bom: bomV1 }, { format: 'json' });

  // Add a manual consumable row into the plain-text manifest
  const manifestWithManual = JSON.parse(exportedV1.text);
  manifestWithManual.items.push({
    partId: 'LOCTITE-243',
    item: 'Threadlocker Blue 243',
    category: 'manual',
    quantityRequired: 1,
    status: 'to_buy',
    vendor: 'Henkel',
    unitPrice: 14.5,
    currency: 'USD',
    notes: 'Assembly adhesive',
    updatedAt: '2026-12-28',
  });

  // Design evolves: boltQty 4 -> 6, bearing removed, motor added!
  const bomV2 = makeSampleBom({ boltQty: 6, includeBearing: false, includeMotor: true });
  const frozenDoc = deepFreeze(doc);
  const res = syncProcurementManifest(frozenDoc, bomV2, JSON.stringify(manifestWithManual));

  // 1. Shortfall computed accurately without losing human 'on_hand' status or notes
  assert.equal(res.receipt.quantityChanges.length, 1);
  assert.equal(res.receipt.quantityChanges[0].partId, screwKey);
  assert.equal(res.receipt.quantityChanges[0].manifestQty, 4);
  assert.equal(res.receipt.quantityChanges[0].bomQty, 6);
  assert.equal(res.receipt.quantityChanges[0].delta, 2);
  assert.equal(res.receipt.quantityChanges[0].shortfall, 2);

  assert.equal(res.receipt.shortfalls.length, 1);
  assert.equal(res.receipt.shortfalls[0].shortfall, 2);
  assert.equal(res.receipt.shortfalls[0].estimatedCost, 1.0);

  const syncedScrew = res.manifest.items.find((i) => i.partId === screwKey)!;
  assert.equal(syncedScrew.status, 'on_hand');
  assert.equal(syncedScrew.notes, 'In stock bin A3');
  assert.equal(syncedScrew.vendor, 'Fastenal');
  assert.equal(syncedScrew.orderRef, 'INV-88');
  assert.equal(syncedScrew.quantityRequired, 6);
  assert.equal(syncedScrew.quantityFulfilled, 4);
  assert.equal(syncedScrew.shortfall, 2);

  // 2. Removed bearing reported as orphaned and preserved (not silently dropped)
  assert.equal(res.receipt.orphanedItems.length, 1);
  assert.equal(res.receipt.orphanedItems[0].partId, bearingKey);
  assert.equal(res.receipt.orphanedItems[0].status, 'ordered');
  assert.equal(res.receipt.orphanedItems[0].orderRef, 'PO-99');
  assert.equal(res.receipt.orphanedItems[0].reason, 'removed_from_bom');
  assert.equal(res.summary.orphanedRows, 1);

  // 3. New motor reported as new_item with default 'to_buy', and manual Loctite preserved
  const addedMotor = res.receipt.addedItems.find((a) => a.partId === 'MOT-NEMA17-40');
  assert.ok(addedMotor);
  assert.equal(addedMotor.kind, 'new_item');
  assert.equal(addedMotor.status, 'to_buy');

  const addedManual = res.receipt.addedItems.find((a) => a.partId === 'LOCTITE-243');
  assert.ok(addedManual);
  assert.equal(addedManual.kind, 'manual_item');
  assert.equal(res.summary.manualRows, 1);

  // 4. Remaining purchase report includes shortfall (2*$0.50) + manual ($14.50) = $15.50, and separates unpriced motor!
  assert.deepEqual(res.summary.unpricedRowIds, ['MOT-NEMA17-40']);
  assert.equal(res.summary.remainingToBuyQty, 2 + 1 + 1); // 2 screw shortfall + 1 motor + 1 loctite
  assert.equal(res.summary.totalsByCurrency[0].approvedRemainingToBuyAmount, 15.5);

  // 5. Updating quantityFulfilled from 4 -> 6 clears shortfall cleanly and logs updatedItems
  const fulfilledManifest = JSON.parse(JSON.stringify(res.manifest));
  fulfilledManifest.items = fulfilledManifest.items.map((row: { partId: string }) =>
    row.partId === screwKey ? { ...row, quantityFulfilled: 6 } : row,
  );
  const resFulfilled = syncProcurementManifest(res.doc, bomV2, JSON.stringify(fulfilledManifest));
  assert.equal(resFulfilled.receipt.shortfalls.length, 0);
  assert.equal(resFulfilled.summary.shortfallQty, 0);
  assert.ok(resFulfilled.receipt.updatedItems.some((u) => u.partId === screwKey && u.changes.some((c) => c.field === 'quantityFulfilled')));
});

test('procurement summary separates unpriced, pending approval, rejected sourcing, and mixed currencies cleanly', () => {
  const bom = makeSampleBom({ boltQty: 10, includeBearing: true, includeMotor: true });
  let doc: StudioDoc = { ...emptyDoc() };
  doc = setProcurementItemStatus(doc, 'SCR-M4-12', {
    status: 'to_buy',
    unitPrice: 0.2,
    currency: 'USD',
    sourcingApproval: 'approved',
  });
  doc = setProcurementItemStatus(doc, 'BRG-608-2RS', {
    status: 'to_buy',
    unitPrice: 5000,
    currency: 'KRW',
    sourcingApproval: 'pending',
  });
  // MOT-NEMA17-40 left unpriced (must NOT be counted as 0!)

  const summary = summarizeProcurement({ doc, bom });
  assert.equal(summary.unpricedRows, 1);
  assert.deepEqual(summary.unpricedRowIds, ['MOT-NEMA17-40']);
  assert.equal(summary.pendingApprovalRows, 1);
  assert.deepEqual(summary.pendingApprovalRowIds, ['BRG-608-2RS']);
  assert.equal(summary.mixedCurrencies, true);
  assert.deepEqual(summary.currencies, ['KRW', 'USD']);

  const krw = summary.totalsByCurrency.find((c) => c.currency === 'KRW')!;
  const usd = summary.totalsByCurrency.find((c) => c.currency === 'USD')!;
  assert.equal(usd.approvedTotalAmount, 2);
  assert.equal(usd.pendingApprovalAmount, 0);
  assert.equal(krw.approvedTotalAmount, 0);
  assert.equal(krw.pendingApprovalAmount, 10000);
  assert.equal(krw.pendingApprovalRemainingAmount, 10000);
});

test('procurement sync detects structural mismatches, stale timestamps, and 3-way concurrent edits without silent overwrite', () => {
  const bom = makeSampleBom({ boltQty: 4, includeBearing: true });
  let docBase: StudioDoc = { ...emptyDoc() };
  docBase = setProcurementItemStatus(docBase, 'SCR-M4-12', {
    status: 'to_buy',
    notes: 'Initial note',
    updatedAt: '2026-12-20',
  });
  const baseExp = exportProcurementManifest({ doc: docBase, bom });

  // Doc updated directly to 'on_hand' on Dec 29
  const docEdited = setProcurementItemStatus(docBase, 'SCR-M4-12', {
    status: 'on_hand',
    notes: 'Received in lab',
    updatedAt: '2026-12-29',
  });

  // File edited concurrently to 'ordered' with older timestamp AND altered item label
  const manifestEdited = JSON.parse(baseExp.text);
  manifestEdited.items = manifestEdited.items.map((row: { partId: string }) =>
    row.partId === 'SCR-M4-12'
      ? { ...row, item: 'Renamed Screw In File', status: 'ordered', notes: 'Ordered elsewhere', updatedAt: '2026-12-25' }
      : row,
  );

  // 1. 3-way sync with baseManifest reports concurrent_edit + bom_field_mismatch and keeps doc truth
  const synced3Way = syncProcurementManifest(docEdited, bom, JSON.stringify(manifestEdited), {
    baseManifest: baseExp.manifest,
  });
  assert.equal(synced3Way.receipt.hasConflicts, true);
  assert.ok(synced3Way.receipt.conflicts.some((c) => c.kind === 'bom_field_mismatch' && c.field === 'item'));
  assert.ok(synced3Way.receipt.conflicts.some((c) => c.kind === 'concurrent_edit' && c.field === 'status'));
  const afterScrew = synced3Way.manifest.items.find((i) => i.partId === 'SCR-M4-12')!;
  assert.equal(afterScrew.status, 'on_hand');
  assert.equal(afterScrew.item, 'socket-screw M4 × 12');

  // 2. Without baseManifest, older timestamp triggers stale_manifest_edit and preserves newer doc state
  const syncedStale = syncProcurementManifest(docEdited, bom, JSON.stringify(manifestEdited));
  assert.ok(syncedStale.receipt.conflicts.some((c) => c.kind === 'stale_manifest_edit' && c.field === 'status'));
  assert.equal(syncedStale.manifest.items.find((i) => i.partId === 'SCR-M4-12')!.status, 'on_hand');
});

test('procurement guards refuse invalid status, negative/NaN/Infinity numbers, duplicate keys, malformed CSV/JSON, digest mismatch, and prototype pollution atomically', () => {
  const bom = makeSampleBom({ boltQty: 4 });
  const doc = deepFreeze(setProcurementItemStatus(emptyDoc(), 'SCR-M4-12', {
    status: 'ordered',
    unitPrice: 0.25,
    currency: 'USD',
  }));
  const validExp = exportProcurementManifest({ doc, bom });

  // 1. Unknown status -> PROCUREMENT_STATUS_INVALID (zero partial apply)
  const badStatusJson = JSON.stringify({
    ...validExp.manifest,
    items: [
      { ...validExp.manifest.items[0], status: 'on_hand' },
      { ...validExp.manifest.items[1], status: 'shipped_maybe' },
    ],
  });
  assert.throws(() => syncProcurementManifest(doc, bom, badStatusJson), /\[PROCUREMENT_STATUS_INVALID\]/);
  assert.equal(doc.procurement?.items[0].status, 'ordered');

  // 2. Negative, fractional, NaN, Infinity quantities and prices
  assert.throws(
    () => parseProcurementManifest({ ...validExp.manifest, items: [{ ...validExp.manifest.items[0], quantityRequired: -1 }] }),
    /\[PROCUREMENT_QUANTITY_INVALID\]/,
  );
  assert.throws(
    () => parseProcurementManifest({ ...validExp.manifest, items: [{ ...validExp.manifest.items[0], quantityRequired: 1.5 }] }),
    /\[PROCUREMENT_QUANTITY_INVALID\]/,
  );
  assert.throws(
    () => parseProcurementManifest({ ...validExp.manifest, items: [{ ...validExp.manifest.items[0], quantityRequired: Number.NaN }] }),
    /\[PROCUREMENT_QUANTITY_INVALID\]/,
  );
  assert.throws(
    () => parseProcurementManifest({ ...validExp.manifest, items: [{ ...validExp.manifest.items[0], quantityFulfilled: Number.POSITIVE_INFINITY }] }),
    /\[PROCUREMENT_QUANTITY_INVALID\]/,
  );
  assert.throws(
    () => parseProcurementManifest({ ...validExp.manifest, items: [{ ...validExp.manifest.items[0], unitPrice: -0.01 }] }),
    /\[PROCUREMENT_PRICE_INVALID\]/,
  );
  assert.throws(
    () => parseProcurementManifest({ ...validExp.manifest, items: [{ ...validExp.manifest.items[0], unitPrice: Number.NaN }] }),
    /\[PROCUREMENT_PRICE_INVALID\]/,
  );
  assert.throws(
    () => parseProcurementManifest({ ...validExp.manifest, items: [{ ...validExp.manifest.items[0], unitPrice: Number.POSITIVE_INFINITY }] }),
    /\[PROCUREMENT_PRICE_INVALID\]/,
  );

  // 3. Duplicate keys in JSON and CSV
  assert.throws(
    () => parseProcurementManifest({ ...validExp.manifest, items: [validExp.manifest.items[0], validExp.manifest.items[0]] }),
    /\[PROCUREMENT_DUPLICATE_KEY\]/,
  );
  assert.throws(
    () => parseProcurementManifest('partId,quantityRequired,status\nA,2,to_buy\nA,3,ordered\n', { format: 'csv' }),
    /\[PROCUREMENT_DUPLICATE_KEY\]/,
  );

  // 4. Malformed JSON, CSV, and Markdown
  assert.throws(() => parseProcurementManifest('{not valid json'), /\[PROCUREMENT_MANIFEST_MALFORMED\]/);
  assert.throws(() => parseProcurementManifest('partId,quantityRequired,status\n"unclosed,2,to_buy', { format: 'csv' }), /\[PROCUREMENT_MANIFEST_MALFORMED\]/);
  assert.throws(() => parseProcurementManifest('partId,quantityRequired,status\nA,2\n', { format: 'csv' }), /\[PROCUREMENT_MANIFEST_MALFORMED\]/);
  assert.throws(() => parseProcurementManifest('partId,quantityRequired,status\nA,12abc,to_buy\n', { format: 'csv' }), /\[PROCUREMENT_QUANTITY_INVALID\]/);
  assert.throws(() => parseProcurementManifest('item,qty\nA,2\n', { format: 'csv' }), /\[PROCUREMENT_MANIFEST_MALFORMED\]/);
  assert.throws(() => parseProcurementManifest('| partId | status |\n| --- | --- |\n| A | to_buy |\n', { format: 'markdown' }), /\[PROCUREMENT_MANIFEST_MALFORMED\]/);

  // 5. Prototype pollution keys (__proto__, constructor, prototype) in JSON, CSV, and partId
  const protoJson = '{"schema":"barocss-procurement-manifest","version":1,"__proto__":{"polluted":true},"items":[]}';
  assert.throws(() => parseProcurementManifest(protoJson), /\[PROCUREMENT_PROTOTYPE_POLLUTION\]/);
  const ctorItemJson = JSON.stringify({
    schema: PROCUREMENT_MANIFEST_SCHEMA,
    version: 1,
    items: [{ partId: 'constructor', quantityRequired: 1, status: 'to_buy' }],
  });
  assert.throws(() => parseProcurementManifest(ctorItemJson), /\[PROCUREMENT_PROTOTYPE_POLLUTION\]/);
  assert.throws(
    () => parseProcurementManifest('partId,quantityRequired,status,__proto__\nA,1,to_buy,x\n', { format: 'csv' }),
    /\[PROCUREMENT_PROTOTYPE_POLLUTION\]/,
  );
  assert.throws(() => setProcurementItemStatus(doc, '__proto__', { status: 'ordered' }), /\[PROCUREMENT_PROTOTYPE_POLLUTION\]/);

  // 6. Strict SHA-256 digest mismatch verification
  const tampered = validExp.text.replace('"ordered"', '"on_hand"');
  assert.throws(() => parseProcurementManifest(tampered, { verifyDigest: true }), /\[PROCUREMENT_MANIFEST_DIGEST_MISMATCH\]/);

  // 7. readStudioDoc validates persisted doc.procurement on load
  const badDocRaw = JSON.stringify({
    ...emptyDoc(),
    procurement: { version: 1, items: [{ partId: 'P1', status: 'bogus_status' }] },
  });
  const readBad = readStudioDoc(badDocRaw);
  assert.ok('error' in readBad);
  assert.match(readBad.error, /invalid status/i);
});

test('doc.procurement survives carryOver, deleteFeature, moveFeature, duplicateBody, replaceRange, and readStudioDoc round-trip', () => {
  let base = rectanglePart(40, 20, 8);
  base = withNode(withNode(base, { kind: 'sketch', profile: 'rectangle', min: [60, 0], max: [70, 10] }), { kind: 'extrude', sketch: 2, height: 5 });
  const doc = setProcurementItemStatus(base, 'part:plate', {
    status: 'ordered',
    quantityFulfilled: 2,
    unitPrice: 12.5,
    currency: 'USD',
    vendor: 'Acme',
    orderRef: 'PO-55',
    notes: 'Survives document rebuilds',
    updatedAt: '2026-12-29',
  });

  const was: StudioDoc = { format: doc.format, schema: doc.schema, units: doc.units, parameters: doc.parameters, nodes: doc.nodes, outputs: doc.outputs, nextId: doc.nextId };
  const carried = carryOver(withNode(was, { kind: 'translate', parent: { node: 3, side: 'solid' }, offset: [1, 0, 0] }), was, doc);
  assert.deepEqual(carried.procurement, doc.procurement);

  const del = deleteFeature(doc, 3);
  assert.ok('doc' in del);
  assert.deepEqual(del.doc.procurement, doc.procurement);

  const moved = moveFeature(doc, 3, -1);
  assert.ok('doc' in moved);
  assert.deepEqual(moved.doc.procurement, doc.procurement);

  const dup = duplicateBody(doc, { node: 3, side: 'solid' }, [0, 30, 0]);
  assert.deepEqual(dup.doc.procurement, doc.procurement);

  const rep = replaceRange(doc, 2, 2, [
    { kind: 'sketch', profile: 'rectangle', min: [60, 0], max: [72, 10] },
    { kind: 'extrude', sketch: 2, height: 5 },
  ]);
  assert.deepEqual(rep.procurement, doc.procurement);

  const read = readStudioDoc(JSON.stringify(doc));
  assert.ok('doc' in read);
  assert.deepEqual(read.doc.procurement, doc.procurement);
});
