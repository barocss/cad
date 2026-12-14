import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AssemblyStreamingCache,
  LazyExactBrepLoader,
  MemoryOutOfCoreChunkStore,
  OpfsOutOfCoreChunkStore,
  PlmVault,
  exportBomToCsv,
  exportBomToErpJson,
} from '../src/index.ts';

test('#3805: exportBomToErpJson serializes all items by default and supports explicit maxItems + truncated/totalItemCount metadata', () => {
  const vault = new PlmVault();
  const children = [];
  for (let i = 0; i < 40; i++) {
    const pid = `PART-${String(i).padStart(3, '0')}`;
    vault.addRevision({
      partId: pid,
      revision: 'A',
      name: `Part ${i}`,
      unitMassG: 10 + i,
      unitCostUsd: 1.5,
      processCategory: 'cnc',
      children: [],
      requiredApprovals: 1,
    });
    children.push({ partId: pid, revision: 'A', qty: 1 });
  }
  vault.addRevision({
    partId: 'TOP-40',
    revision: 'A',
    name: 'Top 40-Part Assembly',
    unitMassG: 100,
    unitCostUsd: 25,
    processCategory: 'assembly',
    children,
    requiredApprovals: 1,
  });

  const report = vault.computeRollupBom('TOP-40', 'A');
  assert.equal(report.uniquePartCount, 41);

  // Default: zero silent truncation
  const full = JSON.parse(exportBomToErpJson(report));
  assert.equal(full.totalItemCount, 41);
  assert.equal(full.truncated, false);
  assert.equal(full.items.length, 41);
  const sumCost = Math.round(full.items.reduce((acc, it) => acc + it.totalCostUsd, 0) * 100) / 100;
  assert.equal(sumCost, full.summary.totalCostUsd);

  // Explicit cap reports truncated=true and exact totalItemCount
  const capped = JSON.parse(exportBomToErpJson(report, { maxItems: 10 }));
  assert.equal(capped.totalItemCount, 41);
  assert.equal(capped.truncated, true);
  assert.equal(capped.items.length, 10);

  // Exact boundary cap reports truncated=false
  const exact = JSON.parse(exportBomToErpJson(report, { maxItems: 41 }));
  assert.equal(exact.totalItemCount, 41);
  assert.equal(exact.truncated, false);
  assert.equal(exact.items.length, 41);

  // Zero cap reports truncated=true on non-empty BOM
  const zero = JSON.parse(exportBomToErpJson(report, { maxItems: 0 }));
  assert.equal(zero.totalItemCount, 41);
  assert.equal(zero.truncated, true);
  assert.equal(zero.items.length, 0);

  // Invalid maxItems rejected explicitly
  assert.throws(() => exportBomToErpJson(report, { maxItems: -1 }), RangeError);
  assert.throws(() => exportBomToErpJson(report, { maxItems: Number.NaN }), RangeError);
  assert.throws(() => exportBomToErpJson(report, { maxItems: Number.POSITIVE_INFINITY }), RangeError);
});

