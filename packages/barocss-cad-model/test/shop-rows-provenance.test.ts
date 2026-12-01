import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { resolveShopRows, type ShopRowKind } from '../src/engine/shopRows';
import { rowSupplies, validRowSupplies, type RowKind, type RowSupply } from '../src/engine/rowSources';
import type { RowFileSource } from '../src/engine/rowFiles';

function fileSource(filename: string, turn = 1): RowFileSource {
  return { filename, sha256: filename.padEnd(64, 'a').slice(0, 64), suppliedBy: 'person', turn };
}

function stockRow(id: string, width = 100, source = 'shop') {
  return { id, kind: 'block' as const, size: [width, 80, 20] as [number, number, number], source };
}

function bearingRow(id: string, width = 14, source = 'shop') {
  return {
    id, designation: id, bore: 20, outside: 47, width, chamfer: 1,
    daMin: 25, daMax: 26.5, DaMax: 42, raMax: 1,
    boreDeviation: [0, -0.01] as [number, number], source,
  };
}

test('root provenance distinguishes matched, changed, not-recorded, and multi-row fileSources', () => {
  const file = fileSource('root-rows.json', 1);
  const matchedStock = stockRow('S-matched', 100);
  const changedStockBefore = stockRow('S-changed', 100);
  const changedStockAfter = stockRow('S-changed', 120);
  const unrecordedStock = stockRow('S-none', 150);
  const fitTable = {
    id: 'F-multi',
    rows: [
      { class: 'H7', over: 10, upTo: 18, upper: 0.018, lower: 0, estimate: true as const },
      { class: 'g6', over: 10, upTo: 18, upper: -0.006, lower: -0.017, estimate: true as const },
    ],
  };

  const matchedReceipts = rowSupplies('stock', matchedStock, file);
  const staleReceipts = rowSupplies('stock', changedStockBefore, file);
  const fitReceipts = rowSupplies('fits', fitTable, file);

  const doc: StudioDoc = {
    ...emptyDoc(),
    machining: { version: 1, stock: [matchedStock, changedStockAfter, unrecordedStock] },
    fits: { version: 1, tables: [fitTable] },
    rowSources: { version: 1, rows: [...matchedReceipts, ...staleReceipts, ...fitReceipts] },
  };
  const before = JSON.stringify(doc);

  const view = resolveShopRows(doc);
  assert.equal(JSON.stringify(doc), before, 'input document must remain immutable');

  const byId = new Map(view.provenance.map(p => [`${p.kind}:${p.id}`, p]));
  assert.deepEqual(byId.get('machining-stock:S-matched'), {
    kind: 'machining-stock',
    id: 'S-matched',
    origin: 'local',
    fileSourceStatus: 'matched',
    fileSources: matchedReceipts,
  });

  const changedEntry = byId.get('machining-stock:S-changed')!;
  assert.deepEqual(changedEntry, {
    kind: 'machining-stock',
    id: 'S-changed',
    origin: 'local',
    fileSourceStatus: 'changed',
  });
  assert.equal('fileSources' in changedEntry, false, 'changed row must not expose fileSources key');

  const noneEntry = byId.get('machining-stock:S-none')!;
  assert.deepEqual(noneEntry, {
    kind: 'machining-stock',
    id: 'S-none',
    origin: 'local',
    fileSourceStatus: 'not-recorded',
  });
  assert.equal('fileSources' in noneEntry, false, 'not-recorded row must not expose fileSources key');

  assert.deepEqual(byId.get('fit:F-multi'), {
    kind: 'fit',
    id: 'F-multi',
    origin: 'local',
    fileSourceStatus: 'matched',
    fileSources: fitReceipts,
  });
  assert.equal(byId.get('fit:F-multi')!.fileSources!.length, 2);
});

