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
  executeWasmPlugin,
  inspectWasmPluginArchive,
  instrumentWasmModule,
  isRelativePathWithinAllowedDirs,
  packWasmPluginArchive,
  runWasmPluginTransaction,
  validateWasmPluginManifest,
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

function encodeTestU32(value: number): Uint8Array {
  const out: number[] = [];
  let v = value >>> 0;
  do {
    let byte = v & 0x7f;
    v >>>= 7;
    if (v !== 0) byte |= 0x80;
    out.push(byte);
  } while (v !== 0);
  return new Uint8Array(out);
}

function concatTestBytes(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.byteLength;
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

function encodeTestSection(id: number, payload: Uint8Array): Uint8Array {
  return concatTestBytes([new Uint8Array([id]), encodeTestU32(payload.byteLength), payload]);
}

function buildPostEndLoopWasm(iterations: number, postEndDropPairs: number, withValueBlock = false): Uint8Array {
  const header = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
  // Type 0: () -> i32
  const typeSec = encodeTestSection(1, new Uint8Array([0x01, 0x60, 0x00, 0x01, 0x7f]));
  const funcSec = encodeTestSection(3, new Uint8Array([0x01, 0x00]));
  const memSec = encodeTestSection(5, new Uint8Array([0x01, 0x00, 0x01]));
  const enc = new TextEncoder();
  const memName = enc.encode('memory');
  const runName = enc.encode('run');
  const expSec = encodeTestSection(
    7,
    concatTestBytes([
      new Uint8Array([0x02]),
      encodeTestU32(memName.byteLength), memName, new Uint8Array([0x02, 0x00]),
      encodeTestU32(runName.byteLength), runName, new Uint8Array([0x00, 0x00]),
    ]),
  );

  // 1 local of type i32 (local 0 = countdown)
  const postEndOps: number[] = [];
  for (let i = 0; i < postEndDropPairs; i++) {
    postEndOps.push(0x41, 0x01, 0x1a); // i32.const 1; drop (2 instructions per pair)
  }

  const valueBlockOps: number[] = withValueBlock
    ? [
        0x02, 0x7f, // block (result i32)
        0x41, 0x2a, // i32.const 42
        0x0b, // end block -> stack has [i32]; injected tick must preserve value stack!
        0x41, 0x01, 0x6a, // i32.const 1; i32.add -> 43
        0x04, 0x7f, // if (result i32) (43 != 0 -> then)
        0x41, 0x00, // i32.const 0
        0x05, // else
        0x41, 0x01, // i32.const 1
        0x0b, // end if -> stack has [i32]
      ]
    : [0x41, 0x00]; // i32.const 0

  const body = concatTestBytes([
    new Uint8Array([0x01, 0x01, 0x7f]), // 1 local: i32
    new Uint8Array([0x41]), encodeTestU32(iterations), // i32.const iterations (valid sLEB for <64)
    new Uint8Array([0x21, 0x00]), // local.set 0
    new Uint8Array([0x03, 0x40]), // loop $L
    new Uint8Array([0x02, 0x40, 0x0c, 0x00, 0x0b]), // block $B; br 0; end  <-- non-terminating end
    new Uint8Array(postEndOps), // straight-line work immediately after inner end!
    new Uint8Array([0x20, 0x00, 0x41, 0x01, 0x6b, 0x22, 0x00, 0x0d, 0x00]), // local.tee 0 = local.get 0 - 1; br_if $L
    new Uint8Array([0x0b]), // end loop
    new Uint8Array(valueBlockOps),
    new Uint8Array([0x0b]), // end func
  ]);

  const codeSec = encodeTestSection(10, concatTestBytes([new Uint8Array([0x01]), encodeTestU32(body.byteLength), body]));
  return concatTestBytes([header, typeSec, funcSec, memSec, expSec, codeSec]);
}

test('#4160: charges proportional fuel on straight-line instructions following non-terminating end (0x0b) while preserving value stacks', async () => {
  const store = new WasmPluginApprovalStore();
  const baseStack = createCommandStack(emptyDoc());

  // 1. Compare fuel consumed with 0 vs 100 post-end (i32.const 1; drop) pairs across 10 iterations
  const baselineWasm = buildPostEndLoopWasm(10, 0, false);
  const heavyWasm = buildPostEndLoopWasm(10, 100, true);

  const baseZip = packWasmPluginArchive(
    makeManifest({ id: 'test.post-end-base', budget: { fuel: 50_000, memoryMiB: 1, stackDepth: 16, maxCommandCalls: 4 } }),
    baselineWasm,
  );
  const baseInsp = await inspectWasmPluginArchive(baseZip);
  await store.install(baseZip, { approve: { approvalHash: baseInsp.approvalHash, archiveHash: baseInsp.archiveHash } });
  const baseTx = await runWasmPluginTransaction(baseStack, store, {
    pluginId: 'test.post-end-base',
    entryId: 'build',
    archiveBytes: baseZip,
  });
  assert.equal(baseTx.ok, true);

  const heavyZip = packWasmPluginArchive(
    makeManifest({ id: 'test.post-end-heavy', budget: { fuel: 50_000, memoryMiB: 1, stackDepth: 16, maxCommandCalls: 4 } }),
    heavyWasm,
  );
  const heavyInsp = await inspectWasmPluginArchive(heavyZip);
  await store.install(heavyZip, { approve: { approvalHash: heavyInsp.approvalHash, archiveHash: heavyInsp.archiveHash } });
  const heavyTx = await runWasmPluginTransaction(baseStack, store, {
    pluginId: 'test.post-end-heavy',
    entryId: 'build',
    archiveBytes: heavyZip,
  });
  assert.equal(heavyTx.ok, true, 'value-returning block + if/else/end must validate and exit 0');
  const fuelDelta = heavyTx.execution.metrics.fuelUsed - baseTx.execution.metrics.fuelUsed;
  assert.ok(
    fuelDelta >= 10 * 200,
    `expected >= 2000 additional fuel for 10x200 post-end instructions, got delta=${fuelDelta} (base=${baseTx.execution.metrics.fuelUsed}, heavy=${heavyTx.execution.metrics.fuelUsed})`,
  );

  // 2. Same post-end payload under tight fuel cap (500) must deterministically trip fuel_exceeded
  const tightZip = packWasmPluginArchive(
    makeManifest({ id: 'evil.post-end-bypass', budget: { fuel: 500, memoryMiB: 1, stackDepth: 16, maxCommandCalls: 4 } }),
    heavyWasm,
  );
  const tightInsp = await inspectWasmPluginArchive(tightZip);
  await store.install(tightZip, { approve: { approvalHash: tightInsp.approvalHash, archiveHash: tightInsp.archiveHash } });
  const tightTx = await runWasmPluginTransaction(baseStack, store, {
    pluginId: 'evil.post-end-bypass',
    entryId: 'build',
    archiveBytes: tightZip,
  });
  assert.equal(tightTx.ok, false);
  assert.equal(tightTx.error.code, 'fuel_exceeded');
});

test('#4161: enforces per-node-kind permissions, blocks kind/id spoofing & unknown suppressed nodes, and guards all commands against prototype keys', async () => {
  const store = new WasmPluginApprovalStore();
  const baseStack = createCommandStack(emptyDoc());

  // Seed a doc with 1 sketch ('n1') + 1 extrude ('n2') for update/suppress/id-collision tests
  const seedDoc = emptyDoc();
  seedDoc.nodes.push(
    { id: 'n1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] } as never,
    { id: 'n2', kind: 'extrude', sketch: 0, height: 10, op: 'new' } as never,
  );
  seedDoc.nextId = 3;
  const seededStack = createCommandStack(seedDoc);

  const installAndRun = async (
    id: string,
    commandGroups: string[],
    commands: { command: string; args?: Readonly<Record<string, unknown>> }[],
    stack = baseStack,
  ) => {
    const wasm = buildCommandRunnerWasmModule({ commands, swallowErrors: true });
    const zip = packWasmPluginArchive(
      makeManifest({ id, permissions: { commandGroups, net: false } }),
      wasm,
    );
    const insp = await inspectWasmPluginArchive(zip);
    await store.install(zip, { approve: { approvalHash: insp.approvalHash, archiveHash: insp.archiveHash } });
    return runWasmPluginTransaction(stack, store, { pluginId: id, entryId: 'build', archiveBytes: zip });
  };

  // 1. ['feature']-only plugin cannot create a 'sketch' node via add_node
  const sketchEsc = await installAndRun('evil.add-sketch-node', ['feature'], [
    {
      command: 'add_node',
      args: { node: { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] } },
    },
  ]);
  assert.equal(sketchEsc.ok, false);
  assert.equal(sketchEsc.error.code, 'missing_permission');
  assert.equal(sketchEsc.doc.nodes.length, 0);

  // 2. ['feature']-only plugin cannot create 'union' / 'difference' / 'intersect' via add_node
  for (const boolKind of ['union', 'difference', 'intersect'] as const) {
    const boolEsc = await installAndRun(`evil.add-${boolKind}-node`, ['feature'], [
      { command: 'add_node', args: { node: { kind: boolKind, left: 0, right: 1 } } },
    ]);
    assert.equal(boolEsc.ok, false);
    assert.equal(boolEsc.error.code, 'missing_permission');
    assert.equal(boolEsc.doc.nodes.length, 0);
  }

  // 3. Unknown / plugin-namespaced kind with suppressed: true cannot bypass evaluation gate
  for (const bogusKind of ['wasm:evil', 'bogus-kind']) {
    const bogusTx = await installAndRun(`evil.bogus-${bogusKind.replace(':', '-')}`, ['feature'], [
      { command: 'add_node', args: { node: { kind: bogusKind, suppressed: true } } },
    ]);
    assert.equal(bogusTx.ok, false);
    assert.equal(bogusTx.error.code, 'transaction_poisoned');
    assert.equal(bogusTx.doc.nodes.length, 0);
  }

  // 4. ['feature']-only plugin cannot update_node or suppress_node on an existing 'sketch' node
  const updateSketchTx = await installAndRun(
    'evil.update-sketch',
    ['feature'],
    [{ command: 'update_node', args: { index: 0, patch: { max: [999, 999] } } }],
    seededStack,
  );
  assert.equal(updateSketchTx.ok, false);
  assert.equal(updateSketchTx.error.code, 'missing_permission');

  const suppressSketchTx = await installAndRun(
    'evil.suppress-sketch',
    ['feature'],
    [{ command: 'suppress_node', args: { index: 0, suppressed: true } }],
    seededStack,
  );
  assert.equal(suppressSketchTx.ok, false);
  assert.equal(suppressSketchTx.error.code, 'missing_permission');
  assert.equal(suppressSketchTx.doc.nodes[0].suppressed, undefined);

  // 5. update_node cannot mutate existing node.kind across groups (or at all)
  const mutateKindTx = await installAndRun(
    'evil.mutate-kind',
    ['feature', 'sketch', 'boolean'],
    [{ command: 'update_node', args: { index: 1, patch: { kind: 'union' } } }],
    seededStack,
  );
  assert.equal(mutateKindTx.ok, false);
  assert.equal(mutateKindTx.error.code, 'transaction_poisoned');
  assert.equal(mutateKindTx.doc.nodes[1].kind, 'extrude');

  // 6. add_node ignores untrusted colliding rec.id ('n1') and assigns unique host ID ('n3')
  const idCollisionTx = await installAndRun(
    'benign.add-extrude-node',
    ['feature'],
    [{ command: 'add_node', args: { node: { id: 'n1', kind: 'extrude', sketch: 0, from: 10, height: 5, op: 'new' } } }],
    seededStack,
  );
  assert.equal(idCollisionTx.ok, true);
  assert.equal(idCollisionTx.doc.nodes.length, 3);
  assert.equal(idCollisionTx.doc.nodes[0].id, 'n1');
  assert.equal(idCollisionTx.doc.nodes[2].id, 'n3', 'add_node must ignore untrusted colliding rec.id');

  // 7. Prototype pollution keys rejected across non-add_node commands (e.g., add_extrude, add_translate)
  const pollutedExtrudeArgs = JSON.parse(
    '{"sketch":0,"height":5,"op":"new","target":{"__proto__":{"polluted":true}}}',
  ) as Record<string, unknown>;
  const protoTx = await installAndRun(
    'evil.proto-extrude',
    ['feature'],
    [{ command: 'add_extrude', args: pollutedExtrudeArgs }],
    seededStack,
  );
  assert.equal(protoTx.ok, false);
  assert.equal(protoTx.error.code, 'transaction_poisoned');
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
});

test('#4162: rejects absolute paths in allowedDirs (including "/") and normalizes "./" prefixes consistently', async () => {
  const cleanWasm = makeMultiFeatureWasm();

  // 1. Absolute & traversal allowedDirs entries rejected with invalid_manifest
  for (const badDir of ['/', '///', '\\', '/etc', '/presets', 'C:/temp', 'C:\\temp', '..', 'presets/../secrets']) {
    const manifest = makeManifest({
      permissions: { commandGroups: ['file:read'], allowedDirs: [badDir], net: false },
    });
    assert.throws(
      () => validateWasmPluginManifest(manifest),
      (err: unknown) => err instanceof WasmPluginError && err.code === 'invalid_manifest',
      `expected invalid_manifest for allowedDirs entry "${badDir}"`,
    );
    const zip = packWasmPluginArchive(JSON.stringify(manifest), cleanWasm);
    await assert.rejects(
      () => inspectWasmPluginArchive(zip),
      (err: unknown) => err instanceof WasmPluginError && err.code === 'invalid_manifest',
    );
  }

  // 2. Leading './' normalizes cleanly to relative dir; explicit '.' / './' normalizes to '.'
  const normManifest = validateWasmPluginManifest(
    makeManifest({
      permissions: { commandGroups: ['file:read'], allowedDirs: ['./presets/', 'sub/./dir'], net: false },
    }),
  );
  assert.deepEqual(normManifest.permissions.allowedDirs, ['presets', 'sub/dir']);

  const rootDotManifest = validateWasmPluginManifest(
    makeManifest({
      permissions: { commandGroups: ['file:read'], allowedDirs: ['./'], net: false },
    }),
  );
  assert.deepEqual(rootDotManifest.permissions.allowedDirs, ['.']);

  // 3. Direct isRelativePathWithinAllowedDirs parity (including leading-space absolute path guard)
  assert.equal(isRelativePathWithinAllowedDirs('secret.txt', ['/']), false);
  assert.equal(isRelativePathWithinAllowedDirs(' /etc/passwd', ['.']), false);
  assert.equal(isRelativePathWithinAllowedDirs('presets/bolt.json', ['./presets']), true);
  assert.equal(isRelativePathWithinAllowedDirs('other/bolt.json', ['./presets']), false);

  // 4. End-to-end transaction: './presets' allows 'presets/bolt.json' and blocks ' /etc/passwd'
  const store = new WasmPluginApprovalStore();
  const baseStack = createCommandStack(emptyDoc());
  const okReadWasm = buildCommandRunnerWasmModule({
    commands: [{ command: 'read_file', args: { path: 'presets/bolt.json' } }],
  });
  const okReadZip = packWasmPluginArchive(
    makeManifest({
      id: 'demo.preset-reader',
      permissions: { commandGroups: ['file:read'], allowedDirs: ['./presets'], net: false },
    }),
    okReadWasm,
  );
  const okReadInsp = await inspectWasmPluginArchive(okReadZip);
  await store.install(okReadZip, { approve: { approvalHash: okReadInsp.approvalHash, archiveHash: okReadInsp.archiveHash } });
  const okReadTx = await runWasmPluginTransaction(
    baseStack,
    store,
    { pluginId: 'demo.preset-reader', entryId: 'build', archiveBytes: okReadZip },
    { readAllowedFile: p => `content:${p}` },
  );
  assert.equal(okReadTx.ok, true);

  const spaceAbsWasm = buildCommandRunnerWasmModule({
    commands: [{ command: 'read_file', args: { path: ' /etc/passwd' } }],
    swallowErrors: true,
  });
  const spaceAbsZip = packWasmPluginArchive(
    makeManifest({
      id: 'evil.space-abs-read',
      permissions: { commandGroups: ['file:read'], allowedDirs: ['.'], net: false },
    }),
    spaceAbsWasm,
  );
  const spaceAbsInsp = await inspectWasmPluginArchive(spaceAbsZip);
  await store.install(spaceAbsZip, {
    approve: { approvalHash: spaceAbsInsp.approvalHash, archiveHash: spaceAbsInsp.archiveHash },
  });
  const spaceAbsTx = await runWasmPluginTransaction(
    baseStack,
    store,
    { pluginId: 'evil.space-abs-read', entryId: 'build', archiveBytes: spaceAbsZip },
    { readAllowedFile: p => `SHOULD_NEVER_READ:${p}` },
  );
  assert.equal(spaceAbsTx.ok, false);
  assert.equal(spaceAbsTx.error.code, 'path_denied');
});

test('#5179: function-level br/br_if/br_table & multi-value returns invoke meterExit without callDepth leak, and return_neg1 allows OOM memory.grow probes', async () => {
  const store = new WasmPluginApprovalStore();
  const sec = (id: number, payload: number[]): number[] => [id, payload.length, ...payload];
  const body = (bytes: number[]): number[] => [bytes.length, ...bytes];
  const wasmHeader = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];

  // 1. Exact #5179 repro: func 0 exits via (block (result i32) (i32.const 7) (br 1));
  //    func 1 ("run") calls func 0 sequentially 20 times in a flat loop (true stack depth = 2, limit = 16).
  const brLeakWasm = new Uint8Array([
    ...wasmHeader,
    ...sec(1, [0x01, 0x60, 0x00, 0x01, 0x7f]),
    ...sec(3, [0x02, 0x00, 0x00]),
    ...sec(5, [0x01, 0x00, 0x01]),
    ...sec(7, [0x02, 0x06, 0x6d, 0x65, 0x6d, 0x6f, 0x72, 0x79, 0x02, 0x00, 0x03, 0x72, 0x75, 0x6e, 0x00, 0x01]),
    ...sec(10, [
      0x02,
      ...body([0x00, 0x02, 0x7f, 0x41, 0x07, 0x0c, 0x01, 0x0b, 0x0b]),
      ...body([
        0x01, 0x01, 0x7f,
        0x41, 0x14, 0x21, 0x00,
        0x03, 0x40, 0x10, 0x00, 0x1a, 0x20, 0x00, 0x41, 0x01, 0x6b, 0x22, 0x00, 0x0d, 0x00, 0x0b,
        0x41, 0x00, 0x0b,
      ]),
    ]),
  ]);
  const brManifest = makeManifest({
    id: 'branch.leak',
    permissions: { commandGroups: [], net: false },
    budget: { fuel: 100_000, memoryMiB: 4, stackDepth: 16, maxCommandCalls: 4 },
    entries: [{ id: 'build', title: 'Main', exportName: 'run', inputSchema: { type: 'object', properties: {} } }],
  });
  const brZip = packWasmPluginArchive(brManifest, brLeakWasm);
  const brInsp = await inspectWasmPluginArchive(brZip);
  await store.install(brZip, { approve: { approvalHash: brInsp.approvalHash, archiveHash: brInsp.archiveHash } });

  const brRes = await executeWasmPlugin(store, {
    pluginId: 'branch.leak',
    entryId: 'build',
    archiveBytes: brZip,
    runCommand: () => ({ ok: true }),
  });
  assert.equal(brRes.ok, true);
  assert.equal(brRes.exitCode, 0);
  assert.equal(brRes.metrics.maxCallDepth, 2, 'flat loop of 20 br-exiting helper calls must stay at depth 2');

  // 2. Multi-value helper: func 0 () -> (i32, i64) exits via br_if 0 and br_table 0;
  //    func 1 ("run") calls func 0 20 times in a flat loop.
  const multiValWasm = new Uint8Array([
    ...wasmHeader,
    ...sec(1, [
      0x02,
      0x60, 0x00, 0x02, 0x7f, 0x7e,
      0x60, 0x00, 0x01, 0x7f,
    ]),
    ...sec(3, [0x02, 0x00, 0x01]),
    ...sec(5, [0x01, 0x00, 0x01]),
    ...sec(7, [0x02, 0x06, 0x6d, 0x65, 0x6d, 0x6f, 0x72, 0x79, 0x02, 0x00, 0x03, 0x72, 0x75, 0x6e, 0x00, 0x01]),
    ...sec(10, [
      0x02,
      ...body([
        0x00,
        0x41, 0x07, 0x42, 0x09, 0x41, 0x01, 0x0d, 0x00,
        0x1a, 0x1a, 0x41, 0x00, 0x42, 0x00, 0x41, 0x00, 0x0e, 0x00, 0x00, 0x0b,
      ]),
      ...body([
        0x01, 0x01, 0x7f,
        0x41, 0x14, 0x21, 0x00,
        0x03, 0x40, 0x10, 0x00, 0x1a, 0x1a, 0x20, 0x00, 0x41, 0x01, 0x6b, 0x22, 0x00, 0x0d, 0x00, 0x0b,
        0x41, 0x00, 0x0b,
      ]),
    ]),
  ]);
  const mvManifest = makeManifest({
    id: 'branch.multival',
    permissions: { commandGroups: [], net: false },
    budget: { fuel: 100_000, memoryMiB: 4, stackDepth: 16, maxCommandCalls: 4 },
    entries: [{ id: 'build', title: 'Main', exportName: 'run', inputSchema: { type: 'object', properties: {} } }],
  });
  const mvZip = packWasmPluginArchive(mvManifest, multiValWasm);
  const mvInsp = await inspectWasmPluginArchive(mvZip);
  await store.install(mvZip, { approve: { approvalHash: mvInsp.approvalHash, archiveHash: mvInsp.archiveHash } });
  const mvRes = await executeWasmPlugin(store, {
    pluginId: 'branch.multival',
    entryId: 'build',
    archiveBytes: mvZip,
    runCommand: () => ({ ok: true }),
  });
  assert.equal(mvRes.ok, true);
  assert.equal(mvRes.exitCode, 0);
  assert.equal(mvRes.metrics.maxCallDepth, 2, 'multi-value br_if/br_table helper must not leak callDepth');

  // 3. Soft OOM probe with memoryGrowPolicy='return_neg1':
  //    func 0 ("run"): memory.grow(64) -> expects -1; returns (result == -1 ? 0 : 1).
  const probeWasm = new Uint8Array([
    ...wasmHeader,
    ...sec(1, [0x01, 0x60, 0x00, 0x01, 0x7f]),
    ...sec(3, [0x01, 0x00]),
    ...sec(5, [0x01, 0x00, 0x01]),
    ...sec(7, [0x02, 0x06, 0x6d, 0x65, 0x6d, 0x6f, 0x72, 0x79, 0x02, 0x00, 0x03, 0x72, 0x75, 0x6e, 0x00, 0x00]),
    ...sec(10, [
      0x01,
      ...body([0x00, 0x41, 0xc0, 0x00, 0x40, 0x00, 0x41, 0x7f, 0x47, 0x0b]),
    ]),
  ]);
  const probeManifest = makeManifest({
    id: 'alloc.probe',
    permissions: { commandGroups: [], net: false },
    budget: { fuel: 100_000, memoryMiB: 1, stackDepth: 16, maxCommandCalls: 4 },
    entries: [{ id: 'build', title: 'Main', exportName: 'run', inputSchema: { type: 'object', properties: {} } }],
  });
  const probeZip = packWasmPluginArchive(probeManifest, probeWasm);
  const probeInsp = await inspectWasmPluginArchive(probeZip);
  await store.install(probeZip, { approve: { approvalHash: probeInsp.approvalHash, archiveHash: probeInsp.archiveHash } });

  // Under return_neg1, memory.grow(64) returns -1 per Wasm spec without aborting the plugin.
  const softRes = await executeWasmPlugin(store, {
    pluginId: 'alloc.probe',
    entryId: 'build',
    archiveBytes: probeZip,
    memoryGrowPolicy: 'return_neg1',
    runCommand: () => ({ ok: true }),
  });
  assert.equal(softRes.ok, true);
  assert.equal(softRes.exitCode, 0, 'guest must observe spec -1 return from clamped memory.grow');
  assert.equal(softRes.metrics.deniedMemoryGrows, 1);
  assert.ok(softRes.metrics.peakMemoryPages <= softRes.metrics.memoryPageLimit);

  // Under default 'trap' policy, the same probe still fails fast with memory_exceeded.
  await assert.rejects(
    () => executeWasmPlugin(store, {
      pluginId: 'alloc.probe',
      entryId: 'build',
      archiveBytes: probeZip,
      runCommand: () => ({ ok: true }),
    }),
    (err: unknown) => err instanceof WasmPluginError && err.code === 'memory_exceeded',
  );

  // 4. Security guard: out-of-range br (blockDepth + 1) must be rejected with invalid_wasm
  //    so the synthetic outer wrapper block can never promote an invalid branch past call $meterExit.
  const forgedBrWasm = new Uint8Array([
    ...wasmHeader,
    ...sec(1, [0x01, 0x60, 0x00, 0x01, 0x7f]),
    ...sec(3, [0x01, 0x00]),
    ...sec(5, [0x01, 0x00, 0x01]),
    ...sec(7, [0x02, 0x06, 0x6d, 0x65, 0x6d, 0x6f, 0x72, 0x79, 0x02, 0x00, 0x03, 0x72, 0x75, 0x6e, 0x00, 0x00]),
    // body: i32.const 0; br 1 (invalid at blockDepth=0, would jump past synthetic wrapper's meterExit); end
    ...sec(10, [0x01, ...body([0x00, 0x41, 0x00, 0x0c, 0x01, 0x0b])]),
  ]);
  assert.throws(
    () => instrumentWasmModule(forgedBrWasm, { maxMemoryPages: 16 }),
    (err: unknown) => err instanceof WasmPluginError && err.code === 'invalid_wasm',
  );

  const forgedBrTableWasm = new Uint8Array([
    ...wasmHeader,
    ...sec(1, [0x01, 0x60, 0x00, 0x01, 0x7f]),
    ...sec(3, [0x01, 0x00]),
    ...sec(5, [0x01, 0x00, 0x01]),
    ...sec(7, [0x02, 0x06, 0x6d, 0x65, 0x6d, 0x6f, 0x72, 0x79, 0x02, 0x00, 0x03, 0x72, 0x75, 0x6e, 0x00, 0x00]),
    // body: i32.const 0; i32.const 0; br_table 1 [0] default=1 (invalid at blockDepth=0); end
    ...sec(10, [0x01, ...body([0x00, 0x41, 0x00, 0x41, 0x00, 0x0e, 0x01, 0x00, 0x01, 0x0b])]),
  ]);
  assert.throws(
    () => instrumentWasmModule(forgedBrTableWasm, { maxMemoryPages: 16 }),
    (err: unknown) => err instanceof WasmPluginError && err.code === 'invalid_wasm',
  );
});
