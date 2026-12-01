import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, starterDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { readStudioDoc } from '../src/engine/migrate';
import { encodeStudioFile, isContainer, readStudioFile } from '../src/engine/container';
import { meshInMM, readMeshFile } from '../src/engine/meshImport';
import { meshNodeBlobs } from '../src/engine/blobs';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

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