test('inherited vs override vs local provenance resolves fileSourceStatus from the owning sourceDoc', () => {
  const parentFile = fileSource('parent.json', 1);
  const childFile = fileSource('child.json', 2);

  // Parent rows:
  const pInheritedMatched = stockRow('inh-matched', 100, 'parent');
  const pInheritedChangedOld = stockRow('inh-changed', 100, 'parent');
  const pInheritedChangedNow = stockRow('inh-changed', 115, 'parent');
  const pInheritedNone = stockRow('inh-none', 100, 'parent');
  const pOverriddenByMatched = stockRow('ovr-matched', 100, 'parent');
  const pOverriddenByChanged = stockRow('ovr-changed', 100, 'parent');
  const pOverriddenByNone = stockRow('ovr-none', 100, 'parent');

  // Child rows:
  const cOvrMatched = stockRow('ovr-matched', 200, 'child');
  const cOvrChangedOld = stockRow('ovr-changed', 200, 'child');
  const cOvrChangedNow = stockRow('ovr-changed', 225, 'child');
  const cOvrNone = stockRow('ovr-none', 200, 'child');
  const cLocalMatched = stockRow('loc-matched', 300, 'child');
  const cLocalChangedOld = stockRow('loc-changed', 300, 'child');
  const cLocalChangedNow = stockRow('loc-changed', 335, 'child');
  const cLocalNone = stockRow('loc-none', 300, 'child');

  const parentReceipts: RowSupply[] = [
    ...rowSupplies('stock', pInheritedMatched, parentFile),
    ...rowSupplies('stock', pInheritedChangedOld, parentFile),
    ...rowSupplies('stock', pOverriddenByMatched, parentFile),
    ...rowSupplies('stock', pOverriddenByChanged, parentFile),
    ...rowSupplies('stock', pOverriddenByNone, parentFile),
  ];
  const childReceipts: RowSupply[] = [
    ...rowSupplies('stock', cOvrMatched, childFile),
    ...rowSupplies('stock', cOvrChangedOld, childFile),
    ...rowSupplies('stock', cLocalMatched, childFile),
    ...rowSupplies('stock', cLocalChangedOld, childFile),
  ];

  const parent: StudioDoc = {
    ...emptyDoc(),
    machining: {
      version: 1,
      stock: [
        pInheritedMatched,
        pInheritedChangedNow,
        pInheritedNone,
        pOverriddenByMatched,
        pOverriddenByChanged,
        pOverriddenByNone,
      ],
    },
    rowSources: { version: 1, rows: parentReceipts },
  };

  const child: StudioDoc = {
    ...emptyDoc(),
    machining: {
      version: 1,
      stock: [
        cOvrMatched,
        cOvrChangedNow,
        cOvrNone,
        cLocalMatched,
        cLocalChangedNow,
        cLocalNone,
      ],
    },
    rowSources: { version: 1, rows: childReceipts },
  };

  const snapshot = JSON.stringify({ parent, child });
  const view = resolveShopRows(child, parent);
  assert.equal(JSON.stringify({ parent, child }), snapshot);

  const byId = new Map(view.provenance.map(p => [p.id, p]));
  assert.deepEqual(
    view.provenance.map(p => p.id),
    ['inh-matched', 'inh-changed', 'inh-none', 'ovr-matched', 'ovr-changed', 'ovr-none', 'loc-matched', 'loc-changed', 'loc-none'],
    'provenance ordering matches parent-first then local-only order',
  );

  // Inherited rows check parent.rowSources
  assert.equal(byId.get('inh-matched')!.origin, 'inherited');
  assert.equal(byId.get('inh-matched')!.fileSourceStatus, 'matched');
  assert.equal(byId.get('inh-matched')!.fileSources?.[0].file.filename, 'parent.json');

  assert.equal(byId.get('inh-changed')!.origin, 'inherited');
  assert.equal(byId.get('inh-changed')!.fileSourceStatus, 'changed');
  assert.equal('fileSources' in byId.get('inh-changed')!, false);

  assert.equal(byId.get('inh-none')!.origin, 'inherited');
  assert.equal(byId.get('inh-none')!.fileSourceStatus, 'not-recorded');
  assert.equal('fileSources' in byId.get('inh-none')!, false);

  // Override rows check child.rowSources (not parent.rowSources!)
  assert.equal(byId.get('ovr-matched')!.origin, 'override');
  assert.equal(byId.get('ovr-matched')!.fileSourceStatus, 'matched');
  assert.equal(byId.get('ovr-matched')!.fileSources?.[0].file.filename, 'child.json');

  assert.equal(byId.get('ovr-changed')!.origin, 'override');
  assert.equal(byId.get('ovr-changed')!.fileSourceStatus, 'changed');
  assert.equal('fileSources' in byId.get('ovr-changed')!, false);

  assert.equal(byId.get('ovr-none')!.origin, 'override');
  assert.equal(byId.get('ovr-none')!.fileSourceStatus, 'not-recorded', 'parent receipt must not mark an unrecorded child override as changed');
  assert.equal('fileSources' in byId.get('ovr-none')!, false);

  // Local rows check child.rowSources
  assert.equal(byId.get('loc-matched')!.origin, 'local');
  assert.equal(byId.get('loc-matched')!.fileSourceStatus, 'matched');
  assert.equal(byId.get('loc-matched')!.fileSources?.[0].file.filename, 'child.json');

  assert.equal(byId.get('loc-changed')!.origin, 'local');
  assert.equal(byId.get('loc-changed')!.fileSourceStatus, 'changed');
  assert.equal('fileSources' in byId.get('loc-changed')!, false);

  assert.equal(byId.get('loc-none')!.origin, 'local');
  assert.equal(byId.get('loc-none')!.fileSourceStatus, 'not-recorded');
  assert.equal('fileSources' in byId.get('loc-none')!, false);
});

