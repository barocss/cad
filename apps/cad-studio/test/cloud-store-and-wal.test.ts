import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CommandStack,
  canonical,
  emptyDoc,
  withNode,
  type StudioDoc,
} from '@barocss/cad-model/doc';
import {
  applyBranch,
  makeBranch,
  makeVersion,
  makeVersions,
  readVersion,
} from '@barocss/cad-model/versions';
import {
  createCloudStore,
  createLocalCloudDemoStore,
  createMemoryCloudTransport,
  parseCloudShareUrl,
} from '../src/storage/cloudStore';
import {
  createCommandWal,
  createMemoryOpfsDir,
  openOpfsCommandWal,
} from '../src/storage/commandWal';
import { memoryStore } from '../src/storage/memoryStore';
import { readVersions, writePart, writeVersions } from '../src/storage/project';

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);
const errCode = async (p: Promise<unknown>) => {
  try {
    await p;
    return null;
  } catch (e) {
    return (e as { code?: string }).code ?? null;
  }
};

const baseDoc: StudioDoc = withNode(
  withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 20] }),
  { kind: 'extrude', sketch: 0, height: 10 },
);
const tallerDoc: StudioDoc = {
  ...baseDoc,
  parameters: { height: 18 },
  nodes: [
    baseDoc.nodes[0],
    { ...baseDoc.nodes[1], height: 18 } as StudioDoc['nodes'][number],
  ],
};
const widerDoc: StudioDoc = {
  ...baseDoc,
  parameters: { width: 60 },
  nodes: [
    { ...baseDoc.nodes[0], max: [60, 20] } as StudioDoc['nodes'][number],
    baseDoc.nodes[1],
  ],
};
const conflictHeightDoc: StudioDoc = {
  ...baseDoc,
  parameters: { height: 26 },
  nodes: [
    baseDoc.nodes[0],
    { ...baseDoc.nodes[1], height: 26 } as StudioDoc['nodes'][number],
  ],
};

const T = (min: number) => new Date(Date.UTC(2026, 11, 1, 10, min)).toISOString();

test('CloudProjectStore: CRUD, path guards, auth refusal, and ETag STORAGE_CHANGED enforcement', async () => {
  const backend = createMemoryCloudTransport({ requiredToken: 'secret-token' });
  const unauth = createCloudStore({
    baseUrl: 'https://cloud.barocss.dev/api/v1',
    projectId: 'chassis-v2',
    fetch: backend.fetch,
  });
  assert.equal(await errCode(unauth.list()), 'STORAGE_DENIED');

  const store = createCloudStore({
    baseUrl: 'https://cloud.barocss.dev/api/v1/',
    projectId: 'chassis-v2',
    name: 'Chassis V2',
    token: 'secret-token',
    fetch: backend.fetch,
  });
  assert.equal(store.kind, 'cloud');
  assert.equal(store.name, 'Chassis V2');

  assert.equal(await store.read('bracket.bcad'), null);
  const w1 = await store.write('bracket.bcad', enc('v1'), { expect: null });
  assert.ok(w1.tag.length > 0);
  assert.equal(await errCode(store.write('bracket.bcad', enc('dup'), { expect: null })), 'STORAGE_CHANGED');

  await store.write('parts/arm.bcad', enc('arm-v1'));
  const listed = await store.list();
  assert.deepEqual(listed.map(e => e.path), ['bracket.bcad', 'parts/arm.bcad']);
  assert.deepEqual((await store.list('parts')).map(e => e.path), ['parts/arm.bcad']);

  const read1 = await store.read('bracket.bcad');
  assert.ok(read1);
  assert.equal(dec(read1.bytes), 'v1');
  assert.equal(read1.tag, w1.tag);

  // Optimistic compare-and-set update succeeds with matching ETag and refuses stale ETag
  const w2 = await store.write('bracket.bcad', enc('v2'), { expect: w1.tag });
  assert.notEqual(w2.tag, w1.tag);
  assert.equal(await errCode(store.write('bracket.bcad', enc('stale'), { expect: w1.tag })), 'STORAGE_CHANGED');
  assert.equal(dec((await store.read('bracket.bcad'))!.bytes), 'v2');

  // Remove checks ETag precondition and is idempotent without precondition
  assert.equal(await errCode(store.remove('bracket.bcad', { expect: w1.tag })), 'STORAGE_CHANGED');
  await store.remove('bracket.bcad', { expect: w2.tag });
  assert.equal(await store.read('bracket.bcad'), null);
  assert.equal(await errCode(store.remove('bracket.bcad', { expect: w2.tag })), 'STORAGE_CHANGED');
  await store.remove('bracket.bcad');

  // Invalid project paths are refused before network calls
  for (const bad of ['', '/abs.bcad', '../escape.bcad', 'a/../b.bcad', 'con.bcad']) {
    assert.equal(await errCode(store.write(bad, enc('x'))), 'STORAGE_PATH', bad);
  }
});

