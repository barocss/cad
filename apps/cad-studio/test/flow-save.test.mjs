import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { createFlow, readSavedStudioFile, sha256 } from './flow-helper.mjs';

const studioDir = resolve(import.meta.dirname, '..');

let codecPromise = null;
async function loadTestCodec() {
  if (!codecPromise) {
    codecPromise = (async () => {
      const built = await build({
        stdin: {
          contents: [
            "export { emptyDoc, encodeStudioFile, isContainer, meshNodeBlobs, withNode } from '@barocss/cad-model/doc';",
            "export { evaluateDoc } from '@barocss/cad-model/engine';",
          ].join('\n'),
          resolveDir: studioDir,
          sourcefile: 'flow-save-test-codec.ts',
          loader: 'ts',
        },
        bundle: true,
        platform: 'node',
        format: 'esm',
        target: 'node22',
        write: false,
      });
      return import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].contents).toString('base64')}`);
    })();
  }
  return codecPromise;
}

function makeThickenDoc(codec, thickness) {
  const legacy = {
    degreeU: 1,
    degreeV: 1,
    knotsU: [-2, -2, 6, 6],
    knotsV: [1, 1, 7, 7],
    controlPoints: [[[10, -6, 3], [10, 24, 3]], [[50, -6, 3], [50, 24, 3]]],
    weights: [[1, 1], [1, 1]],
  };
  return codec.withNode(codec.emptyDoc(), {
    kind: 'thicken',
    name: 'Thickened plate',
    surface: legacy,
    thickness,
  });
}

function makeBoxDoc(codec, height = 12) {
  const withSketch = codec.withNode(codec.emptyDoc(), {
    kind: 'sketch',
    profile: 'rectangle',
    min: [0, 0],
    max: [20, 10],
  });
  return codec.withNode(withSketch, {
    kind: 'extrude',
    sketch: 0,
    height,
    operation: 'new',
  });
}

function createFakePage({ doc, downloadedBytes, onShowSaveFilePicker, hasPicker = true }) {
  const fakeWindow = {};
  if (hasPicker) {
    Object.defineProperty(fakeWindow, 'showSaveFilePicker', {
      configurable: true,
      writable: true,
      value: () => {},
    });
  }

  const originalWindow = globalThis.window;
  const page = {
    async evaluate(fn) {
      globalThis.window = fakeWindow;
      try {
        return fn();
      } finally {
        if (originalWindow === undefined) delete globalThis.window;
        else globalThis.window = originalWindow;
      }
    },
    async waitForFunction() {},
    async waitForEvent(name) {
      assert.equal(name, 'download');
      return {
        async saveAs(targetFile) {
          const { writeFile } = await import('node:fs/promises');
          await writeFile(targetFile, downloadedBytes);
        },
      };
    },
    getByRole(role, opts) {
      assert.equal(role, 'button');
      assert.equal(opts.name, 'Save');
      assert.equal(opts.exact, true);
      return {
        async click() {
          onShowSaveFilePicker?.(Object.getOwnPropertyDescriptor(fakeWindow, 'showSaveFilePicker'));
        },
      };
    },
  };
  // Expose __studioDoc and __studioBodies for f.ready() / f.doc().
  fakeWindow.__studioDoc = doc;
  fakeWindow.__studioFresh = true;
  fakeWindow.__studioBodies = () => ({ fresh: true, massReady: true });
  return { page, fakeWindow };
}

test('readSavedStudioFile decodes both legacy JSON and BCADPACK v1 files with cachedBodies and blobs', async () => {
  const codec = await loadTestCodec();
  const doc = makeBoxDoc(codec, 12);
  const ev = codec.evaluateDoc(doc, 1);
  assert.equal(ev.ok, true);
  assert.ok(ev.bodies.length > 0);

  // 1. Legacy plain JSON .bcad
  const jsonBytes = codec.encodeStudioFile(doc);
  assert.equal(jsonBytes[0], 0x7b);
  const decodedJson = await readSavedStudioFile(jsonBytes);
  assert.equal(decodedJson.container, false);
  assert.deepEqual(decodedJson.notes, []);
  assert.deepEqual(decodedJson.doc, doc);

  // 2. BCADPACK v1 with display-mesh-cache (matching Studio native Save)
  const packedBytes = codec.encodeStudioFile(doc, { cachedBodies: ev.bodies });
  assert.equal(Buffer.from(packedBytes.subarray(0, 8)).toString('ascii'), 'BCADPACK');
  const decodedPacked = await readSavedStudioFile(packedBytes);
  assert.equal(decodedPacked.container, true);
  assert.deepEqual(decodedPacked.notes, []);
  assert.deepEqual(decodedPacked.doc, doc);

  // 3. BCADPACK v1 with mesh blobs + display-mesh-cache
  const meshPositions = new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10]);
  const meshIndices = new Uint32Array([0, 1, 2, 0, 1, 3, 1, 2, 3, 2, 0, 3]);
  const meshNode = await codec.meshNodeBlobs(
    { kind: 'mesh', name: 'tet', unit: 'mm', representation: 'facets' },
    meshPositions,
    meshIndices,
  );
  const docWithBlob = codec.withNode(doc, meshNode);
  const packedWithBlob = codec.encodeStudioFile(docWithBlob, { cachedBodies: ev.bodies });
  assert.equal(Buffer.from(packedWithBlob.subarray(0, 8)).toString('ascii'), 'BCADPACK');
  const decodedWithBlob = await readSavedStudioFile(packedWithBlob);
  assert.equal(decodedWithBlob.container, true);
  assert.deepEqual(decodedWithBlob.doc, docWithBlob);
});

test('readSavedStudioFile preserves strict validation for malformed JSON and damaged BCADPACK files', async () => {
  const codec = await loadTestCodec();
  const doc = makeBoxDoc(codec, 10);
  const ev = codec.evaluateDoc(doc, 1);
  assert.equal(ev.ok, true);
  const packedBytes = codec.encodeStudioFile(doc, { cachedBodies: ev.bodies });

  // Invalid JSON / wrong format / older schema
  await assert.rejects(() => readSavedStudioFile(Buffer.from('{not-json')), /Invalid saved Studio file:/);
  await assert.rejects(() => readSavedStudioFile(Buffer.from(JSON.stringify({ format: 'other', schema: 3, nodes: [] }))), /Invalid saved Studio file:/);
  await assert.rejects(() => readSavedStudioFile(Buffer.from(JSON.stringify({ ...doc, schema: 2 }))), /Invalid saved Studio file:/);

  // Truncated BCADPACK header (< 16 bytes) and truncated container body (>= 16 bytes)
  await assert.rejects(() => readSavedStudioFile(packedBytes.subarray(0, 12)), /Invalid saved Studio file:/);
  await assert.rejects(() => readSavedStudioFile(packedBytes.subarray(0, packedBytes.length - 16)), /Invalid saved Studio file:/);

  // Unsupported newer BCADPACK version
  const newer = packedBytes.slice();
  new DataView(newer.buffer).setUint32(8, 9, true);
  await assert.rejects(() => readSavedStudioFile(newer), /newer cad-studio/);

  // Missing document chunk (chunk count = 0)
  const noDoc = packedBytes.slice(0, 16);
  new DataView(noDoc.buffer).setUint32(12, 0, true);
  await assert.rejects(() => readSavedStudioFile(noDoc), /has no document/);

  // Tampered blob chunk SHA-256
  const meshNode = await codec.meshNodeBlobs(
    { kind: 'mesh', name: 'tri', unit: 'mm', representation: 'facets' },
    new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    new Uint32Array([0, 1, 2]),
  );
  const blobDoc = codec.withNode(codec.emptyDoc(), meshNode);
  const blobPack = codec.encodeStudioFile(blobDoc);
  const badBlob = blobPack.slice();
  badBlob[badBlob.length - 9] ^= 0xff;
  await assert.rejects(() => readSavedStudioFile(badBlob), /does not match its hash/);

  // Plain JSON referencing a blob missing from the store
  const ghostDoc = codec.withNode(codec.emptyDoc(), {
    kind: 'mesh',
    name: 'ghost',
    unit: 'mm',
    blob: { positions: 'a'.repeat(64), indices: 'b'.repeat(64) },
  });
  await assert.rejects(() => readSavedStudioFile(Buffer.from(JSON.stringify(ghostDoc))), /does not hold/);
});

test('flow.save verifies both legacy JSON and BCADPACK downloads against accepted doc and enforces equality', async t => {
  const codec = await loadTestCodec();
  const output = await mkdtemp(join(tmpdir(), 'barocss-flow-save-'));
  const prevEnv = {
    FROZEN: process.env.FLOW_SAVE_TEST_FROZEN,
    PW_DIR: process.env.PW_DIR,
    CHROME: process.env.CHROME,
  };
  process.env.FLOW_SAVE_TEST_FROZEN = '1';
  process.env.PW_DIR = '/tmp/unused-pw';
  process.env.CHROME = '/tmp/unused-chrome';
  t.after(async () => {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await rm(output, { recursive: true, force: true });
  });

  const edited = makeThickenDoc(codec, 6);
  const mismatched = makeThickenDoc(codec, 4);
  const ev = codec.evaluateDoc(edited, 1);
  assert.equal(ev.ok, true);

  const jsonBytes = codec.encodeStudioFile(edited);
  const packedBytes = codec.encodeStudioFile(edited, { cachedBodies: ev.bodies });
  const mismatchPackedBytes = codec.encodeStudioFile(mismatched, { cachedBodies: ev.bodies });
  assert.equal(Buffer.from(packedBytes.subarray(0, 8)).toString('ascii'), 'BCADPACK');

  const flow = await createFlow({
    name: 'flow-save-test',
    envFrozen: 'FLOW_SAVE_TEST_FROZEN',
    output,
    qualification: 'Verify flow.save handles JSON and BCADPACK with strict validation',
  });

  const runSave = async (label, bytes, acceptedDoc = edited, hasPicker = true) => {
    let pickerDuringClick;
    const { page, fakeWindow } = createFakePage({
      doc: acceptedDoc,
      downloadedBytes: bytes,
      hasPicker,
      onShowSaveFilePicker(desc) {
        pickerDuringClick = desc;
      },
    });
    flow.page = page;
    const result = await flow.save(label);
    assert.equal(pickerDuringClick.value, undefined);
    if (hasPicker) {
      assert.equal(typeof fakeWindow.showSaveFilePicker, 'function');
    } else {
      assert.equal(Object.hasOwn(fakeWindow, 'showSaveFilePicker'), false);
    }
    return result;
  };

  // Legacy JSON save succeeds
  const savedJson = await runSave('legacy-json', jsonBytes, edited, false);
  assert.deepEqual(savedJson.doc, edited);
  assert.deepEqual(await readFile(savedJson.file), Buffer.from(jsonBytes));

  // BCADPACK save succeeds (reproduces and fixes #1319)
  const savedPacked = await runSave('bcadpack-v1', packedBytes);
  assert.deepEqual(savedPacked.doc, edited);
  assert.deepEqual(await readFile(savedPacked.file), Buffer.from(packedBytes));
  assert.deepEqual(flow.report.files.map(entry => ({ hash: entry.hash, semanticEquality: entry.semanticEquality })), [
    { hash: sha256(jsonBytes), semanticEquality: true },
    { hash: sha256(packedBytes), semanticEquality: true },
  ]);

  // Semantic mismatch inside valid BCADPACK still fails strictly and restores showSaveFilePicker
  await assert.rejects(() => runSave('mismatch-pack', mismatchPackedBytes), /AssertionError|thickness|4.*6|6.*4/);

  // Damaged BCADPACK fails strictly and restores showSaveFilePicker
  await assert.rejects(() => runSave('damaged-pack', packedBytes.subarray(0, packedBytes.length - 16)), /Invalid saved Studio file:/);
});
