import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyDoc, starterDoc, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { encodeStudioFile } from '@barocss/cad-model/engine/container';
import { memoryStore } from '../src/storage/memoryStore';
import { autosavePath, writeAutosave, writePart } from '../src/storage/project';
import { docStore } from '../server/cadDoc';

const corruptDoc = (): StudioDoc => {
  const base = starterDoc();
  return { ...base, nodes: [...base.nodes, { kind: 'corrupted-node-kind' } as never] };
};

test('writePart and writeAutosave refuse corrupted documents without overwriting saved bytes', async () => {
  const store = memoryStore('save-guard');
  const good = starterDoc();
  const initial = await writePart(store, 'part.bcad', good);
  const auto = await writeAutosave(store, 'part.bcad', good);

  await assert.rejects(
    async () => await writePart(store, 'part.bcad', corruptDoc()),
    error => error instanceof Error && /round-trip read validation failed/i.test(error.message),
  );
  await assert.rejects(
    async () => await writeAutosave(store, 'part.bcad', corruptDoc()),
    error => error instanceof Error && /round-trip read validation failed/i.test(error.message),
  );

  assert.deepEqual((await store.read('part.bcad'))?.bytes, initial.bytes);
  assert.deepEqual((await store.read(autosavePath('part.bcad')))?.bytes, auto.bytes);
});

test('docStore.save refuses un-openable documents leaving existing .bcad on disk byte-identical', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cad-save-guard-'));
  try {
    const file = join(dir, 'model.bcad');
    const valid = starterDoc();
    const expectedBytes = encodeStudioFile(valid);
    writeFileSync(file, expectedBytes);

    const store = docStore(file);
    const loaded = await store.open();
    assert.ok('doc' in loaded);

    const bad = corruptDoc();
    const err = store.save({ doc: bad, changed: true, version: 2 }, 'change');
    assert.equal(typeof err, 'string');
    assert.match(err as string, /round-trip read validation failed/i);
    assert.deepEqual(new Uint8Array(readFileSync(file)), expectedBytes);

    // Non-empty bad schema version also refuses cleanly before touching disk.
    const badSchema = { ...emptyDoc(), schema: 999 } as unknown as StudioDoc;
    const schemaErr = store.save({ doc: badSchema, changed: true, version: 3 }, 'change');
    assert.equal(typeof schemaErr, 'string');
    assert.deepEqual(new Uint8Array(readFileSync(file)), expectedBytes);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