test('CloudProjectStore: shareable URL creation and parsing round-trip', async () => {
  const backend = createMemoryCloudTransport({ now: () => T(0) });
  const store = createCloudStore({
    baseUrl: 'https://cloud.barocss.dev/api/v1',
    projectId: 'robot-arm',
    appOrigin: 'https://studio.barocss.dev',
    fetch: backend.fetch,
  });
  const share = await store.createShareUrl({
    part: 'assemblies/wrist.bcad',
    branch: 'feat-stiffener',
    versionId: 'v0000000000000001',
    access: 'comment',
  });
  assert.ok(share.shareId?.startsWith('shr_'));
  assert.equal(share.access, 'comment');
  const parsed = parseCloudShareUrl(share.url);
  assert.deepEqual(parsed, {
    baseUrl: 'https://cloud.barocss.dev/api/v1',
    projectId: 'robot-arm',
    part: 'assemblies/wrist.bcad',
    branch: 'feat-stiffener',
    versionId: 'v0000000000000001',
    access: 'comment',
    shareId: share.shareId,
  });
  assert.equal(parseCloudShareUrl('https://example.com/unrelated'), null);
});

test('CloudProjectStore: branch sync handles push, up-to-date, fast-forward pull/push, conflicts, and auto-merge', async () => {
  const backend = createMemoryCloudTransport();
  const store = createCloudStore({
    baseUrl: 'https://cloud.barocss.dev/api/v1',
    projectId: 'sync-proj',
    fetch: backend.fetch,
  });

  await writePart(store, 'bracket.bcad', baseDoc);
  const logV1 = makeVersions(baseDoc, { at: T(0), name: 'Base' });

  // 1. Initial push when remote has no version log yet
  const pushed = await store.syncBranch('bracket.bcad', logV1);
  assert.equal(pushed.status, 'pushed');

  // 2. Syncing same head is up-to-date
  const upToDate = await store.syncBranch('bracket.bcad', logV1);
  assert.equal(upToDate.status, 'up-to-date');

  // 3. Fast-forward push when local advances ahead of remote
  const logV2 = makeVersion(logV1, tallerDoc, { at: T(1), name: 'Taller' }).log;
  const ffPush = await store.syncBranch('bracket.bcad', logV2);
  assert.equal(ffPush.status, 'fast-forward-pushed');

  // 4. Fast-forward pull when another client has only V1
  const ffPull = await store.syncBranch('bracket.bcad', logV1);
  assert.equal(ffPull.status, 'fast-forward-pulled');
  assert.equal(canonical(readVersion(ffPull.log, ffPull.head)), canonical(tallerDoc));

  // 5. Diverged with clean non-overlapping edits -> diverged preview & autoMerge
  const logLocalClean = makeVersion(logV1, widerDoc, { at: T(2), name: 'Wider' }).log;
  const divergedClean = await store.syncBranch('bracket.bcad', logLocalClean, { autoMerge: false });
  assert.equal(divergedClean.status, 'diverged');
  assert.equal(divergedClean.conflicts.length, 0);
  assert.ok(divergedClean.mergedPreview);

  const autoMerged = await store.syncBranch('bracket.bcad', logLocalClean, { autoMerge: true, at: T(3), by: 'alice' });
  assert.equal(autoMerged.status, 'merged');
  assert.equal(autoMerged.doc.parameters?.height, 18);
  assert.equal(autoMerged.doc.parameters?.width, 60);

  // 6. Diverged with conflicting height parameter -> returns structured conflicts
  const logConflict = makeVersion(logV1, conflictHeightDoc, { at: T(4), name: 'ConflictHeight' }).log;
  const divergedConflict = await store.syncBranch('bracket.bcad', logConflict, { autoMerge: true });
  assert.equal(divergedConflict.status, 'diverged');
  assert.ok(divergedConflict.conflicts.some(c => c.where === 'parameter:height'));

  // Verify persisted log on cloud matches latest merged state
  const storedLog = await readVersions(store, 'bracket.bcad');
  assert.ok(storedLog && 'log' in storedLog);
  assert.equal(storedLog.log.branches.find(b => b.name === 'main')?.head, autoMerged.head);
});

