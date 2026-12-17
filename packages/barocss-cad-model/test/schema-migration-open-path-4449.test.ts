import assert from 'node:assert/strict';
import test from 'node:test';
import {
  encodeStudioFile,
  openStudioFileWithTrustedCache,
  readStudioFile,
  readStudioFileWithCache,
} from '../src/engine/container';
import { rectanglePart } from '../src/engine/doc';
import type { BcadBackupSnapshot } from '../src/engine/schemaMigration';

function toBytes(obj: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(obj, null, 2));
}

test('#4449: readStudioFile and openStudioFileWithTrustedCache migrate v0, v1, and v2 documents to v3 and emit .bak snapshots', async () => {
  const base = rectanglePart(20, 12, 6);

  // v0 (no schema, missing units/parameters)
  const v0Raw = {
    nodes: base.nodes.map(({ id: _id, ...rest }) => rest),
  };
  let v0Backup: BcadBackupSnapshot | null = null;
  const openedV0 = await readStudioFile(toBytes(v0Raw), {
    filePath: '/workspace/part-v0.bcad',
    onBackupCreated: (snap) => {
      v0Backup = snap;
    },
  });
  assert.ok('doc' in openedV0, JSON.stringify(openedV0));
  assert.equal(openedV0.doc.schema, 3);
  assert.equal(openedV0.doc.units, 'mm');
  assert.equal(openedV0.migration?.fromSchema, 0);
  assert.equal(openedV0.migration?.toSchema, 3);
  assert.equal(openedV0.migration?.migrated, true);
  assert.ok(v0Backup !== null);
  assert.equal((v0Backup as BcadBackupSnapshot).backupPath, '/workspace/part-v0.bcad.bak');
  assert.equal((v0Backup as BcadBackupSnapshot).content, JSON.stringify(v0Raw, null, 2));

  // v1 (non-finite parameter sanitized + stable feature IDs assigned)
  const v1Raw = {
    format: 'barocss-cad-model',
    schema: 1,
    units: 'mm',
    parameters: { width: 20, broken: 'NaN' },
    nodes: base.nodes.map(({ id: _id, ...rest }) => rest),
  };
  const openedV1 = await readStudioFileWithCache(toBytes(v1Raw), {
    filePath: '/workspace/part-v1.bcad',
  });
  assert.ok('doc' in openedV1, JSON.stringify(openedV1));
  assert.equal(openedV1.doc.schema, 3);
  assert.equal(openedV1.doc.parameters.broken, 0);
  assert.equal(openedV1.backup?.backupPath, '/workspace/part-v1.bcad.bak');

  // v2 (index-based body key remapped to stable b<k> + opened through trusted-cache open path)
  const v2Raw = {
    ...base,
    schema: 2,
    bodies: { '1': { name: 'Housing', color: '#336699' } },
  };
  const v2Backups: BcadBackupSnapshot[] = [];
  const openedV2 = await openStudioFileWithTrustedCache(toBytes(v2Raw), {
    filePath: '/workspace/part-v2.bcad',
    onBackupCreated: (snap) => v2Backups.push(snap),
  });
  assert.equal(openedV2.ok, true);
  if (openedV2.ok) {
    assert.equal(openedV2.doc.schema, 3);
    assert.ok(openedV2.doc.bodies && Object.values(openedV2.doc.bodies).some((b) => b.name === 'Housing'));
    assert.equal(v2Backups.length, 1);
    assert.equal(v2Backups[0].backupPath, '/workspace/part-v2.bcad.bak');
  }

  // Native v3 file opens with zero migration overhead or spurious backup
  const v3Opened = await readStudioFile(encodeStudioFile(base));
  assert.ok('doc' in v3Opened);
  assert.equal(v3Opened.migration, undefined);
  assert.equal(v3Opened.backup, undefined);
  assert.deepEqual(v3Opened.doc, base);
});

test('#4449: readStudioFile surfaces forward-compatibility warning when opening newer schema (v5+) while still rejecting non-model JSON', async () => {
  const base = rectanglePart(15, 15, 8);
  const v6Raw = { ...base, schema: 6 };

  const openedNewer = await readStudioFile(toBytes(v6Raw), { filePath: '/workspace/future.bcad' });
  assert.ok('doc' in openedNewer, JSON.stringify(openedNewer));
  assert.equal(openedNewer.migration?.isNewerSchema, true);
  assert.equal(openedNewer.migration?.fromSchema, 6);
  assert.ok(openedNewer.forwardCompatibilityWarning?.includes('newer .bcad schema (v6'));
  assert.ok(openedNewer.notes.some((n) => n.includes('newer .bcad schema (v6')));
  assert.ok(openedNewer.warnings?.some((w) => w.code === 'NEWER_SCHEMA_DETECTED'));
  assert.equal(openedNewer.backup, undefined);

  // Non-model JSON still refuses cleanly
  const nonModel = await readStudioFile(toBytes({ hello: 1 }));
  assert.ok('error' in nonModel);
  assert.match(nonModel.error, /not a BaroCSS model/);
});
