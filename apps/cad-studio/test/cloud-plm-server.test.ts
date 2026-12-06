import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { BarocssError } from '@barocss/cad/api';
import { encodeStudioFile, readStudioFile, rectanglePart } from '@barocss/cad-model/doc';
import { makeVersion, makeVersions } from '@barocss/cad-model/versions';
import { createCloudStore, parseCloudShareUrl } from '../src/storage/cloudStore';
import { removeCloudDataDir, startCloudPlmServer } from '../server/cloudPlmServer';

function sampleDoc(depth = 10) {
  const base = rectanglePart(40, 20, depth);
  return { ...base, parameters: { ...base.parameters, H: depth } };
}

test('CloudPlmServer supports full createCloudStore REST CRUD, ETag concurrency, 3-way branch sync, shares, libraries, and restart durability (#1794)', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'barocss-cloud-plm-test-'));
  let srv = await startCloudPlmServer({ dataDir, port: 0, requiredToken: 'secret-team-key' });

  try {
    // 1. Health endpoint is public
    const healthRes = await fetch(`${srv.baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as { ok: boolean; libraryCount: number };
    assert.equal(health.ok, true);
    assert.ok(health.libraryCount >= 1);

    // 2. Unauthorized client is rejected with STORAGE_DENIED
    const unauthStore = createCloudStore({ baseUrl: srv.baseUrl, projectId: 'rover-v1' });
    await assert.rejects(
      () => unauthStore.list(),
      (err: unknown) => err instanceof BarocssError && err.code === 'STORAGE_DENIED',
    );

    // 3. Authenticated client writes, reads, lists, and enforces ETag optimistic concurrency
    const storeA = createCloudStore({ baseUrl: srv.baseUrl, projectId: 'rover-v1', token: 'secret-team-key' });
    const bytesV1 = encodeStudioFile(sampleDoc(10));
    const w1 = await storeA.write('chassis.bcad', bytesV1, { expect: null });
    assert.ok(w1.tag.length > 0);

    // Duplicate create with If-None-Match: * fails with STORAGE_CHANGED
    await assert.rejects(
      () => storeA.write('chassis.bcad', bytesV1, { expect: null }),
      (err: unknown) => err instanceof BarocssError && err.code === 'STORAGE_CHANGED',
    );

    const read1 = await storeA.read('chassis.bcad');
    assert.ok(read1 !== null);
    assert.equal(read1.tag, w1.tag);
    const decoded1 = await readStudioFile(read1.bytes);
    assert.ok(!('error' in decoded1));

    // Update with valid ETag succeeds; stale ETag fails with STORAGE_CHANGED
    const bytesV2 = encodeStudioFile(sampleDoc(18));
    const w2 = await storeA.write('chassis.bcad', bytesV2, { expect: w1.tag });
    assert.notEqual(w2.tag, w1.tag);
    await assert.rejects(
      () => storeA.write('chassis.bcad', bytesV1, { expect: w1.tag }),
      (err: unknown) => err instanceof BarocssError && err.code === 'STORAGE_CHANGED',
    );

    const entries = await storeA.list();
    assert.equal(entries.length, 1);
    assert.equal(entries[0].path, 'chassis.bcad');

    // 4. 3-way branch sync over real HTTP (push -> remote edit -> auto-merge!)
    const baseDoc = sampleDoc(10);
    const baseLog = makeVersions(baseDoc, { at: '2026-12-07T08:00:00Z', name: 'v1' });
    const pushed = await storeA.syncBranch('chassis.bcad', baseLog);
    assert.equal(pushed.status, 'pushed');

    const storeB = createCloudStore({ baseUrl: srv.baseUrl, projectId: 'rover-v1', token: 'secret-team-key' });
    const remoteDoc = { ...baseDoc, parameters: { ...baseDoc.parameters, W_REMOTE: 55 } };
    const { log: remoteLog } = makeVersion(baseLog, remoteDoc, { at: '2026-12-07T08:01:00Z', name: 'v2-remote' });
    const ffPush = await storeB.syncBranch('chassis.bcad', remoteLog);
    assert.equal(ffPush.status, 'fast-forward-pushed');

    const localDoc = { ...baseDoc, parameters: { ...baseDoc.parameters, L_LOCAL: 88 } };
    const { log: localLog } = makeVersion(baseLog, localDoc, { at: '2026-12-07T08:02:00Z', name: 'v2-local' });
    const merged = await storeA.syncBranch('chassis.bcad', localLog, { autoMerge: true, by: 'alice' });
    assert.equal(merged.status, 'merged');
    assert.equal(merged.doc.parameters.W_REMOTE, 55);
    assert.equal(merged.doc.parameters.L_LOCAL, 88);

    // 5. Persisted shareable URL with RBAC
    const share = await storeA.createShareUrl({
      part: 'chassis.bcad',
      branch: 'main',
      access: 'comment',
    });
    assert.ok(share.shareId && share.shareId.startsWith('sh_'));
    const parsedShare = parseCloudShareUrl(share.url);
    assert.equal(parsedShare?.projectId, 'rover-v1');
    assert.equal(parsedShare?.shareId, share.shareId);

    const shareLookup = await fetch(`${srv.baseUrl}/shares/${share.shareId}`, {
      headers: { Authorization: 'Bearer secret-team-key' },
    });
    assert.equal(shareLookup.status, 200);
    const shareJson = (await shareLookup.json()) as { access: string; part: string };
    assert.equal(shareJson.access, 'comment');
    assert.equal(shareJson.part, 'chassis.bcad');

    // 6. Team Standard-Parts Libraries (seeded + publish + SHA-256 verified readback)
    const libsBefore = await storeA.teamLibraries.list();
    assert.ok(libsBefore.some(l => l.id === 'hardware-standard' && l.parts.length >= 2));

    const pub = await storeA.teamLibraries.publishPart(
      'hardware-standard',
      { id: 'custom-sensor-mount', name: 'Custom Sensor Mount', category: 'Mounts', version: '2.1.0' },
      sampleDoc(24),
      { expect: null },
    );
    assert.equal(pub.part.id, 'custom-sensor-mount');
    const fetchedPart = await storeB.teamLibraries.readPart('hardware-standard', 'custom-sensor-mount');
    assert.equal(fetchedPart.sha256, pub.sha256);
    assert.equal(fetchedPart.doc.parameters.H, 24);

    // 7. Server restart durability test — stop server, boot fresh instance on same dataDir
    await srv.close();
    srv = await startCloudPlmServer({ dataDir, port: 0, requiredToken: 'secret-team-key' });

    const storeAfterRestart = createCloudStore({ baseUrl: srv.baseUrl, projectId: 'rover-v1', token: 'secret-team-key' });
    const persistedFile = await storeAfterRestart.read('chassis.bcad');
    assert.ok(persistedFile !== null);
    assert.equal(persistedFile.tag, w2.tag);

    const persistedPart = await storeAfterRestart.teamLibraries.readPart('hardware-standard', 'custom-sensor-mount');
    assert.equal(persistedPart.sha256, pub.sha256);

    const persistedShare = await fetch(`${srv.baseUrl}/shares/${share.shareId}`, {
      headers: { Authorization: 'Bearer secret-team-key' },
    });
    assert.equal(persistedShare.status, 200);
  } finally {
    await srv.close();
    removeCloudDataDir(dataDir);
  }
});