test('parent with only stale receipts and child with no rowSources still marks inherited rows as changed', () => {
  const parentFile = fileSource('stale-parent.json', 1);
  const oldRow = bearingRow('6204', 14);
  const editedRow = bearingRow('6204', 16);
  const parent: StudioDoc = {
    ...emptyDoc(),
    bearings: { version: 1, rows: [editedRow] },
    rowSources: { version: 1, rows: rowSupplies('bearings', oldRow, parentFile) },
  };
  const child = emptyDoc();

  const view = resolveShopRows(child, parent);
  assert.equal(view.doc.rowSources, undefined);
  assert.deepEqual(view.provenance, [{
    kind: 'bearing',
    id: '6204',
    origin: 'inherited',
    fileSourceStatus: 'changed',
  }]);
});

test('shallow StudioDoc shell caching preserves exact outputs and invalidates on catalogue or node bendTable edits', () => {
  const file = fileSource('cached.json', 1);
  const rowA = bearingRow('6204', 14);
  const rowB = bearingRow('6205', 15);
  const stockA = stockRow('B1', 100);

  // 1. Without rowSources
  const doc1: StudioDoc = {
    ...emptyDoc(),
    machining: { version: 1, stock: [stockA] },
    bearings: { version: 1, rows: [rowA, rowB] },
  };
  const shell1: StudioDoc = { ...doc1, parameters: { k: 1 } };
  const shell2: StudioDoc = { ...doc1, parameters: { k: 2 } };
  const v1 = resolveShopRows(shell1);
  const v2 = resolveShopRows(shell2);
  assert.equal(v1.doc, shell1);
  assert.equal(v2.doc, shell2);
  assert.deepEqual(v1.provenance, v2.provenance);
  assert.equal(v1.provenance, v2.provenance, 'unchanged root catalogues reuse cached provenance');

  // Modifying one catalogue invalidates cache
  const updated: StudioDoc = { ...doc1, bearings: { version: 1, rows: [rowA] } };
  const vUpdated = resolveShopRows(updated);
  assert.equal(vUpdated.provenance.length, 2);

  // 2. With rowSources including a sheet bendTable in nodes
  const bendTable = {
    id: 'bend-1',
    sources: [{ id: 'shop', label: 'shop' }],
    rows: [{ thickness: 2, radius: 3, angle: 90, deduction: 4.2, source: 'shop' }],
  };
  const withBend = withNode(doc1, {
    kind: 'sheet-contour',
    path: [[0, 0], [50, 0], [50, 35]],
    side: 'left',
    width: 20,
    thickness: 2,
    bendRadius: 3,
    bendTable,
  });
  const docSupplied: StudioDoc = {
    ...withBend,
    rowSources: {
      version: 1,
      rows: [
        ...rowSupplies('bearings', rowA, file),
        ...rowSupplies('bend', bendTable, file),
      ],
    },
  };
  const s1 = resolveShopRows({ ...docSupplied, parameters: { p: 1 } });
  const s2 = resolveShopRows({ ...docSupplied, parameters: { p: 2 } });
  assert.deepEqual(s1.provenance, s2.provenance);
  assert.equal(s1.provenance, s2.provenance);
  assert.deepEqual(validRowSupplies(s1.doc), validRowSupplies(s2.doc));
  assert.equal(validRowSupplies(s1.doc).length, 2);

  // Removing the bend node must invalidate doc.rowSources (bend receipt drops)
  const noBend: StudioDoc = { ...docSupplied, nodes: [] };
  const sNoBend = resolveShopRows(noBend);
  assert.equal(validRowSupplies(sNoBend.doc).length, 1);
  assert.equal(validRowSupplies(sNoBend.doc)[0].kind, 'bearings');

  // Empty defined rowSources preserves new-doc allocation parity
  const emptyRowSources: StudioDoc = { ...doc1, rowSources: { version: 1, rows: [] } };
  const e1 = resolveShopRows(emptyRowSources);
  const e2 = resolveShopRows({ ...emptyRowSources, parameters: { x: 1 } });
  assert.notEqual(e1.doc, emptyRowSources);
  assert.deepEqual(e1.doc.rowSources, { version: 1, rows: [] });
  assert.deepEqual(e2.doc.rowSources, { version: 1, rows: [] });
});