test('#3806: PlmVault fixes unused-part ECO delta (0 not 1), fromRevision filtering, WIP reverse-index pruning, direct vs extended BOM qty, and RFC 4180 CSV escaping', () => {
  const vault = new PlmVault();
  vault.addRevision({
    partId: 'BOLT-Q',
    revision: 'A',
    name: '1/4" Hex Bolt, "Stainless"',
    unitMassG: 10,
    unitCostUsd: 0.5,
    processCategory: 'cots',
    children: [],
    requiredApprovals: 1,
  });
  vault.addRevision({
    partId: 'BOLT-Q',
    revision: 'B',
    name: '1/4" Hex Bolt Rev B',
    unitMassG: 15,
    unitCostUsd: 0.8,
    processCategory: 'cots',
    children: [],
    requiredApprovals: 1,
  });
  vault.addRevision({
    partId: 'WASHER-OLD',
    revision: 'A',
    name: 'Removed Washer',
    unitMassG: 3,
    unitCostUsd: 0.1,
    processCategory: 'cots',
    children: [],
    requiredApprovals: 1,
  });
  vault.addRevision({
    partId: 'SUB-1',
    revision: 'A',
    name: 'Subassembly 1',
    unitMassG: 50,
    unitCostUsd: 5,
    processCategory: 'assembly',
    children: [
      { partId: 'BOLT-Q', revision: 'A', qty: 4 },
      { partId: 'WASHER-OLD', revision: 'A', qty: 2 },
    ],
    requiredApprovals: 1,
  });
  vault.addRevision({
    partId: 'TOP-USED',
    revision: 'A',
    name: 'Top Used Assembly',
    unitMassG: 200,
    unitCostUsd: 20,
    processCategory: 'assembly',
    children: [
      { partId: 'SUB-1', revision: 'A', qty: 3 },
      { partId: 'BOLT-Q', revision: 'B', qty: 5 },
    ],
    requiredApprovals: 1,
  });
  vault.addRevision({
    partId: 'TOP-UNRELATED',
    revision: 'A',
    name: 'Unrelated Assembly',
    unitMassG: 300,
    unitCostUsd: 30,
    processCategory: 'assembly',
    children: [],
    requiredApprovals: 1,
  });

  // 1. Direct qty vs cumulative extendedQty across 3 levels (TOP-USED -> 3x SUB-1 -> 4x BOLT-Q@A = 12 extended)
  const rollup = vault.computeRollupBom('TOP-USED', 'A');
  const boltALine = rollup.indentedEbom.find((l) => l.partId === 'BOLT-Q' && l.revision === 'A');
  assert.ok(boltALine);
  assert.equal(boltALine.level, 2);
  assert.equal(boltALine.qty, 4, 'direct child qty must be preserved (4, not 12)');
  assert.equal(boltALine.extendedQty, 12, 'cumulative extendedQty must be 3 * 4 = 12');

  // 2. ECO impact on unrelated assembly returns 0 usage & 0 deltas (not fallback 1!)
  const unrelatedEco = vault.analyzeEcoImpact('ECO-UNREL', 'BOLT-Q', 'A', 'B', 'TOP-UNRELATED', 'A');
  assert.equal(unrelatedEco.totalUsageInTopQty, 0);
  assert.equal(unrelatedEco.deltaAssemblyMassG, 0);
  assert.equal(unrelatedEco.deltaAssemblyCostUsd, 0);

  // 3. ECO impact filters strictly by partId AND fromRevision (counts 12x BOLT-Q@A, ignores 5x BOLT-Q@B)
  const usedEco = vault.analyzeEcoImpact('ECO-USED', 'BOLT-Q', 'A', 'B', 'TOP-USED', 'A');
  assert.equal(usedEco.totalUsageInTopQty, 12);
  assert.equal(usedEco.deltaAssemblyMassG, 60); // (15 - 10) * 12
  assert.equal(usedEco.deltaAssemblyCostUsd, 3.6); // (0.8 - 0.5) * 12

  // 4. Overwriting WIP revision prunes stale reverseParentIndex edges for removed children
  assert.deepEqual(vault.whereUsedImpact('WASHER-OLD').directParents, ['SUB-1']);
  vault.addRevision({
    partId: 'SUB-1',
    revision: 'A',
    name: 'Subassembly 1 (washer removed)',
    unitMassG: 50,
    unitCostUsd: 5,
    processCategory: 'assembly',
    children: [{ partId: 'BOLT-Q', revision: 'A', qty: 4 }],
    requiredApprovals: 1,
  });
  assert.deepEqual(vault.whereUsedImpact('WASHER-OLD').directParents, []);
  assert.deepEqual(vault.whereUsedImpact('WASHER-OLD').allImpactedParts, []);
  assert.deepEqual(vault.whereUsedImpact('BOLT-Q').directParents.sort(), ['SUB-1', 'TOP-USED']);

  // Multi-revision parent: overwriting WIP Rev B to drop BOLT-Q must NOT prune SUB-1 while Rev A still uses BOLT-Q
  vault.addRevision({
    partId: 'SUB-1',
    revision: 'B',
    name: 'Subassembly 1 Rev B',
    unitMassG: 50,
    unitCostUsd: 5,
    processCategory: 'assembly',
    children: [{ partId: 'BOLT-Q', revision: 'B', qty: 2 }],
    requiredApprovals: 1,
  });
  vault.addRevision({
    partId: 'SUB-1',
    revision: 'B',
    name: 'Subassembly 1 Rev B (bolt removed)',
    unitMassG: 50,
    unitCostUsd: 5,
    processCategory: 'assembly',
    children: [],
    requiredApprovals: 1,
  });
  assert.ok(vault.whereUsedImpact('BOLT-Q').directParents.includes('SUB-1'), 'Rev A still references BOLT-Q');

  // 5. RFC 4180 CSV escaping for embedded double quotes
  const csv = exportBomToCsv(rollup);
  assert.ok(
    csv.includes('"1/4"" Hex Bolt, ""Stainless"""'),
    `expected RFC 4180 doubled quotes in CSV, got:\n${csv}`,
  );
});

