import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  brepSurfaceArea,
  checkBrep,
  exportPartTrustedCheckpoints,
  exportStep,
  hydrateCadPartFromCheckpoints,
} from '@barocss/cad';
import {
  MemoryTrustedCacheStore,
  adoptTrustedGeometryCache,
  buildTrustedGeometryCache,
  computeDocumentSha256,
  decodeTrustedBodiesBin,
  deletePluginNamespaceEntry,
  encodeDesignContainerZip,
  encodeStudioFile,
  getPluginNamespaceEntry,
  isValidPluginNamespaceId,
  listPluginNamespaceEntries,
  normalizePluginRelativePath,
  openDesignContainerWithTrustedCache,
  openStudioFileWithTrustedCache,
  parsePluginNamespacePath,
  readStudioFile,
  readZip,
  reevaluateTrustedModelState,
  saveDesignContainerZipWithTrustedCache,
  saveStudioFileWithTrustedCache,
  setPluginNamespaceEntry,
  validateSafeSaveSync,
  writeDeterministicZip,
  writeTrustedCacheToStore,
  type StudioDoc,
} from '../src/doc';
import { emptyDoc } from '../src/doc/types';
import { withNode } from '../src/doc/graph';
import { partBreps } from '../src/engine/evaluate';
import { partSnapshot, toPartDocument } from '../src/engine/part';
import { sha256Hex } from '../src/util/sha256';

function makeRealStepText(): string {
  let d = emptyDoc();
  d = withNode(d, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] });
  d = withNode(d, { kind: 'extrude', sketch: 0, height: 10 });
  const brep = partBreps(d)[0].brep;
  return exportStep(brep, 'trusted-cache-base');
}

function makeParametricStepAndFilletDoc(stepText: string, bossH = 8, filletR = 2): StudioDoc {
  let doc: StudioDoc = {
    ...emptyDoc(),
    parameters: { bossH, filletR },
  };
  // n0: imported STEP base block (40x30x10)
  doc = withNode(doc, { kind: 'import', name: 'base-step', step: stepText });
  // n1: sketch on top face (z=10) for a parametric boss
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [10, 8],
    max: [30, 22],
    plane: { origin: [0, 0, 10], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  });
  // n2: parametric boss extrude (height = bossH)
  doc = withNode(doc, {
    kind: 'extrude',
    sketch: 1,
    height: { parameter: 'bossH' },
    op: 'join',
    target: { node: 0, side: 'solid' },
  });
  // n3: parametric top-edge fillet on the boss (radius = filletR)
  doc = withNode(doc, {
    kind: 'fillet',
    parent: { node: 2, side: 'solid' },
    edges: ['n2.side0|n2.top'],
    radius: { parameter: 'filletR' },
  });
  return doc;
}