test('same row id across different ShopRowKinds never collides in provenance lookup', () => {
  const file = fileSource('same-id.json', 1);
  const sharedStock = stockRow('shared-id', 100);
  const sharedBearingOld = bearingRow('shared-id', 14);
  const sharedBearingEdited = bearingRow('shared-id', 18);
  const sharedSection = {
    id: 'shared-id',
    name: 'RHS',
    source: 'shop',
    section: { kind: 'rect-tube' as const, width: 40, height: 40, wall: 3, outerRadius: 0 },
  };

  const doc: StudioDoc = {
    ...emptyDoc(),
    machining: { version: 1, stock: [sharedStock] },
    bearings: { version: 1, rows: [sharedBearingEdited] },
    frames: { version: 1, sections: [sharedSection] },
    rowSources: {
      version: 1,
      rows: [
        ...rowSupplies('stock', sharedStock, file),
        ...rowSupplies('bearings', sharedBearingOld, file),
      ],
    },
  };

  const view = resolveShopRows(doc);
  const byKind = new Map<ShopRowKind, (typeof view.provenance)[number]>(view.provenance.map(p => [p.kind, p]));
  assert.equal(byKind.get('machining-stock')!.fileSourceStatus, 'matched');
  assert.equal(byKind.get('machining-stock')!.fileSources!.length, 1);
  assert.equal(byKind.get('bearing')!.fileSourceStatus, 'changed');
  assert.equal('fileSources' in byKind.get('bearing')!, false);
  assert.equal(byKind.get('section')!.fileSourceStatus, 'not-recorded');
  assert.equal('fileSources' in byKind.get('section')!, false);
});