test('#3807: LazyExactBrepLoader verifies cache admission before pinning/storing and evicts own coarse LODs cleanly', async () => {
  // Case 1: Cache budget saturated by pinned part -> loadExact must return null, NOT pin, NOT leak residentExact
  const store1 = new MemoryOutOfCoreChunkStore();
  const cache1 = new AssemblyStreamingCache({ memoryBudgetBytes: 8192 });
  cache1.commitLoadedChunk('pinned_holder', 0, 6144);
  cache1.pinDefinition('pinned_holder');
  await store1.putChunk(AssemblyStreamingCache.chunkKey('over_budget_part', 0, 'definition'), new Uint8Array(4096));

  const loader1 = new LazyExactBrepLoader(store1, cache1, (b) => ({ len: b.byteLength }));
  const rejected = await loader1.loadExact('over_budget_part');
  assert.equal(rejected, null, 'must return null when cache rejects LOD0 over budget');
  assert.equal(loader1.loadedCount, 0, 'must not leak rejected payload into residentExact');
  assert.equal(cache1.getStats().pinnedDefinitionCount, 1, 'must not leak permanent pin on budget rejection');
  assert.equal(cache1.hasChunk('over_budget_part', 0, 'definition'), false);

  // Case 2: Definition has coarse LOD2 occupying 6 KiB of 8 KiB budget -> loadExact(4 KiB LOD0) MUST succeed by evicting its own LOD2 BEFORE pinning!
  const store2 = new MemoryOutOfCoreChunkStore();
  const cache2 = new AssemblyStreamingCache({ memoryBudgetBytes: 8192 });
  cache2.commitLoadedChunk('upgraded_part', 2, 6144);
  await store2.putChunk(AssemblyStreamingCache.chunkKey('upgraded_part', 0, 'definition'), new Uint8Array(4096));

  const loader2 = new LazyExactBrepLoader(store2, cache2, (b) => ({ len: b.byteLength }));
  const admitted = await loader2.loadExact('upgraded_part');
  assert.ok(admitted !== null, 'must admit LOD0 by evicting own unpinned LOD2 before pinning');
  assert.equal(admitted.byteSize, 4096);
  assert.equal(admitted.fromCache, false);
  assert.equal(loader2.loadedCount, 1);
  assert.equal(cache2.hasChunk('upgraded_part', 0, 'definition'), true);
  assert.equal(cache2.getStats().pinnedDefinitionCount, 1);
  assert.equal(cache2.getStats().usedBytes, 4096);

  // Second call hits resident cache
  const cached = await loader2.loadExact('upgraded_part');
  assert.equal(cached?.fromCache, true);

  loader2.releaseExact('upgraded_part');
  assert.equal(loader2.loadedCount, 0);
  assert.equal(cache2.getStats().pinnedDefinitionCount, 0);
});

test('#3807: OpfsOutOfCoreChunkStore uses collision-free reversible key encoding with exact listKeys -> getChunk round-trip', async () => {
  // Mock OPFS directory backed by an in-memory Map keyed by raw filename
  const files = new Map();
  const mockDir = {
    async getFileHandle(name, opts) {
      if (!files.has(name)) {
        if (!opts?.create) throw new Error(`NotFoundError: ${name}`);
        files.set(name, new Uint8Array(0));
      }
      return {
        async getFile() {
          const buf = files.get(name);
          return { async arrayBuffer() { return buf.slice().buffer; } };
        },
        async createWritable() {
          let pending = new Uint8Array(0);
          return {
            async write(data) { pending = data.slice(); },
            async close() { files.set(name, pending); },
          };
        },
      };
    },
    async removeEntry(name) {
      if (!files.has(name)) throw new Error(`NotFoundError: ${name}`);
      files.delete(name);
    },
    async *keys() {
      for (const k of files.keys()) yield k;
    },
  };

  const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      storage: {
        async getDirectory() {
          return { async getDirectoryHandle() { return mockDir; } };
        },
      },
    },
  });

  try {
    const opfs = new OpfsOutOfCoreChunkStore('test-opfs-3807');
    const pairs = [
      ['part_1@L0', new Uint8Array([1, 2, 3])],
      ['part_1_L0', new Uint8Array([4, 5, 6, 7])],
      ['part_1%40L0', new Uint8Array([8, 9])],
      ['asm/sub:part*1@P3', new Uint8Array([10, 11, 12])],
      ['브라켓_01@L0', new Uint8Array([13, 14])],
    ];

    for (const [k, v] of pairs) {
      await opfs.putChunk(k, v);
    }

    // All 5 keys must map to 5 distinct safe filenames (zero collisions!)
    assert.equal(files.size, pairs.length);
    for (const fileName of files.keys()) {
      assert.match(fileName, /^[A-Za-z0-9._~%-]+\.bin$/, `unsafe OPFS filename: ${fileName}`);
    }

    const listed = await opfs.listKeys();
    assert.deepEqual([...listed].sort(), pairs.map(([k]) => k).sort());

    // Exact listKeys() -> getChunk() round-trip with distinct payloads
    for (const [k, expected] of pairs) {
      const actual = await opfs.getChunk(k);
      assert.deepEqual(actual, expected, `payload mismatch for key ${k}`);
    }

    // Deleting part_1@L0 must not touch part_1_L0 or part_1%40L0
    await opfs.deleteChunk('part_1@L0');
    assert.equal(await opfs.hasChunk('part_1@L0'), false);
    assert.deepEqual(await opfs.getChunk('part_1_L0'), new Uint8Array([4, 5, 6, 7]));
    assert.deepEqual(await opfs.getChunk('part_1%40L0'), new Uint8Array([8, 9]));
  } finally {
    if (prevNav) {
      Object.defineProperty(globalThis, 'navigator', prevNav);
    } else {
      delete globalThis.navigator;
    }
  }
});