test('#3869 AC1: warm open adopts exact B-Rep with 0 feature evaluations & 0 STEP reparses, and parameter edit re-evaluates only downstream features', async () => {
  const stepText = makeRealStepText();
  const doc = makeParametricStepAndFilletDoc(stepText, 8, 2);
  const coldSnap = partSnapshot(doc);
  const coldVol = brepMassProperties(coldSnap.outputs[0].brep, 1).volume;
  const coldArea = brepSurfaceArea(coldSnap.outputs[0].brep);
  const coldFaces = coldSnap.outputs[0].brep.faces.map(f => f.name ?? '').sort();

  const identity = {
    kernelVersion: '0.5.23',
    buildCommitSha: 'abc1234567890def',
    evaluatorTarget: 'barocss-cad-ts',
    platform: 'node-test',
  };

  for (const fmt of ['bcadpack', 'zip'] as const) {
    const saved = fmt === 'zip'
      ? await saveDesignContainerZipWithTrustedCache(doc, { cache: 'embedded', trustIdentity: identity })
      : await saveStudioFileWithTrustedCache(doc, { cache: 'embedded', trustIdentity: identity });
    assert.equal(saved.adoptable, true, `${fmt} trusted cache must be adoptable`);
    assert.ok(saved.cachedBodyCount >= 3, `${fmt} should cache unique exact bodies`);

    const opened = await openDesignContainerWithTrustedCache(saved.bytes, { trustIdentity: identity });
    assert.equal(opened.ok, true, `${fmt} open must succeed`);
    if (!opened.ok) continue;

    // Warm adoption: ZERO features evaluated, ZERO STEP reparses!
    assert.equal(opened.state.adopted, true, `${fmt} must adopt warm cache (fallback=${opened.state.fallbackReason ?? 'none'})`);
    assert.equal(opened.state.cacheSource, 'embedded');
    assert.deepEqual(opened.state.evaluatedFeatures, [], `${fmt} warm open must evaluate 0 features`);
    assert.equal(opened.state.stepReparsedCount, 0, `${fmt} warm open must perform 0 STEP reparses`);
    assert.ok(opened.state.reusedFeatures.includes('n0'), 'STEP import n0 must be adopted as reused');
    assert.ok(opened.state.reusedFeatures.includes('n2'), 'extrude n2 must be adopted as reused');
    assert.ok(opened.state.reusedFeatures.includes('n3'), 'fillet n3 must be adopted as reused');

    const warmBrep = opened.state.outputs[0].brep;
    assert.equal(checkBrep(warmBrep, { strict: true }).valid, true);
    assert.ok(Math.abs(brepMassProperties(warmBrep, 1).volume - coldVol) < 1e-9);
    assert.ok(Math.abs(brepSurfaceArea(warmBrep) - coldArea) < 1e-9);
    assert.deepEqual(warmBrep.faces.map(f => f.name ?? '').sort(), coldFaces);

    // Mutate ONLY downstream parameter `filletR` (2 -> 3): n0 (STEP) and n2 (extrude) must be REUSED, ONLY n3 re-evaluated!
    const editedDoc: StudioDoc = { ...opened.doc, parameters: { ...opened.doc.parameters, filletR: 3 } };
    const inc = reevaluateTrustedModelState(opened.state, editedDoc, { identity });
    assert.equal(inc.stepReparsedCount, 0, `${fmt} downstream fillet edit must NOT reparse upstream STEP n0`);
    assert.ok(inc.reusedFeatures.includes('n0'), `${fmt} STEP n0 must stay reused`);
    assert.ok(inc.reusedFeatures.includes('n2'), `${fmt} extrude n2 must stay reused`);
    assert.deepEqual(inc.evaluatedFeatures, ['n3'], `${fmt} only changed downstream feature n3 should re-evaluate`);

    const expectedEditedVol = brepMassProperties(partSnapshot(editedDoc).outputs[0].brep, 1).volume;
    const actualEditedVol = brepMassProperties(inc.outputs[0].brep, 1).volume;
    assert.ok(Math.abs(actualEditedVol - expectedEditedVol) < 1e-6, `${fmt} incremental volume must match cold rebuild`);
  }
});

