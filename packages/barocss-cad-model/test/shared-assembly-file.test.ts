import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeStudioFile, encodeStudioFile, matchesStudioFileDigest, readStudioFileWithCache, validateSafeSave } from '../src/engine/container';
import { WireSender, WireReceiver } from '../src/engine/wireDoc';
import { flattenShopView } from '../src/engine/shopRows';
import { sha256Hex } from '../src/util/sha256';
import { sharedAssembly } from './fixtures/shared-assembly';

for (const [count, parts, racks] of [[2048, 1, 1], [9182, 518, 28]]) {
  test(`Save and reopen ${count} occurrences in rigid assemblies`, async () => {
    const doc = sharedAssembly(count, parts, racks);
    // A separately allocated but identical definition must still deduplicate.
    doc.instances![0].doc = structuredClone(doc.instances![0].doc);
    const saved = await validateSafeSave(doc);
    assert.ok(saved.ok, JSON.stringify(saved.ok ? null : saved));
    const { text } = await decodeStudioFile(saved.bytes);
    const table = JSON.parse(text).documents;
    assert.equal(table.length, parts + racks + 1);
    assert.equal(table.filter((row: { nodes: unknown[] }) => row.nodes.length > 0).length, parts);
    const result = await readStudioFileWithCache(saved.bytes);
    assert.ok('doc' in result);
    assert.deepEqual(result.doc, doc);
  });
}

test('read inline placements and preserve different geometry under the same part ID', async () => {
  const doc = sharedAssembly(8, 2, 1);
  const placed = doc.instances![1].doc.instances!;
  placed[0].part = { ...doc.instances![0].part!, rev: 'B' };
  const inline = await readStudioFileWithCache(new TextEncoder().encode(JSON.stringify(doc)));
  assert.ok('doc' in inline);
  const reopened = await readStudioFileWithCache(encodeStudioFile(inline.doc));
  assert.ok('doc' in reopened);
  assert.deepEqual(reopened.doc, doc);
  assert.notEqual(reopened.doc.instances![0].doc, reopened.doc.instances![1].doc.instances![0].doc);
});

test('reject invalid references and bound physical and expanded assembly sizes', async () => {
  const base = sharedAssembly(2, 1, 1);
  const part = base.instances![0].doc;
  const group = (...indices: number[]) => ({ ...base, instances: indices.map((doc, k) => ({ id: String(k), doc })) });
  async function refuses(documents: unknown[], expected: RegExp) {
    const bytes = new TextEncoder().encode(JSON.stringify({ format: 'barocss-cad-assembly', version: 1, documents }));
    const read = await readStudioFileWithCache(bytes);
    assert.ok('error' in read);
    assert.match(read.error, expected);
  }
  await refuses([part, group(1)], /reference/);
  await refuses([part, group(2)], /reference/);
  await refuses([part, group(-1)], /reference/);
  await refuses([part, part, group(0)], /Unreferenced/);
  await refuses(Array(2049).fill(part), /limit is 2048 documents/);
  await refuses([part, ...Array.from({ length: 14 }, (_, i) => group(i, i))], /placement limit/);
  await refuses([part, ...Array.from({ length: 64 }, (_, i) => group(i))], /nesting limit/);
});

test('an inline task receipt still authenticates only the original bytes', () => {
  const doc = sharedAssembly(4, 1, 1);
  const oldDigest = sha256Hex(new TextEncoder().encode(JSON.stringify(doc, null, 2)));
  assert.ok(matchesStudioFileDigest(doc, oldDigest));
  assert.ok(matchesStudioFileDigest(doc, sha256Hex(encodeStudioFile(doc))));
  doc.instances![0].position[0]++;
  assert.equal(matchesStudioFileDigest(doc, oldDigest), false);
});

test('the resolved shop view keeps identical child definitions shared for placed evaluation', () => {
  const rack = sharedAssembly(2048, 1, 1).instances![1].doc;
  const view = flattenShopView(rack);
  assert.equal(new Set(view.instances!.map(part => part.doc)).size, 1);
});


test('worker transport retains shared definitions and independent placements', () => {
  const doc = sharedAssembly(2050, 1, 2);
  const sender = new WireSender();
  try {
    const received = new WireReceiver().unpack(structuredClone(sender.pack(doc)));
    const loose = received.instances![0];
    for (const rack of received.instances!.slice(1)) {
      for (const child of rack.doc.instances!) assert.equal(child.doc, loose.doc);
    }
    assert.deepEqual(received.instances![1].doc.instances![0].position, doc.instances![1].doc.instances![0].position);
  } finally {
    sender.dispose();
  }
});
