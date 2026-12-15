import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_APPROVED_FUEL,
  WASM_BULK_FUEL_BYTES_PER_UNIT,
  WASM_PLUGIN_MANIFEST_SCHEMA,
  WASM_PLUGIN_MANIFEST_VERSION,
  WasmPluginApprovalStore,
  WasmPluginError,
  buildAdversarialWasmModule,
  buildCommandRunnerWasmModule,
  inspectWasmPluginArchive,
  packWasmPluginArchive,
  runWasmPluginTransaction,
  type WasmPluginManifest,
} from '../src/index.ts';
import {
  createCommandStack,
  currentDoc,
  emptyDoc,
  ensureNodePluginsLoaded,
  redo,
  stackDepth,
  undo,
} from '@barocss/cad-model/doc';

function makeManifest(overrides: Partial<WasmPluginManifest> = {}): WasmPluginManifest {
  return {
    schema: WASM_PLUGIN_MANIFEST_SCHEMA,
    version: WASM_PLUGIN_MANIFEST_VERSION,
    id: 'demo.bracket-maker',
    pluginVersion: '1.0.0',
    name: 'Bracket Maker',
    entry: 'plugin.wasm',
    permissions: {
      commandGroups: ['param', 'sketch', 'feature', 'query'],
      allowedDirs: ['presets'],
      net: false,
    },
    budget: {
      fuel: 50_000,
      memoryMiB: 1,
      stackDepth: 32,
      maxCommandCalls: 16,
    },
    entries: [
      {
        id: 'build',
        title: 'Build Multi-Feature Bracket',
        exportName: 'run',
        inputSchema: {
          type: 'object',
          properties: {
            width: { type: 'number', default: 40, minimum: 5, maximum: 500 },
          },
        },
      },
    ],
    ribbonGroups: [
      {
        id: 'bracket-tools',
        label: 'Brackets',
        entryIds: ['build'],
      },
    ],
    ...overrides,
  };
}

function makeMultiFeatureWasm(): Uint8Array {
  return buildCommandRunnerWasmModule({
    exportName: 'run',
    commands: [
      { command: 'set_param', args: { name: 'plateW', value: 40 } },
      {
        command: 'add_sketch',
        args: {
          name: 'base_sketch',
          plane: 'xy',
          shape: { kind: 'rectangle', min: [0, 0], max: [40, 25] },
        },
      },
      {
        command: 'add_extrude',
        args: { name: 'base_plate', sketch: 0, depth: 8, op: 'new' },
      },
      {
        command: 'add_sketch',
        args: {
          name: 'boss_sketch',
          plane: 'xy',
          shape: { kind: 'circle', center: [20, 12.5], radius: 6 },
        },
      },
      {
        command: 'add_extrude',
        args: { name: 'boss_cyl', sketch: 2, from: 8, depth: 12, op: 'new' },
      },
    ],
    output: { created: 2, tag: 'bracket-v1' },
  });
}