test('#3869 AC2: 1-byte tamper in buildCommitSha, documentSha256, or bodies.bin rejects cache and falls back to exact cold rebuild; lossy bodies are non-adoptable', async () => {
  const stepText = makeRealStepText();
  const doc = makeParametricStepAndFilletDoc(stepText, 8, 2);
  const coldVol = brepMassProperties(partSnapshot(doc).outputs[0].brep, 1).volume;

  const idA = {
    kernelVersion: '0.5.23',
    buildCommitSha: '111111111111111a',
    evaluatorTarget: 'barocss-cad-ts',
    platform: 'node-test',
  };
  const idB = {
    ...idA,
    buildCommitSha: '111111111111111b', // 1-byte commit diff with IDENTICAL kernelVersion!
  };

  const saved = await saveStudioFileWithTrustedCache(doc, { cache: 'embedded', trustIdentity: idA });

  // 1. 1-byte buildCommitSha mismatch rejects warm adoption and cleanly falls back to cold rebuild
  const reopenedDiffCommit = await openStudioFileWithTrustedCache(saved.bytes, { trustIdentity: idB });
  assert.equal(reopenedDiffCommit.ok, true);
  if (reopenedDiffCommit.ok) {
    assert.equal(reopenedDiffCommit.state.adopted, false);
    assert.equal(reopenedDiffCommit.state.cacheSource, 'cold-rebuild');
    assert.match(reopenedDiffCommit.state.fallbackReason ?? '', /build-commit-mismatch/);
    assert.ok(reopenedDiffCommit.state.evaluatedFeatures.length >= 3);
    const vol = brepMassProperties(reopenedDiffCommit.state.outputs[0].brep, 1).volume;
    assert.ok(Math.abs(vol - coldVol) < 1e-6);
  }

  // 2. 1-byte tamper of documentSha256 inside cache/model.json rejects adoption cleanly
  const bundle = buildTrustedGeometryCache(doc, { identity: idA });
  const tamperedModelBytes = new Uint8Array(bundle.modelJson);
  const modelText = new TextDecoder().decode(tamperedModelBytes);
  const origDocHash = bundle.manifest.trustKey.documentSha256;
  const flippedChar = origDocHash[0] === 'a' ? 'b' : 'a';
  const tamperedModelJson = new TextEncoder().encode(
    modelText.replace(origDocHash, flippedChar + origDocHash.slice(1)),
  );
  const adoptDocTamper = adoptTrustedGeometryCache(
    doc,
    { modelJson: tamperedModelJson, bodiesBin: bundle.bodiesBin },
    { identity: idA },
  );
  assert.equal(adoptDocTamper.adopted, false);
  if (!adoptDocTamper.adopted) {
    assert.equal(adoptDocTamper.reason, 'document-digest-mismatch');
  }

  // 3. 1-byte tamper inside cache/bodies.bin payload fails SHA-256 verification
  const tamperedBodies = new Uint8Array(bundle.bodiesBin);
  tamperedBodies[tamperedBodies.length - 10] ^= 0x01;
  assert.equal(decodeTrustedBodiesBin(tamperedBodies).ok, false);
  const adoptBodyTamper = adoptTrustedGeometryCache(
    doc,
    { modelJson: bundle.modelJson, bodiesBin: tamperedBodies },
    { identity: idA },
  );
  assert.equal(adoptBodyTamper.adopted, false);
  if (!adoptBodyTamper.adopted) {
    assert.equal(adoptBodyTamper.reason, 'bodies-bin-invalid');
  }

  // 4. 1-byte tamper directly inside embedded BCADPACK bytes falls back cleanly to cold rebuild
  const savedZip = await saveDesignContainerZipWithTrustedCache(doc, { cache: 'embedded', trustIdentity: idA });
  const zipEntries = await readZip(savedZip.bytes);
  assert.ok(zipEntries.has('cache/model.json') && zipEntries.has('cache/bodies.bin'));
  const rebuiltTamperedZip = await (await import('../src/io/zip')).writeDeterministicZip(
    [...zipEntries.entries()].map(([name, data]) => ({
      name,
      data: name === 'cache/model.json' ? tamperedModelJson : data,
      deflate: false,
    })),
  );
  const openedTamperedZip = await openDesignContainerWithTrustedCache(rebuiltTamperedZip, { trustIdentity: idA });
  assert.equal(openedTamperedZip.ok, true);
  if (openedTamperedZip.ok) {
    assert.equal(openedTamperedZip.state.adopted, false);
    assert.equal(openedTamperedZip.state.cacheSource, 'cold-rebuild');
    assert.match(openedTamperedZip.state.fallbackReason ?? '', /document-digest-mismatch/);
    assert.ok(Math.abs(brepMassProperties(openedTamperedZip.state.outputs[0].brep, 1).volume - coldVol) < 1e-6);
  }

  // 5. Lossy / approximate FacetPatch mesh body is marked non-adoptable (never adopted as exact B-Rep!)
  let meshDoc = emptyDoc();
  meshDoc = withNode(meshDoc, {
    kind: 'mesh',
    name: 'lossy-tetra',
    positions: [0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10],
    indices: [0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3],
  });
  const lossyBundle = buildTrustedGeometryCache(meshDoc, { identity: idA });
  assert.equal(lossyBundle.manifest.adoptable, false, 'lossy FacetPatch mesh body must be non-adoptable');
  assert.equal(lossyBundle.manifest.checkpoints[0].adoptable, false);
  const lossyAdopt = adoptTrustedGeometryCache(
    meshDoc,
    { modelJson: lossyBundle.modelJson, bodiesBin: lossyBundle.bodiesBin },
    { identity: idA },
  );
  assert.equal(lossyAdopt.adopted, false);
  if (!lossyAdopt.adopted) {
    assert.equal(lossyAdopt.reason, 'non-adoptable-checkpoint');
  }
});

