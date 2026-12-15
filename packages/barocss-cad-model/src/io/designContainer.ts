// Deterministic ZIP Design Container (`document.json`, `cache/model.json`, `cache/bodies.bin`,
// `blobs/`, `plugins/<plugin-id>/`) built strictly in the `io/` layer (#3869).
import { withIds } from '../doc/ids';
import {
  getPluginNamespaceEntries,
  listPluginNamespaceEntries,
  mergePluginNamespaceEntries,
  parsePluginNamespacePath,
  withPluginNamespaceEntries,
  type PluginNamespaceEntry,
} from '../doc/pluginNamespace';
import type { StudioDoc } from '../doc/types';
import { storeAssembly } from '../engine/assemblyFile';
import { arrayOf, blobRefs, blobTypeOf, getBlob, missingBlobs, putKnownBlob, sha256, type BlobArray, type BlobType } from '../engine/blobs';
import {
  encodeStudioFile,
  openStudioFileWithTrustedCache,
  type EncodeStudioFileOptions,
  type OpenStudioFileWithTrustedCacheOptions,
  type OpenStudioFileWithTrustedCacheResult,
  type SaveStudioFileWithTrustedCacheOptions,
  type SaveStudioFileWithTrustedCacheResult,
} from '../engine/container';
import { decodeDisplayMeshSnapshot, encodeDisplayMeshSnapshot } from '../engine/meshSnapshot';
import { readStudioDoc } from '../engine/migrate';
import { partSnapshot } from '../engine/part';
import { isRefusal, refusal } from '../engine/refusal';
import {
  adoptTrustedGeometryCache,
  buildTrustedGeometryCache,
  computeTrustedCacheKey,
  isValidCacheSaveMode,
  readTrustedCacheFromStore,
  writeTrustedCacheToStore,
  type CacheSaveMode,
  type RawTrustedCachePayload,
  type TrustedCacheBundle,
} from '../engine/trustedCache';
import { canonical } from '../util/revision';
import { sha256Hex } from '../util/sha256';
import { isZipContainer, readZip, writeDeterministicZip, type ZipEntry } from './zip';

const dtypeWidth = (dtype: unknown): number => (
  dtype === 'f64' ? 8
    : dtype === 'u32' || dtype === 'f32' || dtype === 'i32' ? 4
      : dtype === 'u8' ? 1
        : 0
);

/**
 * Encode a `StudioDoc` as a 100% deterministic ZIP design container (`document.json`, optional
 * `cache/model.json` + `cache/bodies.bin`, optional `blobs/`, and isolated `plugins/<plugin-id>/<path>`) (#3869).
 */