test('AC1: blocks net permissions, WASI/start sections, unauthorized file reads, infinite loops (fuel), memory bombs, stack overflow, and budget ceilings', async () => {
  const cleanWasm = makeMultiFeatureWasm();

  // 1a. `net: true` permission rejected unconditionally
  const netManifest = { ...makeManifest(), permissions: { commandGroups: ['sketch'], net: true } };
  const netZip = packWasmPluginArchive(JSON.stringify(netManifest), cleanWasm);
  await assert.rejects(
    () => inspectWasmPluginArchive(netZip),
    (err: unknown) => err instanceof WasmPluginError && err.code === 'forbidden_permission',
  );

  // 1b. `net:http` commandGroup rejected unconditionally
  const netGroupManifest = { ...makeManifest(), permissions: { commandGroups: ['net:http'] } };
  const netGroupZip = packWasmPluginArchive(JSON.stringify(netGroupManifest), cleanWasm);
  await assert.rejects(
    () => inspectWasmPluginArchive(netGroupZip),
    (err: unknown) => err instanceof WasmPluginError && err.code === 'forbidden_permission',
  );

  // 1c. Host hard ceiling MAX_APPROVED_FUEL enforced
  const overFuelManifest = makeManifest({
    budget: { fuel: MAX_APPROVED_FUEL + 1, memoryMiB: 1, stackDepth: 16, maxCommandCalls: 8 },
  });
  const overFuelZip = packWasmPluginArchive(overFuelManifest, cleanWasm);
  await assert.rejects(
    () => inspectWasmPluginArchive(overFuelZip),
    (err: unknown) => err instanceof WasmPluginError && err.code === 'budget_exceeded',
  );

  // 1d. WASI import rejected statically without compiling/executing
  const wasiZip = packWasmPluginArchive(makeManifest(), buildAdversarialWasmModule('wasi-import'));
  await assert.rejects(
    () => inspectWasmPluginArchive(wasiZip),
    (err: unknown) => err instanceof WasmPluginError && err.code === 'forbidden_import',
  );

  // 1e. WASM start section rejected statically (no auto-execution on instantiation)
  const startZip = packWasmPluginArchive(makeManifest(), buildAdversarialWasmModule('start-section'));
  await assert.rejects(
    () => inspectWasmPluginArchive(startZip),
    (err: unknown) => err instanceof WasmPluginError && err.code === 'invalid_wasm',
  );

  // 1e2. Oversized table section (e.g. 100M funcref DoS) rejected statically with memory_exceeded
  const hugeTableZip = packWasmPluginArchive(makeManifest(), buildAdversarialWasmModule('huge-table'));
  await assert.rejects(
    () => inspectWasmPluginArchive(hugeTableZip),
    (err: unknown) => err instanceof WasmPluginError && err.code === 'memory_exceeded',
  );

  // 1f. Infinite loop terminated by deterministic fuel metering without hanging or mutating doc
  const loopZip = packWasmPluginArchive(
    makeManifest({ id: 'evil.loop', budget: { fuel: 500, memoryMiB: 1, stackDepth: 16, maxCommandCalls: 4 } }),
    buildAdversarialWasmModule('infinite-loop'),
  );
  const store = new WasmPluginApprovalStore();
  const loopInsp = await inspectWasmPluginArchive(loopZip);
  await store.install(loopZip, {
    approve: { approvalHash: loopInsp.approvalHash, archiveHash: loopInsp.archiveHash },
  });
  const baseStack = createCommandStack(emptyDoc());
  const loopTx = await runWasmPluginTransaction(baseStack, store, {
    pluginId: 'evil.loop',
    entryId: 'build',
    archiveBytes: loopZip,
  });
  assert.equal(loopTx.ok, false);
  assert.equal(loopTx.adopted, false);
  assert.equal(loopTx.error.code, 'fuel_exceeded');
  assert.equal(loopTx.doc.nodes.length, 0);

  // 1g. Memory grow past MiB cap terminated with memory_exceeded (doc untouched)
  const memZip = packWasmPluginArchive(
    makeManifest({ id: 'evil.mem', budget: { fuel: 10_000, memoryMiB: 1, stackDepth: 16, maxCommandCalls: 4 } }),
    buildAdversarialWasmModule('memory-grow', { growPages: 64 }),
  );
  const memInsp = await inspectWasmPluginArchive(memZip);
  await store.install(memZip, {
    approve: { approvalHash: memInsp.approvalHash, archiveHash: memInsp.archiveHash },
  });
  const memTx = await runWasmPluginTransaction(baseStack, store, {
    pluginId: 'evil.mem',
    entryId: 'build',
    archiveBytes: memZip,
  });
  assert.equal(memTx.ok, false);
  assert.equal(memTx.error.code, 'memory_exceeded');
  assert.equal(memTx.doc.nodes.length, 0);

  // 1h. Unbounded recursion terminated with stack_exceeded
  const stackZip = packWasmPluginArchive(
    makeManifest({ id: 'evil.stack', budget: { fuel: 100_000, memoryMiB: 1, stackDepth: 8, maxCommandCalls: 4 } }),
    buildAdversarialWasmModule('stack-overflow'),
  );
  const stackInsp = await inspectWasmPluginArchive(stackZip);
  await store.install(stackZip, {
    approve: { approvalHash: stackInsp.approvalHash, archiveHash: stackInsp.archiveHash },
  });
  const stackTx = await runWasmPluginTransaction(baseStack, store, {
    pluginId: 'evil.stack',
    entryId: 'build',
    archiveBytes: stackZip,
  });
  assert.equal(stackTx.ok, false);
  assert.equal(stackTx.error.code, 'stack_exceeded');

  // 1i. Unauthorized file access outside allowedDirs blocked with path_denied (doc untouched)
  const badFileWasm = buildCommandRunnerWasmModule({
    commands: [{ command: 'read_file', args: { path: '../secrets.txt' } }],
    swallowErrors: true,
  });
  const fileZip = packWasmPluginArchive(
    makeManifest({
      id: 'evil.file',
      permissions: { commandGroups: ['file:read'], allowedDirs: ['presets'], net: false },
    }),
    badFileWasm,
  );
  const fileInsp = await inspectWasmPluginArchive(fileZip);
  await store.install(fileZip, {
    approve: { approvalHash: fileInsp.approvalHash, archiveHash: fileInsp.archiveHash },
  });
  const fileTx = await runWasmPluginTransaction(baseStack, store, {
    pluginId: 'evil.file',
    entryId: 'build',
    archiveBytes: fileZip,
  });
  assert.equal(fileTx.ok, false);
  assert.equal(fileTx.error.code, 'path_denied');
  assert.equal(fileTx.doc.nodes.length, 0);
});