test('CloudProjectStore: teamLibraries list, publish, SHA-256 verification, and tamper refusal', async () => {
  const backend = createMemoryCloudTransport({ now: () => T(5) });
  const store = createCloudStore({
    baseUrl: 'https://cloud.barocss.dev/api/v1',
    projectId: 'std-consumer',
    fetch: backend.fetch,
  });

  const pub1 = await store.teamLibraries.publishPart(
    'fasteners',
    { id: 'bracket-40', name: '40mm L-Bracket', category: 'brackets', version: '1.0.0', tags: ['m6'] },
    baseDoc,
    { expect: null },
  );
  assert.equal(pub1.part.id, 'bracket-40');
  assert.equal(pub1.sha256.length, 64);

  // Duplicate create refused with STORAGE_CHANGED
  assert.equal(
    await errCode(
      store.teamLibraries.publishPart(
        'fasteners',
        { id: 'bracket-40', name: 'Dup', category: 'brackets', version: '1.0.1' },
        tallerDoc,
        { expect: null },
      ),
    ),
    'STORAGE_CHANGED',
  );

  // Read back and verify doc + SHA-256
  const libs = await store.teamLibraries.list();
  assert.equal(libs.length, 1);
  assert.equal(libs[0].parts.length, 1);
  const loaded = await store.teamLibraries.readPart('fasteners', 'bracket-40');
  assert.equal(loaded.sha256, pub1.sha256);
  assert.equal(canonical(loaded.doc), canonical(baseDoc));

  // Tamper stored blob bytes without updating catalog SHA-256 -> refused with STORAGE_CHANGED
  const storedBlob = backend.libraryBlobs.get('fasteners/bracket-40')!;
  storedBlob.bytes[storedBlob.bytes.length - 1] ^= 0xff;
  assert.equal(await errCode(store.teamLibraries.readPart('fasteners', 'bracket-40')), 'STORAGE_CHANGED');

  // Local cloud demo store comes pre-seeded with verified team standard parts
  const demo = createLocalCloudDemoStore('demo-team');
  const demoLibs = await demo.teamLibraries.list();
  assert.ok(demoLibs.length >= 1 && demoLibs[0].parts.length >= 2);
  const demoPart = await demo.teamLibraries.readPart(demoLibs[0].id, demoLibs[0].parts[0].id);
  assert.ok(demoPart.doc.nodes.length >= 2);
});