test('#3869 AC3: cache="store" produces 100% identical SHA-256 across consecutive saves, shares deduplicated bodies across versions, and resolves embedded -> store -> cold', async () => {
  const stepText = makeRealStepText();
  const docV1 = makeParametricStepAndFilletDoc(stepText, 8, 2);
  const store = new MemoryTrustedCacheStore();
  const identity = { buildCommitSha: 'deadbeef00001111' };

  // Save twice in cache: 'store' mode (BCADPACK and ZIP) -> 100% byte-for-byte identical SHA-256!
  const run1 = await saveStudioFileWithTrustedCache(docV1, { cache: 'store', cacheStore: store, trustIdentity: identity });
  const run2 = await saveStudioFileWithTrustedCache(docV1, { cache: 'store', cacheStore: store, trustIdentity: identity });
  assert.equal(run1.fileSha256, run2.fileSha256, 'Consecutive cache="store" BCADPACK saves must have identical SHA-256');
  assert.equal(Buffer.compare(Buffer.from(run1.bytes), Buffer.from(run2.bytes)), 0);

  const zip1 = await saveDesignContainerZipWithTrustedCache(docV1, { cache: 'store', cacheStore: store, trustIdentity: identity });
  const zip2 = await saveDesignContainerZipWithTrustedCache(docV1, { cache: 'store', cacheStore: store, trustIdentity: identity });
  assert.equal(zip1.fileSha256, zip2.fileSha256, 'Consecutive cache="store" ZIP saves must have identical SHA-256');
  assert.equal(Buffer.compare(Buffer.from(zip1.bytes), Buffer.from(zip2.bytes)), 0);
  // Verify ZIP in cache='store' mode contains NO cache/ entries (pure design definition only!)
  const zipEntries = await readZip(zip1.bytes);
  assert.equal(zipEntries.has('cache/model.json'), false);
  assert.equal(zipEntries.has('cache/bodies.bin'), false);

  // Open without store -> cold rebuild; open WITH store -> adopts from local store with 0 STEP reparses!
  const openedCold = await openDesignContainerWithTrustedCache(run1.bytes, { trustIdentity: identity });
  assert.equal(openedCold.ok, true);
  if (openedCold.ok) {
    assert.equal(openedCold.state.adopted, false);
    assert.equal(openedCold.state.cacheSource, 'cold-rebuild');
  }

  const openedStore = await openDesignContainerWithTrustedCache(run1.bytes, { cacheStore: store, trustIdentity: identity });
  assert.equal(openedStore.ok, true);
  if (openedStore.ok) {
    assert.equal(openedStore.state.adopted, true);
    assert.equal(openedStore.state.cacheSource, 'store');
    assert.deepEqual(openedStore.state.evaluatedFeatures, []);
    assert.equal(openedStore.state.stepReparsedCount, 0);
  }

  // Content-addressed body deduplication across document versions sharing unchanged upstream bodies (n0, n2):
  const bodiesAfterV1 = store.stats().bodyCount;
  const docV2: StudioDoc = { ...docV1, parameters: { ...docV1.parameters, filletR: 3 } };
  const bundleV2 = buildTrustedGeometryCache(docV2, { identity });
  const writeV2 = writeTrustedCacheToStore(store, bundleV2);
  assert.ok(writeV2.bodiesDeduplicated >= 2, `Expected >=2 shared upstream bodies deduplicated, got ${writeV2.bodiesDeduplicated}`);
  assert.equal(writeV2.bodiesWritten, 1, 'Only the changed filleted body should be newly written to store');
  assert.equal(store.stats().bodyCount, bodiesAfterV1 + 1);

  // Verify embedded takes priority over store
  const embeddedSave = await saveStudioFileWithTrustedCache(docV1, { cache: 'embedded', trustIdentity: identity });
  const openedPriority = await openStudioFileWithTrustedCache(embeddedSave.bytes, { cacheStore: store, trustIdentity: identity });
  assert.equal(openedPriority.ok, true);
  if (openedPriority.ok) {
    assert.equal(openedPriority.state.adopted, true);
    assert.equal(openedPriority.state.cacheSource, 'embedded');
  }
});