test('AC2: content-hash approval (dry_run, permission-0 default, 1-byte tamper rejection, and zero auto-exec on document open)', async () => {
  const manifest = makeManifest();
  const wasm = makeMultiFeatureWasm();
  const zip = packWasmPluginArchive(manifest, wasm);
  const store = new WasmPluginApprovalStore();

  // Dry-run returns hashes & UI slots without installing
  const dry = await store.install(zip, { dry_run: true });
  assert.equal(dry.dryRun, true);
  assert.equal(dry.installed, false);
  assert.equal(dry.approved, false);
  assert.match(dry.inspection.approvalHash, /^[0-9a-f]{64}$/);
  assert.match(dry.inspection.archiveHash, /^[0-9a-f]{64}$/);
  assert.equal(store.get(manifest.id), undefined);

  // Installing without explicit approval starts at permission level 0 (cannot run)
  const unapproved = await store.install(zip);
  assert.equal(unapproved.installed, true);
  assert.equal(unapproved.approved, false);
  assert.deepEqual(unapproved.record?.grantedCommandGroups, []);
  const unapprovedRun = await runWasmPluginTransaction(emptyDoc(), store, {
    pluginId: manifest.id,
    entryId: 'build',
    archiveBytes: zip,
  });
  assert.equal(unapprovedRun.ok, false);
  assert.equal(unapprovedRun.error.code, 'approval_required');

  // 1-byte tamper in archive after inspect -> install rejects with hash_mismatch
  const tamperedWasm = new Uint8Array(wasm);
  tamperedWasm[tamperedWasm.byteLength - 2] ^= 0x01;
  const tamperedZip = packWasmPluginArchive(manifest, tamperedWasm);
  await assert.rejects(
    () =>
      store.install(tamperedZip, {
        approve: {
          approvalHash: dry.inspection.approvalHash,
          archiveHash: dry.inspection.archiveHash,
        },
      }),
    (err: unknown) => err instanceof WasmPluginError && err.code === 'hash_mismatch',
  );

  // Explicit approval succeeds on untampered bytes, but 1-byte tamper at runtime rejects with hash_mismatch
  const approved = await store.install(zip, {
    approve: {
      approvalHash: dry.inspection.approvalHash,
      archiveHash: dry.inspection.archiveHash,
    },
  });
  assert.equal(approved.approved, true);

  const tamperedRun = await runWasmPluginTransaction(emptyDoc(), store, {
    pluginId: manifest.id,
    entryId: 'build',
    archiveBytes: tamperedZip,
  });
  assert.equal(tamperedRun.ok, false);
  assert.equal(tamperedRun.error.code, 'hash_mismatch');

  // Document open MUST NEVER auto-execute WASM plugin nodes ("design documents are data")
  let resolverCalled = false;
  const docWithWasmNode = {
    nodes: [
      {
        id: 'n1',
        kind: 'wasm:demo.bracket-maker',
        runtime: 'wasm',
        pluginId: manifest.id,
      },
    ],
  };
  const resolved = await ensureNodePluginsLoaded(docWithWasmNode, () => {
    resolverCalled = true;
    return true;
  });
  assert.equal(resolverCalled, false, 'ensureNodePluginsLoaded must never invoke resolver for WASM plugin nodes');
  assert.equal(resolved.allResolved, false);
  assert.match(resolved.errors[manifest.id] ?? '', /WASM_AUTO_EXEC_BLOCKED/);
});