export async function encodeDesignContainerZip(
  doc: StudioDoc,
  options: EncodeStudioFileOptions = {},
): Promise<Uint8Array> {
  if (options.cache !== undefined && !isValidCacheSaveMode(options.cache)) {
    throw refusal('VALUE', `Invalid cache save mode "${String(options.cache)}" (expected "embedded", "store", or "none").`);
  }
  // Reuse full Safe Save pre-checks (including round-trip validation) via pure document encode first.
  encodeStudioFile(doc, { cache: 'none' });

  const mode = options.cache ?? 'embedded';
  const pluginEntries = mergePluginNamespaceEntries(getPluginNamespaceEntries(doc), options.pluginEntries);
  const refs = [...blobRefs(doc)].sort();
  const stored = storeAssembly(doc);
  const enc = new TextEncoder();

  let embeddedBundle: TrustedCacheBundle | undefined;
  let pendingStoreBundle: TrustedCacheBundle | undefined;
  if (mode === 'store') {
    if (options.cacheStore) {
      pendingStoreBundle = options.trustedCache ?? buildTrustedGeometryCache(doc, {
        snapshot: options.snapshot,
        identity: options.trustIdentity,
        cachedBodies: options.cachedBodies,
      });
    }
  } else if (mode === 'embedded') {
    embeddedBundle = options.trustedCache ?? buildTrustedGeometryCache(doc, {
      snapshot: options.snapshot,
      identity: options.trustIdentity,
      cachedBodies: options.cachedBodies,
    });
  }

  const entries: ZipEntry[] = [
    { name: 'document.json', data: enc.encode(JSON.stringify(stored)), deflate: true },
  ];

  if (refs.length > 0) {
    const blobIndex: { sha256: string; dtype: BlobType; count: number; path: string }[] = [];
    for (const h of refs) {
      const a = getBlob(h);
      if (!a) {
        throw refusal('MESH_NOT_LOADED', `the mesh data ${h.slice(0, 12)}… is not loaded: it cannot be saved`, { blob: h });
      }
      const path = `blobs/${h}.bin`;
      blobIndex.push({ sha256: h, dtype: blobTypeOf(a), count: a.length, path });
      entries.push({ name: path, data: new Uint8Array(a.buffer, a.byteOffset, a.byteLength), deflate: false });
    }
    entries.push({ name: 'blobs/index.json', data: enc.encode(canonical(blobIndex)), deflate: true });
  }

  if (embeddedBundle) {
    entries.push({ name: 'cache/model.json', data: embeddedBundle.modelJson, deflate: true });
    entries.push({ name: 'cache/bodies.bin', data: embeddedBundle.bodiesBin, deflate: false });
  }
  if (embeddedBundle?.displayMeshCache) {
    entries.push({ name: 'cache/display-mesh.bin', data: embeddedBundle.displayMeshCache, deflate: false });
  } else if (mode === 'embedded' && options.cachedBodies?.length) {
    entries.push({ name: 'cache/display-mesh.bin', data: encodeDisplayMeshSnapshot(options.cachedBodies, withIds(doc)), deflate: false });
  }

  for (const entry of pluginEntries) {
    entries.push({ name: entry.fullPath, data: entry.bytes, deflate: false });
  }

  const zipBytes = await writeDeterministicZip(entries);
  // Persist to external cacheStore only AFTER ZIP serialization succeeds completely.
  if (pendingStoreBundle && options.cacheStore) {
    writeTrustedCacheToStore(options.cacheStore, pendingStoreBundle);
  }
  return zipBytes;
}

/**
 * Save a `StudioDoc` as a deterministic ZIP design container with `cache: 'embedded' | 'store' | 'none'` (#3869).
 */
export async function saveDesignContainerZipWithTrustedCache(
  doc: StudioDoc,
  options: SaveStudioFileWithTrustedCacheOptions = {},
): Promise<Omit<SaveStudioFileWithTrustedCacheResult, 'containerFormat'> & { readonly containerFormat: 'zip' }> {
  const cacheMode: CacheSaveMode = options.cache ?? 'embedded';
  if (!isValidCacheSaveMode(cacheMode)) {
    throw refusal('VALUE', `Invalid cache save mode "${String(cacheMode)}" (expected "embedded", "store", or "none").`);
  }
  const trustKey = computeTrustedCacheKey(doc, options.trustIdentity);
  let bundle: TrustedCacheBundle | undefined;
  if (cacheMode === 'embedded' || (cacheMode === 'store' && options.cacheStore)) {
    bundle = buildTrustedGeometryCache(doc, {
      snapshot: options.snapshot,
      identity: options.trustIdentity,
      cachedBodies: options.cachedBodies,
    });
  }
  const bytes = await encodeDesignContainerZip(doc, {
    cache: cacheMode,
    cacheStore: options.cacheStore,
    trustedCache: bundle,
    trustIdentity: options.trustIdentity,
    cachedBodies: cacheMode === 'embedded' ? options.cachedBodies : undefined,
    pluginEntries: options.pluginEntries,
  });
  const mergedPlugins = mergePluginNamespaceEntries(getPluginNamespaceEntries(doc), options.pluginEntries);
  return {
    bytes,
    fileSha256: sha256Hex(bytes),
    cacheMode,
    containerFormat: 'zip',
    trustKey,
    cachedBodyCount: bundle ? bundle.manifest.bodyTable.length : 0,
    adoptable: bundle ? bundle.manifest.adoptable : false,
    ...(bundle?.manifest.nonAdoptableReason ? { nonAdoptableReason: bundle.manifest.nonAdoptableReason } : {}),
    pluginEntries: mergedPlugins.map(e => ({
      pluginId: e.pluginId,
      relativePath: e.relativePath,
      fullPath: e.fullPath,
      byteLength: e.bytes.byteLength,
      sha256: e.sha256,
    })),
  };
}