test('#3869 AC4: isolated plugins/<plugin-id>/ payloads survive load -> edit -> re-save without active plugin and without core JSON schema pollution', async () => {
  let doc: StudioDoc = {
    ...emptyDoc(),
    parameters: { w: 40, h: 25 },
  };
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [{ parameter: 'w' }, { parameter: 'h' }] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 12 });

  const baseDocSha = computeDocumentSha256(doc);
  const baseKeys = Object.keys(doc).sort();

  const camBinary = new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0x00, 0x01, 0x42, 0xff]);
  const dfmConfigJson = JSON.stringify({ minWallMm: 1.2, draftDeg: 2.0, ruleSet: 'injection-v3' });

  // Attach opaque payloads for two UNINSTALLED / DISABLED third-party plugins
  let docWithPlugins = setPluginNamespaceEntry(doc, 'custom-cam', 'toolpaths/roughing.bin', camBinary);
  docWithPlugins = setPluginNamespaceEntry(docWithPlugins, 'dfm-pro', 'settings.json', dfmConfigJson);

  // Core document JSON schema MUST stay 100% untouched (zero schema pollution!)
  assert.deepEqual(Object.keys(docWithPlugins).sort(), baseKeys);
  assert.equal(JSON.stringify(docWithPlugins).includes('custom-cam'), false);
  assert.equal(JSON.stringify(docWithPlugins).includes('dfm-pro'), false);
  assert.equal(computeDocumentSha256(docWithPlugins), baseDocSha);

  // Round-trip across BOTH BCADPACK and deterministic ZIP containers, including immutable edits in between!
  for (const mode of ['bcadpack-store', 'bcadpack-embedded', 'zip-store', 'zip-embedded'] as const) {
    const store = new MemoryTrustedCacheStore();
    const bytes1 = mode === 'bcadpack-store'
      ? encodeStudioFile(docWithPlugins, { cache: 'store', cacheStore: store })
      : mode === 'bcadpack-embedded'
        ? encodeStudioFile(docWithPlugins, { cache: 'embedded' })
        : mode === 'zip-store'
          ? await encodeDesignContainerZip(docWithPlugins, { cache: 'store', cacheStore: store })
          : await encodeDesignContainerZip(docWithPlugins, { cache: 'embedded' });

    // Load with plugins disabled
    const loaded1 = mode.startsWith('zip')
      ? await openDesignContainerWithTrustedCache(bytes1, { cacheStore: store })
      : await readStudioFile(bytes1);
    const loadedDoc1 = 'doc' in loaded1 ? loaded1.doc : null;
    assert.ok(loadedDoc1, `${mode}: initial load must succeed`);

    // Edit document geometry & parameters while neither plugin is installed or active
    let editedDoc: StudioDoc = {
      ...loadedDoc1!,
      parameters: { ...loadedDoc1!.parameters, w: 60 },
    };
    editedDoc = withNode(editedDoc, { kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: ['n1.side0|n1.top'], radius: 2 });

    // Re-save edited document WITHOUT passing pluginEntries manually (must preserve automatically!)
    const bytes2 = mode.startsWith('zip')
      ? await encodeDesignContainerZip(editedDoc, { cache: 'none' })
      : encodeStudioFile(editedDoc, { cache: 'none' });

    const loaded2 = mode.startsWith('zip')
      ? await openDesignContainerWithTrustedCache(bytes2)
      : await readStudioFile(bytes2);
    const loadedDoc2 = 'doc' in loaded2 ? loaded2.doc : null;
    assert.ok(loadedDoc2, `${mode}: reload after edit must succeed`);
    assert.equal(loadedDoc2!.parameters.w, 60);
    assert.equal(loadedDoc2!.nodes.length, 3);

    const camOut = getPluginNamespaceEntry(loadedDoc2!, 'custom-cam', 'toolpaths/roughing.bin');
    const dfmOut = getPluginNamespaceEntry(loadedDoc2!, 'dfm-pro', 'settings.json');
    assert.ok(camOut, `${mode}: custom-cam binary payload must survive load -> edit -> re-save`);
    assert.ok(dfmOut, `${mode}: dfm-pro JSON payload must survive load -> edit -> re-save`);
    assert.equal(camOut!.sha256, sha256Hex(camBinary));
    assert.equal(Buffer.compare(Buffer.from(camOut!.bytes), Buffer.from(camBinary)), 0);
    assert.equal(new TextDecoder().decode(dfmOut!.bytes), dfmConfigJson);
    assert.equal(listPluginNamespaceEntries(loadedDoc2!).length, 2);

    // Explicit delete removes only the targeted entry
    const trimmed = deletePluginNamespaceEntry(loadedDoc2!, 'custom-cam', 'toolpaths/roughing.bin');
    assert.equal(listPluginNamespaceEntries(trimmed).length, 1);
    assert.equal(getPluginNamespaceEntry(trimmed, 'custom-cam', 'toolpaths/roughing.bin'), undefined);
    assert.ok(getPluginNamespaceEntry(trimmed, 'dfm-pro', 'settings.json'));
  }

  // Adversarial path-traversal & prototype-pollution checks on plugin namespace paths
  assert.equal(isValidPluginNamespaceId('__proto__'), false);
  assert.equal(isValidPluginNamespaceId('constructor'), false);
  assert.equal(isValidPluginNamespaceId('../evil'), false);
  assert.equal(normalizePluginRelativePath('../secret.txt'), null);
  assert.equal(normalizePluginRelativePath('/etc/passwd'), null);
  assert.equal(normalizePluginRelativePath('a\\b.bin'), null);
  assert.equal(parsePluginNamespacePath('plugins/ok-plugin/../../escape.bin'), null);
  assert.throws(() => setPluginNamespaceEntry(doc, '../evil', 'a.txt', 'x'));
  assert.throws(() => setPluginNamespaceEntry(doc, 'ok-plugin', '../escape.txt', 'x'));
});