test('all 12 shop row kinds resolve exact provenance on large catalogues', () => {
  const file = fileSource('all-kinds.json', 1);
  const perKind = 20;
  const stock = Array.from({ length: perKind }, (_, i) => stockRow(`id-${i}`, 100 + i));
  const frameStock = Array.from({ length: perKind }, (_, i) => ({ id: `id-${i}`, length: 6000 + i, count: 2, section: 'RHS', source: 'shop' }));
  const sections = Array.from({ length: perKind }, (_, i) => ({
    id: `id-${i}`, name: `RHS ${i}`, source: 'shop',
    section: { kind: 'rect-tube' as const, width: 40 + i, height: 40, wall: 3, outerRadius: 0 },
  }));
  const fits = Array.from({ length: perKind }, (_, i) => ({
    id: `id-${i}`, rows: [{ class: 'H7', over: 10 + i, upTo: 18 + i, upper: 0.018, lower: 0, estimate: true as const }],
  }));
  const bearings = Array.from({ length: perKind }, (_, i) => bearingRow(`id-${i}`, 14 + i));
  const orings = Array.from({ length: perKind }, (_, i) => ({ id: `id-${i}`, dash: `2-${200 + i}`, insideDiameter: 20 + i, crossSection: 3.53, source: 'shop' }));
  const rings = Array.from({ length: perKind }, (_, i) => ({ id: `id-${i}`, designation: `R-${i}`, shaftDiameter: 20 + i, grooveDiameter: 19 + i, grooveWidth: 1.3, source: 'shop' }));
  const drives = Array.from({ length: perKind }, (_, i) => ({ kind: 'chain' as const, id: `id-${i}`, pitch: 12.7 + i * 0.1, rollerDiameter: 8.51, innerWidth: 7.75, plateHeight: 11.8, estimate: true as const }));
  const connectors = Array.from({ length: perKind }, (_, i) => ({
    id: `id-${i}`, name: `USB-${i}`,
    opening: { shape: 'stadium' as const, width: 8.34, height: 2.56, depth: 6.2 },
    body: { shape: 'stadium' as const, width: 8.25, height: 2.4, length: 6.51 },
    keepOut: { margin: 1, depth: 15 }, source: 'shop',
  }));
  const fastenerSizes = Array.from({ length: perKind }, (_, i) => {
    const d = 3 + i;
    return {
      id: `M${d}`, d, pitch: 0.5 + i * 0.1, s: d * 1.6, k: d * 0.7, m: d * 0.8,
      dk: d * 1.5, ks: d, socket: d * 0.8, wd1: d + 0.4, wd2: d * 2, wh: 1.6,
      cdk: d * 2, ck: d * 0.5, csocket: d * 0.6, tap: d - 0.5,
      lengths: [10, 16, 20], capLengths: [10, 16, 20], cskLengths: [10, 16, 20],
      clearance: [d + 0.2, d + 0.4, d + 0.6] as [number, number, number],
      source: 'shop',
    };
  });
  const castingRules = Array.from({ length: perKind }, (_, i) => ({
    id: `id-${i}`, process: 'sand-casting' as const, key: `wallMin${i}`, value: 3 + i * 0.1,
    unit: 'mm', description: `Min wall ${i}`, source: 'shop',
  }));
  const mounts = Array.from({ length: perKind }, (_, i) => ({
    id: `id-${i}`, type: 'motor' as const,
    holes: { pattern: 'square' as const, spacing: 31 + i, diameter: 3.5 },
    shaft: 5 + i * 0.5, shaftHeight: 20, clearance: 0.5, source: 'shop',
  }));

  const receipts: RowSupply[] = [];
  const addReceipts = (kind: RowKind, list: readonly { id: string; rows?: readonly unknown[] }[]) => {
    // 0..9 matched, 10..14 changed (stale), 15..19 not-recorded
    for (let i = 0; i < list.length; i++) {
      if (i < 10) receipts.push(...rowSupplies(kind, list[i], file));
      else if (i < 15) receipts.push({ kind, id: list[i].id, file, fingerprint: `${kind}:stale-${i}` });
    }
  };
  addReceipts('stock', stock);
  addReceipts('frame-stock', frameStock);
  addReceipts('sections', sections);
  addReceipts('fits', fits);
  addReceipts('bearings', bearings);
  addReceipts('orings', orings);
  addReceipts('rings', rings);
  addReceipts('drives', drives);
  addReceipts('connectors', connectors);
  addReceipts('fastener-sizes', fastenerSizes);
  addReceipts('casting-rules', castingRules);
  addReceipts('mounts', mounts);

  const doc: StudioDoc = {
    ...emptyDoc(),
    machining: { version: 1, stock },
    frames: { version: 1, stock: frameStock, sections },
    fits: { version: 1, tables: fits },
    bearings: { version: 1, rows: bearings },
    orings: { version: 1, rows: orings },
    rings: { version: 1, rows: rings },
    drives: { version: 1, rows: drives },
    connectors: { version: 1, rows: connectors },
    fastenerSizes: { version: 1, rows: fastenerSizes },
    castingRules: { version: 1, rows: castingRules },
    mounts: { version: 1, rows: mounts },
    rowSources: { version: 1, rows: receipts },
  };

  const view = resolveShopRows(doc);
  assert.equal(view.provenance.length, perKind * 12);

  let matchedCount = 0;
  let changedCount = 0;
  let notRecordedCount = 0;
  for (const p of view.provenance) {
    if (p.fileSourceStatus === 'matched') {
      matchedCount++;
      assert.ok(p.fileSources && p.fileSources.length >= 1);
    } else if (p.fileSourceStatus === 'changed') {
      changedCount++;
      assert.equal('fileSources' in p, false);
    } else if (p.fileSourceStatus === 'not-recorded') {
      notRecordedCount++;
      assert.equal('fileSources' in p, false);
    }
  }
  assert.equal(matchedCount, 120);
  assert.equal(changedCount, 60);
  assert.equal(notRecordedCount, 60);
});
