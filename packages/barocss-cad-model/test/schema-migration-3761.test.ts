import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createBcadBackupSnapshot,
  migrateStudioDoc,
  readStudioDocWithMigration,
  rectanglePart,
  type BcadBackupSnapshot,
} from '../dist/doc.js';

function refFnv1a64Utf8Hex(text: string): string {
  const bytes = Buffer.from(text, 'utf8');
  let h = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (const b of bytes) {
    h ^= BigInt(b);
    h = (h * prime) & mask;
  }
  return h.toString(16).padStart(16, '0');
}

test('#3761 (1): sm_migrateV1ToV2 uses two-pass ID scan so existing n<k> IDs and pre-existing duplicates never collide', () => {
  // Missing nextId: nodes[0] lacks id while nodes[1] already holds id='n1'
  const v1MissingNextId = {
    schema: 1,
    nodes: [
      { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 10] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 8 },
    ],
  };
  const res = migrateStudioDoc(v1MissingNextId);
  const ids = res.doc.nodes.map(n => n.id);
  assert.equal(new Set(ids).size, ids.length, `expected unique node IDs, got [${ids.join(', ')}]`);
  assert.equal(res.doc.nodes[1].id, 'n1', 'existing valid id n1 must be preserved');
  assert.equal(res.doc.nodes[0].id, 'n2', 'unassigned node must get collision-free n2');
  assert.equal(res.doc.nextId, 3);

  // Pre-existing duplicate IDs in v1 doc must be deduplicated cleanly
  const v1Duplicates = {
    schema: 1,
    nodes: [
      { id: 'n1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 10] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 8 },
      { id: 'n5', kind: 'sketch', profile: 'circle', center: [5, 5], radius: 2 },
    ],
  };
  const dupRes = migrateStudioDoc(v1Duplicates);
  const dupIds = dupRes.doc.nodes.map(n => n.id);
  assert.equal(new Set(dupIds).size, 3, `duplicate IDs must be reassigned, got [${dupIds.join(', ')}]`);
  assert.equal(dupRes.doc.nodes[0].id, 'n1');
  assert.equal(dupRes.doc.nodes[2].id, 'n5');
  assert.equal(dupRes.doc.nodes[1].id, 'n6');
  assert.equal(dupRes.doc.nextId, 7);
});

test('#3761 (2): v4 -> v3 downgrade strips routeBundles, validates strictly on nested docs, and propagates nestedMigrated to parent backup', () => {
  const v4Doc: Record<string, unknown> = {
    ...rectanglePart(30, 20, 10),
    schema: 4,
    routeBundles: [{ id: 'rb1', name: 'Harness A', segments: [] }],
  };

  // Explicit targetSchema: 3 downgrade
  const downgraded = migrateStudioDoc(v4Doc, {
    targetSchema: 3,
    filePath: 'harness.bcad',
    timestamp: '2026-12-14T00:00:00.000Z',
  });
  assert.equal(downgraded.fromSchema, 4);
  assert.equal(downgraded.toSchema, 3);
  assert.equal(downgraded.doc.schema, 3);
  assert.equal(downgraded.migrated, true);
  assert.equal('routeBundles' in downgraded.doc, false, 'routeBundles must be removed when downgrading to v3');
  assert.ok(downgraded.backup !== null, 'downgrade must produce a pre-migration backup snapshot');
  assert.ok(downgraded.steps.some(s => s.fromSchema === 4 && s.toSchema === 3));
  assert.ok(downgraded.warnings.some(w => w.severity === 'warning' && w.path === 'routeBundles'));

  // Parent v3 doc containing schema: 4 nested instance doc & pendingPart doc must downgrade nested docs and pass strict validation
  const parentWithV4Nested = {
    ...rectanglePart(50, 40, 12),
    schema: 3,
    instances: [{ id: 'inst1', doc: v4Doc }],
    pendingParts: { p1: { id: 'p1', name: 'Pending', doc: v4Doc } },
  };
  const rawParentText = JSON.stringify(parentWithV4Nested, null, 2);
  const captured: BcadBackupSnapshot[] = [];
  const loaded = readStudioDocWithMigration(rawParentText, {
    filePath: 'assembly.bcad',
    onBackupCreated: snap => captured.push(snap),
  });
  assert.ok(!('error' in loaded));
  assert.equal(loaded.strictlyValid, true, `expected strictlyValid=true, got: ${loaded.validationNote ?? 'none'}`);
  assert.equal(loaded.migrated, true, 'nested v4->v3 downgrade must propagate migrated=true to parent');
  assert.equal(captured.length, 1, 'parent must receive verbatim pre-migration backup when nested docs migrate');
  assert.equal(captured[0].content, rawParentText);
  assert.equal(loaded.doc.instances?.[0].doc?.schema, 3);
  assert.equal('routeBundles' in (loaded.doc.instances?.[0].doc ?? {}), false);
  const pendingDoc = (loaded.doc as unknown as { pendingParts?: Record<string, { doc?: Record<string, unknown> }> }).pendingParts?.p1?.doc;
  assert.equal(pendingDoc?.schema, 3);
  assert.equal('routeBundles' in (pendingDoc ?? {}), false);

  // Parent v3 doc containing legacy v1 nested doc must also emit migrated=true and backup snapshot
  const v1Nested: Record<string, unknown> = { ...rectanglePart(15, 15, 5), schema: 1 };
  const parentWithV1Nested = {
    ...rectanglePart(40, 30, 10),
    schema: 3,
    instances: [{ id: 'legacy_sub', doc: v1Nested }],
  };
  const legacyRes = readStudioDocWithMigration(JSON.stringify(parentWithV1Nested), { filePath: 'legacy_asm.bcad' });
  assert.ok(!('error' in legacyRes));
  assert.equal(legacyRes.strictlyValid, true);
  assert.equal(legacyRes.migrated, true);
  assert.ok(legacyRes.backup !== null);
  assert.equal(legacyRes.doc.instances?.[0].doc?.schema, 3);
});

test('#3761 (3): FNV-1a 64-bit digest matches standard vectors and distinguishes UTF-8 non-ASCII strings without byte truncation', () => {
  // Standard 64-bit FNV-1a test vectors
  assert.equal(createBcadBackupSnapshot('', 0, 3).digest, 'cbf29ce484222325');
  assert.equal(createBcadBackupSnapshot('foobar', 0, 3).digest, '85944171f73967e8');

  // Previously colliding non-ASCII strings under broken `charCodeAt & 0xff`
  const dGa = createBcadBackupSnapshot('\uAC00', 0, 3);
  const dNul = createBcadBackupSnapshot('\0', 0, 3);
  assert.notEqual(dGa.digest, dNul.digest, 'Korean U+AC00 must not collide with NUL');
  assert.equal(dGa.digest, refFnv1a64Utf8Hex('\uAC00'));
  assert.equal(dGa.byteLength, 3);

  const dLStroke = createBcadBackupSnapshot('\u0141', 0, 3);
  const dAsciiA = createBcadBackupSnapshot('A', 0, 3);
  assert.notEqual(dLStroke.digest, dAsciiA.digest, 'U+0141 must not collide with ASCII A');
  assert.equal(dLStroke.digest, refFnv1a64Utf8Hex('\u0141'));

  // 4-byte UTF-8 surrogate pair
  const emoji = '브래킷-🔧-v1';
  const dEmoji = createBcadBackupSnapshot(emoji, 1, 3);
  assert.equal(dEmoji.digest, refFnv1a64Utf8Hex(emoji));
  assert.equal(dEmoji.byteLength, Buffer.byteLength(emoji, 'utf8'));
});
