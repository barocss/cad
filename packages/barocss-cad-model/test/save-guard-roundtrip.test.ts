import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, starterDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { readStudioDoc } from '../src/engine/migrate';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { encodeStudioFile, isContainer, readStudioFile, validateSafeSave, validateSafeSaveSync } from '../src/engine/container';
import { meshInMM, readMeshFile } from '../src/engine/meshImport';
import { meshNodeBlobs } from '../src/engine/blobs';
import { evaluatePart } from '../src/engine/evaluate';

test('encodeStudioFile blocks un-openable/corrupted documents via readStudioDoc round-trip before returning bytes', () => {
  const base = starterDoc();
  const corruptCases: { label: string; mutate: (doc: StudioDoc) => unknown; match: RegExp }[] = [
    {
      label: 'unknown schema version',
      mutate: d => ({ ...d, schema: 99 }),
      match: /document schema is unsupported|round-trip read validation failed/i,
    },
    {
      label: 'unknown node kind',
      mutate: d => ({ ...d, nodes: [...d.nodes, { kind: 'corrupt-bogus-feature', foo: 1 } as never] }),
      match: /round-trip read validation failed/i,
    },
    {
      label: 'NaN numeric parameter converted to null in JSON',
      mutate: d => ({
        ...d,
        parameters: { ...d.parameters, badParam: Number.NaN },
      }),
      match: /round-trip read validation failed/i,
    },
    {
      label: 'Infinity numeric shell field converted to null in JSON',
      mutate: d => ({ ...d, nodes: [...d.nodes, { kind: 'shell', target: 1, open: [], floorThickness: Number.POSITIVE_INFINITY } as never] }),
      match: /round-trip read validation failed/i,
    },
    {
      label: 'corrupted units field',
      mutate: d => ({ ...d, units: 'inches' }),
      match: /round-trip read validation failed/i,
    },
    {
      label: 'corrupted serialized payload via toJSON',
      mutate: d => ({ ...d, toJSON: () => ({ ...d, nodes: 'corrupt' }) }),
      match: /round-trip read validation failed/i,
    },
  ];

  for (const entry of corruptCases) {
    const broken = entry.mutate(base) as StudioDoc;
    assert.throws(
      () => encodeStudioFile(broken),
      error => error instanceof Error && entry.match.test(error.message),
      `expected save guard to refuse ${entry.label}`,
    );
  }
});

test('encodeStudioFile validates BCADPACK document chunks cleanly and permits valid round-trips', async () => {
  const stl = new Uint8Array(readFileSync(join(resolve(import.meta.dirname, '..'), 'test/fixtures/block-cm.stl')));
  const imported = meshInMM(readMeshFile('block-cm.stl', stl), 'cm');
  const meshNode = await meshNodeBlobs(
    { kind: 'mesh' as const, name: 'block', unit: 'cm', representation: 'facets' as const },
    imported.positions,
    imported.indices,
  );
  const validDoc = withNode(emptyDoc(), meshNode);
  const bytes = encodeStudioFile(validDoc);
  assert.ok(isContainer(bytes));
  const reopened = await readStudioFile(bytes);
  assert.ok('doc' in reopened);

  const corruptedContainerDoc = {
    ...validDoc,
    nodes: [...validDoc.nodes, { kind: 'shell', target: 0, open: [], floorThickness: Number.POSITIVE_INFINITY } as never],
  };
  assert.throws(
    () => encodeStudioFile(corruptedContainerDoc),
    error => error instanceof Error && /round-trip read validation failed/i.test(error.message),
  );

  // Confirm plain JSON save round-trip succeeds without altering valid baseline behavior.
  const starterBytes = encodeStudioFile(starterDoc());
  const roundTrip = readStudioDoc(new TextDecoder().decode(starterBytes));
  assert.ok('doc' in roundTrip);
});

test('validateSafeSaveSync and validateSafeSave verify JSON, BCADPACK blobs, display-mesh-cache, and surface structured refusals', async () => {
  // 1. Plain JSON round-trip check
  const starter = starterDoc();
  const jsonSync = validateSafeSaveSync(starter);
  assert.equal(jsonSync.ok, true);
  if (jsonSync.ok) {
    assert.equal(jsonSync.report.format, 'json');
    assert.equal(jsonSync.report.chunks, 0);
    assert.equal(jsonSync.report.blobs, 0);
  }
  const jsonAsync = await validateSafeSave(starter);
  assert.equal(jsonAsync.ok, true);
  if (jsonAsync.ok) {
    assert.equal(jsonAsync.format, 'json');
    assert.ok(jsonAsync.byteLength > 0);
  }

  // 2. BCADPACK container with mesh blobs AND evaluated display-mesh-cache snapshot
  const stl = new Uint8Array(readFileSync(join(resolve(import.meta.dirname, '..'), 'test/fixtures/block-cm.stl')));
  const imported = meshInMM(readMeshFile('block-cm.stl', stl), 'cm');
  const meshNode = await meshNodeBlobs(
    { kind: 'mesh' as const, name: 'block', unit: 'cm', representation: 'facets' as const },
    imported.positions,
    imported.indices,
  );
  const meshDoc = withNode(emptyDoc(), meshNode);
  const ev = evaluatePart(meshDoc, 1);
  assert.equal(ev.ok, true);
  const packAsync = await validateSafeSave(meshDoc, { cachedBodies: ev.bodies });
  assert.equal(packAsync.ok, true);
  if (packAsync.ok) {
    assert.equal(packAsync.format, 'bcadpack');
    assert.equal(packAsync.blobs, 2);
    assert.ok(packAsync.chunks >= 4); // document + 2 blobs + display-mesh-cache
    const reopened = await readStudioFile(packAsync.bytes);
    assert.ok('doc' in reopened);
  }

  // 3. Unloaded blob triggers structured Safe Save refusal
  const missingBlobDoc = withNode(emptyDoc(), {
    kind: 'mesh',
    name: 'ghost',
    unit: 'mm',
    representation: 'facets',
    blob: { positions: 'deadbeef'.repeat(8), indices: 'cafebabe'.repeat(8) },
  });
  const blobFail = await validateSafeSave(missingBlobDoc);
  assert.equal(blobFail.ok, false);
  if (!blobFail.ok) {
    assert.equal(blobFail.code, 'MESH_NOT_LOADED');
    assert.equal(blobFail.stage, 'blob-completeness');
    assert.equal(blobFail.format, 'bcadpack');
    assert.match(blobFail.reason, /not loaded/i);
  }

  // 4. Corrupt node triggers structured doc-roundtrip refusal
  const badNodeDoc = {
    ...starter,
    nodes: [...starter.nodes, { kind: 'bogus-node' } as never],
  } as unknown as StudioDoc;
  const nodeFail = validateSafeSaveSync(badNodeDoc);
  assert.equal(nodeFail.ok, false);
  if (!nodeFail.ok) {
    assert.equal(nodeFail.code, 'VALUE');
    assert.equal(nodeFail.stage, 'doc-roundtrip');
    assert.match(nodeFail.reason, /round-trip read validation failed/i);
  }
});