test('OPFS Crash-Safe Command Log WAL: write, replay, auto-compaction, and torn-frame recovery', async () => {
  const opfsRoot = createMemoryOpfsDir('opfs');
  let clock = 10_000;
  const now = () => (clock += 100);

  const { wal, store } = await openOpfsCommandWal<StudioDoc>('robot-chassis', 'bracket.bcad', {
    opfsRoot,
    compactEvery: 3,
    now,
  });

  // Build #914 CommandStack edits and persist each step to WAL
  const stack = new CommandStack<StudioDoc>(baseDoc, { now });
  await wal.append(stack.state, { op: 'init', label: 'Initial document' });

  stack.push(tallerDoc, 'Increase height to 18mm');
  await wal.append(stack.state, { op: 'push', label: 'Increase height to 18mm' });

  stack.push(widerDoc, 'Widen base to 60mm');
  const r3 = await wal.append(stack.state, { op: 'push', label: 'Widen base to 60mm' });
  assert.equal(r3.compacted, true, '3rd frame should trigger atomic checkpoint compaction');

  // Undo + new push after compaction (creates post-checkpoint WAL frames)
  stack.undo();
  await wal.append(stack.state, { op: 'undo' });

  stack.push(conflictHeightDoc, 'Set height to 26mm');
  await wal.append(stack.state, { op: 'push', label: 'Set height to 26mm' });

  // Simulate abrupt browser tab crash mid-write: append a truncated torn JSON line and a tampered frame
  const existingJournal = (await store.read(wal.journalPath))!;
  const torn = enc('{"format":"barocss-command-wal","version":1,"seq":99,"op":"push","doc":');
  const tampered = enc(
    JSON.stringify({
      format: 'barocss-command-wal',
      version: 1,
      seq: 100,
      ts: 99999,
      op: 'push',
      revision: 99,
      nextEntryId: 99,
      doc: emptyDoc(),
      sha256: '0'.repeat(64),
    }) + '\n',
  );
  const corrupted = new Uint8Array(existingJournal.bytes.byteLength + torn.byteLength + tampered.byteLength + 1);
  corrupted.set(existingJournal.bytes, 0);
  corrupted.set(torn, existingJournal.bytes.byteLength);
  corrupted[existingJournal.bytes.byteLength + torn.byteLength] = 0x0a;
  corrupted.set(tampered, existingJournal.bytes.byteLength + torn.byteLength + 1);
  await store.write(wal.journalPath, corrupted);

  // Fresh session opens the same OPFS directory and recovers with ZERO loss of committed edits
  const { wal: recoveredWal } = await openOpfsCommandWal<StudioDoc>('robot-chassis', 'bracket.bcad', { opfsRoot });
  const recovery = await recoveredWal.recover();
  assert.ok(recovery);
  assert.equal(recovery.fromCheckpoint, true);
  assert.equal(recovery.recoveredFrames, 2);
  assert.equal(recovery.discardedFrames, 2);
  assert.equal(canonical(recovery.stack.doc), canonical(conflictHeightDoc));
  assert.equal(recovery.stack.canUndo, true);
  assert.deepEqual(recovery.stack.undoLabels, ['Set height to 26mm', 'Increase height to 18mm']);

  // Undo on the recovered stack brings back the exact prior state
  recovery.stack.undo();
  assert.equal(canonical(recovery.stack.doc), canonical(tallerDoc));

  // Clear removes WAL cleanly
  await recoveredWal.clear();
  assert.equal(await recoveredWal.recover(), null);
});

test('CommandWal works over any ProjectStore (memoryStore) and recovers without prior checkpoint', async () => {
  const store = memoryStore('WAL-Test');
  const wal = createCommandWal<StudioDoc>(store, 'arm.bcad', { compactEvery: 50 });
  const stack = new CommandStack<StudioDoc>(baseDoc);
  await wal.append(stack.state, { op: 'init' });
  stack.push(tallerDoc, 'Raise wall');
  await wal.append(stack.state, { op: 'push', label: 'Raise wall' });
  stack.undo();
  await wal.append(stack.state, { op: 'undo' });
  stack.redo();
  await wal.append(stack.state, { op: 'redo' });

  const wal2 = createCommandWal<StudioDoc>(store, 'arm.bcad', { compactEvery: 50 });
  const recovered = await wal2.recover();
  assert.ok(recovered);
  assert.equal(recovered.fromCheckpoint, false);
  assert.equal(recovered.recoveredFrames, 4);
  assert.equal(canonical(recovered.stack.doc), canonical(tallerDoc));
  assert.equal(recovered.stack.undoLabel, 'Raise wall');

  // Also test versions branch write/read round-trip on CloudProjectStore
  const backend = createMemoryCloudTransport();
  const cloud = createCloudStore({ baseUrl: 'https://cloud.barocss.dev/api/v1', projectId: 'branches', fetch: backend.fetch });
  let log = makeVersions(baseDoc, { at: T(0), name: 'Start' });
  log = makeBranch(log, 'wide');
  log = applyBranch(log, 'wide', baseDoc).log;
  log = makeVersion(log, widerDoc, { at: T(1), name: 'Wide' }).log;
  await writeVersions(cloud, 'arm.bcad', log, { expect: null });
  const readBack = await readVersions(cloud, 'arm.bcad');
  assert.ok(readBack && 'log' in readBack);
  assert.equal(canonical(readVersion(readBack.log, 'Wide')), canonical(widerDoc));
});