test('AC3: poisons transaction even when guest swallows denial, rolls back invalid geometry, and commits multi-feature result as 1 atomic Undo step', async () => {
  const store = new WasmPluginApprovalStore();

  // 3a. Guest calls valid add_sketch, then unauthorized add_extrude, SWALLOWS -1, and returns 0 -> MUST POISON!
  const poisonWasm = buildCommandRunnerWasmModule({
    commands: [
      {
        command: 'add_sketch',
        args: { plane: 'xy', shape: { kind: 'rectangle', min: [0, 0], max: [20, 20] } },
      },
      { command: 'add_extrude', args: { sketch: 0, depth: 10, op: 'new' } },
    ],
    swallowErrors: true,
  });
  const poisonManifest = makeManifest({
    id: 'demo.poisoner',
    permissions: { commandGroups: ['sketch'], net: false }, // lacks 'feature'
  });
  const poisonZip = packWasmPluginArchive(poisonManifest, poisonWasm);
  const poisonInsp = await inspectWasmPluginArchive(poisonZip);
  await store.install(poisonZip, {
    approve: { approvalHash: poisonInsp.approvalHash, archiveHash: poisonInsp.archiveHash },
  });
  const stack0 = createCommandStack(emptyDoc());
  const poisonTx = await runWasmPluginTransaction(stack0, store, {
    pluginId: 'demo.poisoner',
    entryId: 'build',
    archiveBytes: poisonZip,
  });
  assert.equal(poisonTx.ok, false);
  assert.equal(poisonTx.adopted, false);
  assert.equal(poisonTx.error.code, 'missing_permission');
  assert.equal(poisonTx.doc.nodes.length, 0, 'poisoned scratch sketch must never leak into document');
  assert.equal(stackDepth(poisonTx.stack!).undo, 0);

  // 3b. Guest creates geometry that fails B-Rep evaluation -> rolled back with evaluation_failed
  const brokenGeoWasm = buildCommandRunnerWasmModule({
    commands: [
      {
        command: 'add_sketch',
        args: { plane: 'xy', shape: { kind: 'rectangle', min: [0, 0], max: [20, 20] } },
      },
      { command: 'add_extrude', args: { sketch: 0, depth: 0, op: 'new' } }, // 0-depth extrude fails evaluation
    ],
  });
  const brokenZip = packWasmPluginArchive(makeManifest({ id: 'demo.broken-geo' }), brokenGeoWasm);
  const brokenInsp = await inspectWasmPluginArchive(brokenZip);
  await store.install(brokenZip, {
    approve: { approvalHash: brokenInsp.approvalHash, archiveHash: brokenInsp.archiveHash },
  });
  const brokenTx = await runWasmPluginTransaction(stack0, store, {
    pluginId: 'demo.broken-geo',
    entryId: 'build',
    archiveBytes: brokenZip,
  });
  assert.equal(brokenTx.ok, false);
  assert.equal(brokenTx.adopted, false);
  assert.equal(brokenTx.error.code, 'evaluation_failed');
  assert.equal(brokenTx.doc.nodes.length, 0);

  // 3c. Valid multi-feature plugin (snake_case manifest aliases too!) commits 4 nodes + param as 1 atomic Undo step
  const snakeManifest = {
    schema: WASM_PLUGIN_MANIFEST_SCHEMA,
    version: WASM_PLUGIN_MANIFEST_VERSION,
    id: 'demo.bracket-maker',
    pluginVersion: '1.0.0',
    name: 'Bracket Maker',
    entry: 'plugin.wasm',
    permissions: { command_groups: ['param', 'sketch', 'feature'], allowed_dirs: ['presets'], net: false },
    budget: { fuel: 50_000, memoryMiB: 2, stackDepth: 32, maxCommandCalls: 16 },
    entries: [
      {
        id: 'build',
        title: 'Build Bracket',
        export_name: 'run',
        input_schema: { type: 'object', properties: { width: { type: 'number', default: 40 } } },
      },
    ],
    ribbon_groups: [{ id: 'brackets', label: 'Brackets', entry_ids: ['build'] }],
  };
  const validZip = packWasmPluginArchive(JSON.stringify(snakeManifest), makeMultiFeatureWasm());
  const validInsp = await inspectWasmPluginArchive(validZip);
  assert.equal(validInsp.uiSlots.ribbonGroups.length, 1);
  assert.equal(validInsp.uiSlots.entries[0].id, 'build');
  await store.install(validZip, {
    approve: { approvalHash: validInsp.approvalHash, archiveHash: validInsp.archiveHash },
  });

  const okTx = await runWasmPluginTransaction(stack0, store, {
    pluginId: 'demo.bracket-maker',
    entryId: 'build',
    archiveBytes: validZip,
  });
  assert.equal(okTx.ok, true);
  assert.equal(okTx.adopted, true);
  assert.equal(okTx.addedNodes, 4);
  assert.equal(okTx.bodyCount, 2);
  assert.equal(okTx.doc.parameters.plateW, 40);
  assert.deepEqual(okTx.execution.output, { created: 2, tag: 'bracket-v1' });
  assert.ok(okTx.execution.metrics.fuelUsed > 0);
  assert.equal(okTx.execution.metrics.commandCalls, 5);

  // Single atomic Undo/Redo step!
  assert.equal(stackDepth(okTx.stack!).undo, 1);
  assert.equal(stackDepth(okTx.stack!).redo, 0);
  const undone = undo(okTx.stack!);
  assert.equal(currentDoc(undone).nodes.length, 0);
  assert.equal(currentDoc(undone).parameters.plateW, undefined);
  const redone = redo(undone);
  assert.equal(currentDoc(redone).nodes.length, 4);
  assert.equal(currentDoc(redone).parameters.plateW, 40);
});