test('#3869 [5] peer-review hardening: bodies.bin uint32 overflow, ZIP bomb & corrupt deflate, dry-run store purity, blobs/index.json & direct hydrate sketch validation', async () => {
  // 1. decodeTrustedBodiesBin rejects 32-bit signed PAD8 wrap (0x80000000 and 0xFFFFFFF8)
  for (const badLen of [0x80000000, 0xFFFFFFF8, 0x7FFFFFF9]) {
    const crafted = new Uint8Array(16 + 72 + 16);
    const dv = new DataView(crafted.buffer);
    crafted.set(new TextEncoder().encode('BCADBODY'), 0);
    dv.setUint32(8, 1, true);
    dv.setUint32(12, 1, true);
    crafted.set(new TextEncoder().encode('a'.repeat(64)), 16);
    dv.setUint32(16 + 64, badLen >>> 0, true);
    dv.setUint32(16 + 68, 1, true);
    const decoded = decodeTrustedBodiesBin(crafted);
    assert.equal(decoded.ok, false);
    if (!decoded.ok) assert.equal(decoded.reason, 'bodies-bin-payload-oob:0');
  }

  // 2a. readZip rejects corrupt deflate stream cleanly without unhandled rejection
  const validDeflatedZip = await writeDeterministicZip([
    { name: 'document.json', data: new TextEncoder().encode('{"hello":"world","repeat":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}'), deflate: true },
  ]);
  const corruptZip = new Uint8Array(validDeflatedZip);
  // Flip payload bytes inside local deflate stream (after 30-byte header + 13-byte filename = offset 43)
  corruptZip[43] ^= 0xff;
  corruptZip[44] ^= 0xff;
  corruptZip[45] ^= 0xff;
  await assert.rejects(() => readZip(corruptZip), /CONTAINER_DAMAGED/);

  // 2b. readZip rejects oversized declared uncompressed size (> 256 MiB) upfront
  const bombZip = new Uint8Array(validDeflatedZip);
  const cdPos = bombZip.findIndex((_, i) => i + 4 <= bombZip.length && bombZip[i] === 0x50 && bombZip[i + 1] === 0x4b && bombZip[i + 2] === 0x01 && bombZip[i + 3] === 0x02);
  assert.ok(cdPos > 0);
  new DataView(bombZip.buffer).setUint32(cdPos + 24, 300 * 1024 * 1024, true);
  await assert.rejects(() => readZip(bombZip), /CONTAINER_DAMAGED/);

  // 3. Dry-run validateSafeSaveSync MUST NOT mutate cacheStore
  let doc: StudioDoc = { ...emptyDoc(), parameters: { w: 30 } };
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [{ parameter: 'w' }, 20] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
  const dryStore = new MemoryTrustedCacheStore();
  const safeRes = validateSafeSaveSync(doc, { cache: 'store', cacheStore: dryStore });
  assert.equal(safeRes.ok, true);
  assert.equal(dryStore.stats().manifestCount, 0, 'validateSafeSaveSync dry-run must not write manifests to cacheStore');
  assert.equal(dryStore.stats().bodyCount, 0, 'validateSafeSaveSync dry-run must not write bodies to cacheStore');

  // 4a. Crafted ZIP blobs/index.json aliasing document.json or invalid sha256 is rejected
  const docJsonBytes = new TextEncoder().encode(JSON.stringify(doc));
  const badBlobZip = await writeDeterministicZip([
    { name: 'document.json', data: docJsonBytes, deflate: false },
    {
      name: 'blobs/index.json',
      data: new TextEncoder().encode(JSON.stringify([
        { sha256: 'not-a-hex64', dtype: 'f32', count: 1, path: 'document.json' },
      ])),
      deflate: false,
    },
  ]);
  const badZipRes = await openDesignContainerWithTrustedCache(badBlobZip);
  assert.equal(badZipRes.ok, false);
  if (!badZipRes.ok) assert.ok(badZipRes.error.includes('CONTAINER_DAMAGED'));

  // 4b. Direct hydrateCadPartFromCheckpoints rejects stale checkpoints when sketch geometry was edited
  const snap = partSnapshot(doc);
  const exported = exportPartTrustedCheckpoints(snap);
  let editedSketchDoc: StudioDoc = { ...emptyDoc(), parameters: { w: 30 } };
  editedSketchDoc = withNode(editedSketchDoc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [99, 20] });
  editedSketchDoc = withNode(editedSketchDoc, { kind: 'extrude', sketch: 0, height: 10 });
  const staleHydrate = hydrateCadPartFromCheckpoints(toPartDocument(editedSketchDoc), exported);
  assert.equal(staleHydrate.ok, false);
  if (!staleHydrate.ok) assert.ok(staleHydrate.reason.startsWith('sketch-doc-mismatch:'), `Expected sketch-doc-mismatch, got ${staleHydrate.reason}`);
});