/**
 * Open ANY `.bcad` file (plain JSON, `BCADPACK`, OR deterministic ZIP design container) with
 * 3-tier trusted warm geometry cache lookup (embedded → local store → cold rebuild) and lossless
 * `plugins/<plugin-id>/` preservation (#3869).
 */
export async function openDesignContainerWithTrustedCache(
  bytes: Uint8Array,
  options: OpenStudioFileWithTrustedCacheOptions = {},
): Promise<OpenStudioFileWithTrustedCacheResult> {
  if (!isZipContainer(bytes)) {
    return openStudioFileWithTrustedCache(bytes, options);
  }

  let entries: ReadonlyMap<string, Uint8Array>;
  try {
    entries = await readZip(bytes);
  } catch (e) {
    if (isRefusal(e)) return { ok: false, error: `[${e.code}] This model file could not be read: ${e.message.slice(e.code.length + 3)}.` };
    return { ok: false, error: `This model file could not be read: ${e instanceof Error ? e.message : String(e)}.` };
  }

  const dec = new TextDecoder('utf-8', { fatal: true });
  const docBytes = entries.get('document.json');
  if (!docBytes) return { ok: false, error: '[CONTAINER_DAMAGED] ZIP design container is missing document.json.' };

  let text: string;
  try {
    text = dec.decode(docBytes);
  } catch (e) {
    return { ok: false, error: `document.json is not valid UTF-8: ${e instanceof Error ? e.message : String(e)}` };
  }

  const blobIndexBytes = entries.get('blobs/index.json');
  if (blobIndexBytes) {
    try {
      const index = JSON.parse(dec.decode(blobIndexBytes)) as unknown;
      if (!Array.isArray(index)) return { ok: false, error: '[CONTAINER_DAMAGED] ZIP blobs/index.json is malformed.' };
      const HEX64_RE = /^[0-9a-f]{64}$/;
      for (const rawItem of index) {
        if (typeof rawItem !== 'object' || rawItem === null || Array.isArray(rawItem)) {
          return { ok: false, error: '[CONTAINER_DAMAGED] ZIP blobs/index.json entry must be an object.' };
        }
        const item = rawItem as { sha256?: unknown; dtype?: unknown; count?: unknown; path?: unknown };
        const width = dtypeWidth(item.dtype);
        if (
          typeof item.path !== 'string'
          || !item.path.startsWith('blobs/')
          || item.path.includes('..')
          || item.path.includes('\\')
          || typeof item.sha256 !== 'string'
          || !HEX64_RE.test(item.sha256)
          || typeof item.count !== 'number'
          || !Number.isSafeInteger(item.count)
          || item.count < 0
          || !width
        ) {
          return { ok: false, error: `[CONTAINER_DAMAGED] ZIP blob entry "${String(item.path)}" is malformed.` };
        }
        const raw = entries.get(item.path);
        if (!raw || item.count * width !== raw.byteLength) {
          return { ok: false, error: `[CONTAINER_DAMAGED] ZIP blob entry "${item.path}" is missing or length-mismatched.` };
        }
        const own = new Uint8Array(raw);
        const arr: BlobArray = arrayOf(item.dtype as BlobType, own.buffer);
        if (await sha256(arr) !== item.sha256) {
          return { ok: false, error: `[CONTAINER_DAMAGED] ZIP blob "${item.sha256.slice(0, 12)}…" failed SHA-256 verification.` };
        }
        putKnownBlob(item.sha256, arr);
      }
    } catch (e) {
      return { ok: false, error: `[CONTAINER_DAMAGED] Failed to read ZIP blobs: ${e instanceof Error ? e.message : String(e)}` };
    }
  }

  const read = readStudioDoc(text);
  if ('error' in read) return { ok: false, error: read.error };
  const missing = missingBlobs(read.doc);
  if (missing.length) {
    return { ok: false, error: `This model names mesh data it does not hold (${missing.length} array${missing.length > 1 ? 's' : ''}): it was saved incompletely.` };
  }

  const pluginEntriesRaw: PluginNamespaceEntry[] = [];
  for (const [name, payload] of entries.entries()) {
    if (!name.startsWith('plugins/')) continue;
    const parsed = parsePluginNamespacePath(name);
    if (!parsed) return { ok: false, error: `[CONTAINER_DAMAGED] ZIP contains invalid plugin namespace path "${name}".` };
    const own = new Uint8Array(payload);
    pluginEntriesRaw.push(Object.freeze({
      pluginId: parsed.pluginId,
      relativePath: parsed.relativePath,
      fullPath: parsed.fullPath,
      bytes: own,
      sha256: sha256Hex(own),
    }));
  }
  const doc = pluginEntriesRaw.length > 0
    ? withPluginNamespaceEntries(read.doc, pluginEntriesRaw)
    : read.doc;
  const pluginEntries = listPluginNamespaceEntries(doc);
  const trustKey = computeTrustedCacheKey(doc, options.trustIdentity);

  const meshCacheBytes = entries.get('cache/display-mesh.bin') ?? null;
  const modelJson = entries.get('cache/model.json') ?? null;
  const bodiesBin = entries.get('cache/bodies.bin') ?? null;
  const embedded: RawTrustedCachePayload | null = modelJson && bodiesBin
    ? { modelJson, bodiesBin, ...(meshCacheBytes ? { displayMeshCache: meshCacheBytes } : {}) }
    : null;

  let fallbackReason: string | undefined;
  if (embedded) {
    const attempt = adoptTrustedGeometryCache(doc, embedded, {
      identity: options.trustIdentity,
      evalOptions: options.evalOptions,
    });
    if (attempt.adopted) {
      return {
        ok: true,
        doc,
        notes: read.notes,
        pluginEntries,
        state: {
          doc,
          snapshot: attempt.snapshot,
          outputs: attempt.snapshot.outputs,
          trustKey,
          adopted: true,
          cacheSource: 'embedded',
          evaluatedFeatures: attempt.evaluatedFeatures,
          reusedFeatures: attempt.reusedFeatures,
          stepReparsedCount: 0,
          ...(attempt.cachedBodies ? { cachedBodies: attempt.cachedBodies } : {}),
        },
      };
    }
    fallbackReason = `${attempt.reason}: ${attempt.detail}`;
  }

  if (options.cacheStore) {
    const fromStore = readTrustedCacheFromStore(options.cacheStore, trustKey);
    if (fromStore) {
      const attempt = adoptTrustedGeometryCache(doc, fromStore, {
        identity: options.trustIdentity,
        evalOptions: options.evalOptions,
      });
      if (attempt.adopted) {
        return {
          ok: true,
          doc,
          notes: read.notes,
          pluginEntries,
          state: {
            doc,
            snapshot: attempt.snapshot,
            outputs: attempt.snapshot.outputs,
            trustKey,
            adopted: true,
            cacheSource: 'store',
            evaluatedFeatures: attempt.evaluatedFeatures,
            reusedFeatures: attempt.reusedFeatures,
            stepReparsedCount: 0,
            ...(attempt.cachedBodies ? { cachedBodies: attempt.cachedBodies } : {}),
          },
        };
      }
      fallbackReason ??= `${attempt.reason}: ${attempt.detail}`;
    } else {
      fallbackReason ??= 'store-cache-miss';
    }
  }

  const coldSnapshot = partSnapshot(doc);
  const kindById = new Map(coldSnapshot.document.features.map(f => [f.id, f.kind]));
  let stepReparsedCount = 0;
  for (const fid of coldSnapshot.recomputation.evaluated) {
    if (kindById.get(fid) === 'import') stepReparsedCount++;
  }
  const meshSnap = meshCacheBytes ? decodeDisplayMeshSnapshot(meshCacheBytes, doc) : null;
  return {
    ok: true,
    doc,
    notes: read.notes,
    pluginEntries,
    state: {
      doc,
      snapshot: coldSnapshot,
      outputs: coldSnapshot.outputs,
      trustKey,
      adopted: false,
      cacheSource: 'cold-rebuild',
      ...(fallbackReason ? { fallbackReason } : {}),
      evaluatedFeatures: coldSnapshot.recomputation.evaluated,
      reusedFeatures: coldSnapshot.recomputation.reused,
      stepReparsedCount,
      ...(meshSnap ? { cachedBodies: meshSnap.bodies } : {}),
    },
  };
}
