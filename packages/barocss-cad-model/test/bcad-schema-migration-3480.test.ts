import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CURRENT_BCAD_SCHEMA,
  MAX_BCAD_SCHEMA,
  bcadBackupPathOf,
  migrateStudioDoc,
  readStudioDocWithMigration,
  rectanglePart,
  type BcadBackupSnapshot,
} from '../dist/doc.js';

function makeLegacyPart(schema?: number): Record<string, unknown> {
  const base: Record<string, unknown> = { ...rectanglePart(40, 20, 10) };
  if (schema === undefined) {
    delete base.schema;
  } else {
    base.schema = schema;
  }
  return base;
}

test('#3480 (1): migrates legacy v0, v1, and v2 .bcad documents deterministically to v3 (and v4 when requested) without refusing', () => {
  assert.equal(CURRENT_BCAD_SCHEMA, 3);
  assert.equal(MAX_BCAD_SCHEMA, 4);

  // v0 (no schema, missing units/format) -> v1 -> v2 -> v3
  const v0Raw: Record<string, unknown> = {
    nodes: [
      { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 15] },
      { kind: 'extrude', sketch: 0, height: 8 },
    ],
  };
  const backups: BcadBackupSnapshot[] = [];
  const resV0 = migrateStudioDoc(v0Raw, {
    filePath: '/projects/bracket.bcad',
    timestamp: '2026-12-13T00:00:00.000Z',
    onBackupCreated: b => backups.push(b),
  });
  assert.equal(resV0.fromSchema, 0);
  assert.equal(resV0.toSchema, CURRENT_BCAD_SCHEMA);
  assert.equal(resV0.migrated, true);
  assert.equal(resV0.steps.length, 3, 'Expected v0->v1->v2->v3 (3 steps)');
  assert.equal(resV0.doc.schema, 3);
  assert.equal(resV0.doc.units, 'mm');
  assert.equal(backups.length, 1);
  assert.equal(backups[0].backupPath, '/projects/bracket.bcad.bak');
  assert.equal(backups[0].fromSchema, 0);
  assert.equal(backups[0].toSchema, 3);
  assert.ok(backups[0].digest.length === 16, 'Expected deterministic 64-bit hex digest');

  // v1 with non-finite legacy parameter & legacy index-based body key ("body1" -> stable b<id>)
  const v1Raw = {
    ...makeLegacyPart(1),
    parameters: { width: 40, badParam: 'not-a-number' },
    bodies: { body1: { color: '#336699' } },
  };
  const resV1 = migrateStudioDoc(v1Raw, { filePath: 'housing.bcad', includeVersionInBackupName: true });
  assert.equal(resV1.fromSchema, 1);
  assert.equal(resV1.toSchema, 3);
  assert.equal(resV1.steps.length, 2);
  assert.equal(resV1.doc.parameters.badParam, 0);
  assert.ok(resV1.warnings.some(w => w.code === 'LEGACY_PARAMETER_SANITIZED'));
  assert.ok(resV1.warnings.some(w => w.code === 'LEGACY_BODY_KEY_REMAPPED'));
  const expectedBodyKey = `b${String(resV1.doc.nodes[1].id).slice(1)}`;
  assert.ok(resV1.doc.bodies && expectedBodyKey in resV1.doc.bodies, `Legacy body1 key should remap to stable ${expectedBodyKey}`);
  assert.equal(resV1.backup?.backupPath, 'housing.v1.bcad.bak');

  // v2 -> v3 + nested legacy v1 instance doc -> v3
  const v2Assembly = {
    ...makeLegacyPart(2),
    instances: [{ id: 'sub1', doc: makeLegacyPart(1) }],
  };
  const resV2 = migrateStudioDoc(v2Assembly);
  assert.equal(resV2.fromSchema, 2);
  assert.equal(resV2.toSchema, 3);
  assert.equal(resV2.steps.length, 1);
  assert.equal(resV2.doc.schema, 3);
  assert.equal(resV2.doc.instances?.[0].doc?.schema, 3, 'Nested instance docs must also migrate to v3');

  // Explicit v3 -> v4 upgrade when targetSchema: 4 is requested (e.g. route bundle documents)
  const resV3ToV4 = migrateStudioDoc(makeLegacyPart(3), { targetSchema: 4 });
  assert.equal(resV3ToV4.fromSchema, 3);
  assert.equal(resV3ToV4.toSchema, 4);
  assert.equal(resV3ToV4.steps.length, 1);
  assert.equal(resV3ToV4.doc.schema, 4);
});

test('#3480 (2): readStudioDocWithMigration preserves verbatim pre-migration .bcad.bak content and validates strictly', () => {
  const rawText = JSON.stringify(makeLegacyPart(2), null, 2);
  const captured: BcadBackupSnapshot[] = [];
  const loaded = readStudioDocWithMigration(rawText, {
    filePath: 'plate.bcad',
    timestamp: '2026-12-13T00:10:00.000Z',
    onBackupCreated: snap => captured.push(snap),
  });
  assert.ok(!('error' in loaded), 'Legacy v2 JSON must never be refused');
  assert.equal(loaded.strictlyValid, true, `Expected strict validation to pass, got: ${loaded.validationNote ?? 'none'}`);
  assert.equal(loaded.doc.schema, 3);
  assert.equal(captured.length, 1);
  assert.equal(captured[0].backupPath, bcadBackupPathOf('plate.bcad'));
  assert.equal(captured[0].content, rawText, 'Backup snapshot must preserve exact verbatim pre-migration JSON');
  assert.equal(captured[0].byteLength, Buffer.byteLength(rawText, 'utf8'));

  // Already-current v3 file needs no migration and creates no unnecessary backup.
  const v3Text = JSON.stringify(makeLegacyPart(3));
  const v3Loaded = readStudioDocWithMigration(v3Text, { filePath: 'current.bcad' });
  assert.ok(!('error' in v3Loaded));
  assert.equal(v3Loaded.migrated, false);
  assert.equal(v3Loaded.backup, null);
  assert.equal(v3Loaded.strictlyValid, true);
});

test('#3480 (3): opening a newer schema (v5+) emits graceful forward-compatibility warning instead of refusing', () => {
  const v6Raw = makeLegacyPart(6);
  const loaded = readStudioDocWithMigration(JSON.stringify(v6Raw), { filePath: 'future.bcad' });
  assert.ok(!('error' in loaded), 'Newer schema file must open gracefully with warning instead of hard refusal');
  assert.equal(loaded.isNewerSchema, true);
  assert.equal(loaded.migrated, false);
  assert.equal(loaded.backup, null);
  assert.equal(loaded.strictlyValid, true);
  assert.ok(loaded.forwardCompatibilityWarning && loaded.forwardCompatibilityWarning.includes('v6'));
  assert.ok(loaded.warnings.some(w => w.code === 'NEWER_SCHEMA_DETECTED' && w.severity === 'warning'));
  assert.equal(loaded.doc.nodes.length, 2);
});