test('#4115: meters bulk memory.fill/memory.copy proportionally to byte length (blocks 16 MiB DoS loops, allows small benign ops)', async () => {
  const store = new WasmPluginApprovalStore();
  const baseStack = createCommandStack(emptyDoc());

  // 1. Looped 16 MiB memory.fill must fail deterministically with fuel_exceeded before burning CPU
  for (const kind of ['bulk-memory-fill', 'bulk-memory-copy'] as const) {
    const id = `evil.${kind}`;
    const wasm = buildAdversarialWasmModule(kind, { bulkBytes: 16 * 1024 * 1024, initialPages: 256, loop: true });
    const zip = packWasmPluginArchive(
      makeManifest({
        id,
        budget: { fuel: 250_000, memoryMiB: 16, stackDepth: 16, maxCommandCalls: 4 },
      }),
      wasm,
    );
    const insp = await inspectWasmPluginArchive(zip);
    await store.install(zip, { approve: { approvalHash: insp.approvalHash, archiveHash: insp.archiveHash } });

    const t0 = performance.now();
    const tx = await runWasmPluginTransaction(baseStack, store, {
      pluginId: id,
      entryId: 'build',
      archiveBytes: zip,
    });
    const elapsedMs = performance.now() - t0;

    assert.equal(tx.ok, false, `${kind} 16 MiB loop must fail`);
    assert.equal(tx.error.code, 'fuel_exceeded', `${kind} must trip fuel_exceeded`);
    assert.ok(elapsedMs < 500, `${kind} 16 MiB loop must terminate quickly (took ${elapsedMs.toFixed(1)} ms)`);
    assert.equal(tx.doc.nodes.length, 0);
  }

  // 2. Unsigned u32 wraparound length (i32 -1 => 0xffffffff bytes) must trip fuel_exceeded before bulk op executes
  const hugeLenWasm = buildAdversarialWasmModule('bulk-memory-fill', {
    bulkBytes: -1,
    initialPages: 1,
    loop: false,
  });
  const hugeLenZip = packWasmPluginArchive(
    makeManifest({
      id: 'evil.bulk-u32-max',
      budget: { fuel: MAX_APPROVED_FUEL, memoryMiB: 1, stackDepth: 16, maxCommandCalls: 4 },
    }),
    hugeLenWasm,
  );
  const hugeLenInsp = await inspectWasmPluginArchive(hugeLenZip);
  await store.install(hugeLenZip, {
    approve: { approvalHash: hugeLenInsp.approvalHash, archiveHash: hugeLenInsp.archiveHash },
  });
  const hugeLenTx = await runWasmPluginTransaction(baseStack, store, {
    pluginId: 'evil.bulk-u32-max',
    entryId: 'build',
    archiveBytes: hugeLenZip,
  });
  assert.equal(hugeLenTx.ok, false);
  assert.equal(hugeLenTx.error.code, 'fuel_exceeded');

  // 3. Benign 128-byte one-shot memory.fill & memory.copy succeed with proportional fuel metering
  for (const kind of ['bulk-memory-fill', 'bulk-memory-copy'] as const) {
    const id = `benign.${kind}`;
    const wasm = buildAdversarialWasmModule(kind, { bulkBytes: 128, initialPages: 1, loop: false });
    const zip = packWasmPluginArchive(
      makeManifest({
        id,
        budget: { fuel: 10_000, memoryMiB: 1, stackDepth: 16, maxCommandCalls: 4 },
      }),
      wasm,
    );
    const insp = await inspectWasmPluginArchive(zip);
    await store.install(zip, { approve: { approvalHash: insp.approvalHash, archiveHash: insp.archiveHash } });

    const tx = await runWasmPluginTransaction(baseStack, store, {
      pluginId: id,
      entryId: 'build',
      archiveBytes: zip,
    });
    assert.equal(tx.ok, true, `benign 128-byte ${kind} must succeed`);
    const minExpectedBulkCost = Math.ceil(128 / WASM_BULK_FUEL_BYTES_PER_UNIT);
    assert.ok(
      tx.execution.metrics.fuelUsed > minExpectedBulkCost,
      `expected proportional bulk fuel > ${minExpectedBulkCost}, got ${tx.execution.metrics.fuelUsed}`,
    );
  }
});
