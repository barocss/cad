// The .bcad file (M1, R3.3). A document naming no mesh blobs is written as plain JSON, as always. One that does is
// written as a small chunked binary container of our own:
//
//   "BCADPACK" (8 bytes) · u32 version (1) · u32 chunk count
//   chunk: u32 header bytes · u32 payload bytes · header (UTF-8 JSON) · zeros to a multiple of 8
//          · payload · zeros to a multiple of 8           (all little-endian; payloads 8-aligned, so arrays map in place)
//   chunk 0: {"kind":"document"} · the document as JSON (naming its blobs by hash)
//   chunk k: {"kind":"blob","sha256":…,"dtype":"f64"|"f32"|"u32"|"i32"|"u8","count":…} · the array's bytes
//
// Reading checks each blob's SHA-256 against its name before it is used. Files of either kind open; a plain JSON
// file's inline mesh arrays stay as they are.
import { arrayOf, blobRefs, blobTypeOf, getBlob, missingBlobs, putKnownBlob, sha256, type BlobArray, type BlobType } from './blobs';
import { readStudioDoc, readStudioDocValue } from './migrate';
import {
  MAX_BCAD_SCHEMA,
  MIN_NATIVE_BCAD_SCHEMA,
  createBcadBackupSnapshot,
  migrateStudioDoc,
  type BcadBackupSnapshot,
  type BcadMigrationWarning,
  type MigrateStudioDocOptions,
  type StudioDocMigrationResult,
} from './schemaMigration';
import { loadAssembly, storeAssembly } from './assemblyFile';
import { withIds } from '../doc/ids';
import type { StudioDoc } from '../doc/types';
import { decodeDisplayMeshSnapshot, encodeDisplayMeshSnapshot } from './meshSnapshot';
import type { BodyResult } from './evaluate';
import { isRefusal, refusal, refused } from './refusal';
import { checkDocumentInspectionViews } from './inspectionViews';
import { checkDocumentDisplayAndPositionStates } from './displayStates';
import { checkDocumentNamedSelections } from './namedSelections';
import { checkDocumentDesignForms } from './designFormsValidate';
import { validateDocumentFrameIsolation } from '../doc/frameIsolation';
import { checkDocumentPhysicalOverrides } from './physicalOverridesCheck';
import { validateDocumentContactSets } from '../doc/contactSets';
import { checkDocumentLinkedDesignsAndMirrors } from './linkedDesignCheck';
import { checkDocumentManufacturingSetups } from './manufacturingSetupCheck';
import { checkDocumentSectionViews } from './sectionViews';
import { checkDocumentCanvases } from './canvases';
import { regionExtrudeProblem } from './regionExtrude';
import { constructionPlaneDocumentProblem } from './constructionPlanes';
import { assertRouteBundleDocument } from './routeBundle';
import { assertSavedDrawingDocument } from './savedDrawing';
import { validateRoundedInsetDocument } from '../sketch/internal/roundedInsetRecipe';
import { shellCornerSaveProblem } from './shellCornerPolicy';
import { sha256Hex } from '../util/sha256';
import { canonical, fnv64 } from '../util/revision';
import {
  getPluginNamespaceEntries,
  listPluginNamespaceEntries,
  mergePluginNamespaceEntries,
  parsePluginNamespacePath,
  withPluginNamespaceEntries,
  type PluginNamespaceEntry,
  type PluginNamespaceEntrySummary,
} from '../doc/pluginNamespace';
import type { CadPartEvaluationOptions, CadPartSnapshot } from '@barocss/cad';
import { partSnapshot } from './part';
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
  type TrustedCacheIdentity,
  type TrustedCacheKey,
  type TrustedGeometryCacheStore,
  type TrustedModelState,
} from './trustedCache';

const MAGIC = 'BCADPACK', VERSION = 1;
const pad8 = (n: number) => (n + 7) & ~7;


export interface EncodeStudioFileOptions {
  /** Optional evaluated display bodies persisted as a fast instant-open cache chunk (`display-mesh-cache`). */
  readonly cachedBodies?: readonly BodyResult[];
  /** Trusted geometry cache persistence mode (`'embedded' | 'store' | 'none'`). */
  readonly cache?: CacheSaveMode;
  /** Local content-addressed store used when `cache === 'store'`. */
  readonly cacheStore?: TrustedGeometryCacheStore;
  /** Optional pre-built trusted geometry cache bundle (auto-built when `cache === 'embedded' | 'store'`). */
  readonly trustedCache?: TrustedCacheBundle;
  /** Optional already-evaluated `CadPartSnapshot` reused when building a trusted cache on save. */
  readonly snapshot?: CadPartSnapshot;
  /** Optional kernel/build identity bound into trusted cache trust keys. */
  readonly trustIdentity?: Partial<TrustedCacheIdentity>;
  /** Additional opaque `plugins/<plugin-id>/<path>` entries merged with preserved entries attached to `doc`. */
  readonly pluginEntries?: readonly PluginNamespaceEntry[];
}

export type SafeSaveStage =
  | 'precheck'
  | 'serialize'
  | 'utf8-roundtrip'
  | 'doc-roundtrip'
  | 'blob-completeness'
  | 'mesh-cache'
  | 'container-frame'
  | 'sha256-roundtrip';

export interface SafeSaveReport {
  ok: true;
  format: 'json' | 'bcadpack';
  byteLength: number;
  chunks: number;
  blobs: number;
  notes: string[];
}

export interface SafeSaveRefusal {
  ok: false;
  code: string;
  stage: SafeSaveStage;
  format: 'json' | 'bcadpack';
  message: string;
  reason: string;
  details?: Record<string, unknown>;
}

export type SafeSaveValidationResult = SafeSaveReport | SafeSaveRefusal;

function saveRefusalError(
  code: Parameters<typeof refusal>[0],
  stage: SafeSaveStage,
  format: 'json' | 'bcadpack',
  message: string,
  extraDetails?: Record<string, unknown>,
) {
  return refusal(code, message, {
    safeSave: true,
    stage,
    format,
    reason: message,
    ...(extraDetails ?? {}),
  });
}

function validateSerializedDocRoundTrip(docJson: string, format: 'json' | 'bcadpack'): StudioDoc {
  let decodedJson: string;
  try {
    const utf8 = new TextEncoder().encode(docJson);
    decodedJson = new TextDecoder('utf-8', { fatal: true }).decode(utf8);
  } catch (error) {
    throw saveRefusalError(
      'VALUE',
      'utf8-roundtrip',
      format,
      `Cannot save .bcad: serialized text is not valid UTF-8 (${error instanceof Error ? error.message : String(error)}).`,
    );
  }
  if (decodedJson !== docJson) {
    throw saveRefusalError(
      'VALUE',
      'utf8-roundtrip',
      format,
      'Cannot save .bcad: document contains invalid text characters that do not round-trip cleanly.',
    );
  }
  const roundTrip = readStudioDoc(decodedJson);
  if ('error' in roundTrip) {
    throw saveRefusalError(
      'VALUE',
      'doc-roundtrip',
      format,
      `Cannot save .bcad: round-trip read validation failed so the file would not reopen (${roundTrip.error}).`,
      { readError: roundTrip.error },
    );
  }
  const serializedShellProblem = shellCornerSaveProblem(loadAssembly(JSON.parse(decodedJson)));
  if (serializedShellProblem) {
    throw saveRefusalError('VALUE', 'doc-roundtrip', format, serializedShellProblem);
  }
  const missing = missingBlobs(roundTrip.doc);
  if (missing.length) {
    throw saveRefusalError(
      'MESH_NOT_LOADED',
      'blob-completeness',
      format,
      `Cannot save .bcad: mesh data ${missing.slice(0, 3).map(h => h.slice(0, 12)).join(', ')} is not loaded: it cannot be saved (${missing.length} missing).`,
      { missingBlobs: missing },
    );
  }
  return roundTrip.doc;
}

const dtypeWidth = (dtype: unknown): number => (
  dtype === 'f64' ? 8
    : dtype === 'u32' || dtype === 'f32' || dtype === 'i32' ? 4
      : dtype === 'u8' ? 1
        : 0
);

function verifyEncodedBytesSync(
  bytes: Uint8Array,
  options: { expectContainer: boolean; hasCache: boolean },
): SafeSaveReport {
  const decFatal = new TextDecoder('utf-8', { fatal: true });
  const format: 'json' | 'bcadpack' = isContainer(bytes) ? 'bcadpack' : 'json';

  if (options.expectContainer && format !== 'bcadpack') {
    throw saveRefusalError(
      'CONTAINER_DAMAGED',
      'container-frame',
      'bcadpack',
      'Cannot save .bcad: expected BCADPACK binary container header for document with blobs or mesh cache.',
    );
  }

  if (format === 'json') {
    let text: string;
    try {
      text = decFatal.decode(bytes);
    } catch (error) {
      throw saveRefusalError(
        'VALUE',
        'utf8-roundtrip',
        'json',
        `Cannot save .bcad: encoded JSON bytes are not valid UTF-8 (${error instanceof Error ? error.message : String(error)}).`,
      );
    }
    const read = readStudioDoc(text);
    if ('error' in read) {
      throw saveRefusalError(
        'VALUE',
        'doc-roundtrip',
        'json',
        `Cannot save .bcad: encoded JSON bytes failed reopen check (${read.error}).`,
        { readError: read.error },
      );
    }
    const missing = missingBlobs(read.doc);
    if (missing.length) {
      throw saveRefusalError(
        'MESH_NOT_LOADED',
        'blob-completeness',
        'json',
        `Cannot save .bcad: encoded JSON document is missing ${missing.length} mesh blob${missing.length > 1 ? 's' : ''}.`,
        { missingBlobs: missing },
      );
    }
    return {
      ok: true,
      format: 'json',
      byteLength: bytes.byteLength,
      chunks: 0,
      blobs: 0,
      notes: read.notes,
    };
  }

  if (bytes.length < 16) {
    throw saveRefusalError('CONTAINER_DAMAGED', 'container-frame', 'bcadpack', 'Cannot save .bcad: BCADPACK container header is truncated.');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint32(8, true);
  const count = view.getUint32(12, true);
  if (version !== VERSION || count < 1) {
    throw saveRefusalError(
      'CONTAINER_DAMAGED',
      'container-frame',
      'bcadpack',
      `Cannot save .bcad: BCADPACK header invalid (version=${version}, chunks=${count}).`,
    );
  }

  let at = 16;
  let docText: string | null = null;
  let meshCachePayload: Uint8Array | null = null;
  const containedBlobs = new Set<string>();
  for (let k = 0; k < count; k++) {
    if (at + 8 > bytes.length) {
      throw saveRefusalError('CONTAINER_DAMAGED', 'container-frame', 'bcadpack', `Cannot save .bcad: container chunk ${k} header is truncated.`);
    }
    const hl = view.getUint32(at, true);
    const pl = view.getUint32(at + 4, true);
    at += 8;
    const end = at + pad8(hl) + pad8(pl);
    if (at + pad8(hl) + pl > bytes.length || end > bytes.length) {
      throw saveRefusalError('CONTAINER_DAMAGED', 'container-frame', 'bcadpack', `Cannot save .bcad: container chunk ${k} payload exceeds file bounds.`);
    }
    let header: { kind?: unknown; sha256?: unknown; dtype?: unknown; count?: unknown; format?: unknown; path?: unknown; pluginId?: unknown };
    try {
      header = JSON.parse(decFatal.decode(bytes.subarray(at, at + hl))) as typeof header;
    } catch (error) {
      throw saveRefusalError(
        'CONTAINER_DAMAGED',
        'container-frame',
        'bcadpack',
        `Cannot save .bcad: container chunk ${k} header JSON failed parse (${error instanceof Error ? error.message : String(error)}).`,
      );
    }
    at += pad8(hl);
    const payload = bytes.subarray(at, at + pl);
    at += pad8(pl);

    if (header.kind === 'document') {
      if (docText !== null) {
        throw saveRefusalError('CONTAINER_DAMAGED', 'container-frame', 'bcadpack', 'Cannot save .bcad: container holds duplicate document chunks.');
      }
      try {
        docText = decFatal.decode(payload);
      } catch (error) {
        throw saveRefusalError(
          'VALUE',
          'utf8-roundtrip',
          'bcadpack',
          `Cannot save .bcad: document chunk is not valid UTF-8 (${error instanceof Error ? error.message : String(error)}).`,
        );
      }
      continue;
    }

    if (header.kind === 'display-mesh-cache' && header.format === 'bcad-mesh-v1') {
      meshCachePayload = payload;
      continue;
    }

    if (header.kind === 'trusted-cache-model' || header.kind === 'trusted-cache-bodies') {
      if (typeof header.sha256 !== 'string' || sha256Hex(payload) !== header.sha256) {
        throw saveRefusalError('CONTAINER_DAMAGED', 'container-frame', 'bcadpack', `Cannot save .bcad: ${header.kind} chunk failed SHA-256 verification.`);
      }
      continue;
    }

    if (header.kind === 'plugin-entry') {
      const parsedPath = typeof header.path === 'string' ? parsePluginNamespacePath(header.path) : null;
      if (!parsedPath || header.pluginId !== parsedPath.pluginId || typeof header.sha256 !== 'string' || sha256Hex(payload) !== header.sha256) {
        throw saveRefusalError('CONTAINER_DAMAGED', 'container-frame', 'bcadpack', `Cannot save .bcad: plugin-entry chunk ${k} failed path or SHA-256 verification.`);
      }
      continue;
    }

    if (header.kind === 'blob') {
      const width = dtypeWidth(header.dtype);
      if (!width || typeof header.count !== 'number' || !Number.isSafeInteger(header.count) || header.count < 0 || header.count * width !== pl || typeof header.sha256 !== 'string' || !header.sha256) {
        throw saveRefusalError('CONTAINER_DAMAGED', 'container-frame', 'bcadpack', `Cannot save .bcad: blob chunk ${k} metadata does not match payload size.`);
      }
      const source = getBlob(header.sha256);
      if (!source || source.byteLength !== payload.byteLength || source.length !== header.count) {
        throw saveRefusalError(
          'MESH_NOT_LOADED',
          'blob-completeness',
          'bcadpack',
          `Cannot save .bcad: blob chunk ${header.sha256.slice(0, 12)}… failed byte-length consistency verification.`,
          { blob: header.sha256 },
        );
      }
      containedBlobs.add(header.sha256);
      continue;
    }

    throw saveRefusalError('CONTAINER_DAMAGED', 'container-frame', 'bcadpack', `Cannot save .bcad: unknown container chunk kind "${String(header.kind)}".`);
  }

  if (at !== bytes.length) {
    throw saveRefusalError('CONTAINER_DAMAGED', 'container-frame', 'bcadpack', 'Cannot save .bcad: container contains trailing unframed bytes.');
  }
  if (docText === null) {
    throw saveRefusalError('CONTAINER_DAMAGED', 'container-frame', 'bcadpack', 'Cannot save .bcad: container is missing its document chunk.');
  }
  const read = readStudioDoc(docText);
  if ('error' in read) {
    throw saveRefusalError(
      'VALUE',
      'doc-roundtrip',
      'bcadpack',
      `Cannot save .bcad: container document chunk failed reopen check (${read.error}).`,
      { readError: read.error },
    );
  }
  const needed = [...blobRefs(read.doc)];
  const missingFromContainer = needed.filter(hash => !containedBlobs.has(hash));
  if (missingFromContainer.length) {
    throw saveRefusalError(
      'MESH_NOT_LOADED',
      'blob-completeness',
      'bcadpack',
      `Cannot save .bcad: container omitted ${missingFromContainer.length} referenced mesh blob${missingFromContainer.length > 1 ? 's' : ''}.`,
      { missingBlobs: missingFromContainer },
    );
  }
  if (options.hasCache) {
    if (!meshCachePayload || !decodeDisplayMeshSnapshot(meshCachePayload, read.doc)) {
      throw saveRefusalError(
        'CONTAINER_DAMAGED',
        'mesh-cache',
        'bcadpack',
        'Cannot save .bcad: embedded display-mesh-cache chunk failed round-trip decode.',
      );
    }
  }
  return {
    ok: true,
    format: 'bcadpack',
    byteLength: bytes.byteLength,
    chunks: count,
    blobs: containedBlobs.size,
    notes: read.notes,
  };
}

function resolveEncodeExtras(
  doc: StudioDoc,
  options?: EncodeStudioFileOptions,
  dryRun = false,
  cacheDoc: StudioDoc = doc,
): {
  readonly mode: CacheSaveMode | undefined;
  readonly embeddedTrustedCache: TrustedCacheBundle | undefined;
  readonly embeddedCachedBodies: readonly BodyResult[] | undefined;
  readonly pluginEntries: readonly PluginNamespaceEntry[];
  readonly pendingStoreBundle: TrustedCacheBundle | undefined;
} {
  if (options?.cache !== undefined && !isValidCacheSaveMode(options.cache)) {
    throw refusal('VALUE', `Invalid cache save mode "${String(options.cache)}" (expected "embedded", "store", or "none").`);
  }
  const mode = options?.cache;
  const pluginEntries = mergePluginNamespaceEntries(getPluginNamespaceEntries(doc), options?.pluginEntries);

  if (mode === 'none') {
    return { mode, embeddedTrustedCache: undefined, embeddedCachedBodies: undefined, pluginEntries, pendingStoreBundle: undefined };
  }
  if (mode === 'store') {
    const pendingStoreBundle = !dryRun && options?.cacheStore
      ? (options.trustedCache ?? buildTrustedGeometryCache(cacheDoc, {
          snapshot: options.snapshot,
          identity: options.trustIdentity,
          cachedBodies: options.cachedBodies,
        }))
      : undefined;
    // Pure design definition only in .bcad (zero embedded cache chunks -> 100% deterministic Git bytes!)
    return { mode, embeddedTrustedCache: undefined, embeddedCachedBodies: undefined, pluginEntries, pendingStoreBundle };
  }
  if (mode === 'embedded') {
    const bundle = options?.trustedCache ?? buildTrustedGeometryCache(cacheDoc, {
      snapshot: options?.snapshot,
      identity: options?.trustIdentity,
      cachedBodies: options?.cachedBodies,
    });
    return {
      mode,
      embeddedTrustedCache: bundle,
      embeddedCachedBodies: options?.cachedBodies,
      pluginEntries,
      pendingStoreBundle: undefined,
    };
  }
  // Legacy callers (mode === undefined): preserve exact existing behavior while carrying trustedCache & pluginEntries if provided.
  return {
    mode: undefined,
    embeddedTrustedCache: options?.trustedCache,
    embeddedCachedBodies: options?.cachedBodies,
    pluginEntries,
    pendingStoreBundle: undefined,
  };
}

function encodeDocumentWithReport(
  doc: StudioDoc,
  stored: unknown,
  options?: EncodeStudioFileOptions,
  dryRun = false,
): { bytes: Uint8Array; report: SafeSaveReport } {
  if (options?.cache !== undefined && !isValidCacheSaveMode(options.cache)) {
    throw refusal('VALUE', `Invalid cache save mode "${String(options.cache)}" (expected "embedded", "store", or "none").`);
  }
  const refs = [...blobRefs(doc)].sort();
  const mode = options?.cache;
  const pluginEntries = mergePluginNamespaceEntries(getPluginNamespaceEntries(doc), options?.pluginEntries);
  const willEmbedTrusted = mode === 'embedded' || (mode === undefined && Boolean(options?.trustedCache));
  const willEmbedDisplay = mode !== 'none' && mode !== 'store' && Boolean(options?.cachedBodies?.length);
  const needsContainer = Boolean(refs.length || willEmbedDisplay || willEmbedTrusted || pluginEntries.length > 0);
  const format: 'json' | 'bcadpack' = needsContainer ? 'bcadpack' : 'json';
  let docJson: string;
  try {
    docJson = needsContainer ? JSON.stringify(stored) : JSON.stringify(stored, null, 2);
  } catch (error) {
    throw saveRefusalError(
      'VALUE',
      'serialize',
      format,
      `Cannot save .bcad: document serialization failed (${error instanceof Error ? error.message : String(error)}).`,
    );
  }
  if (typeof docJson !== 'string' || !docJson.length) {
    throw saveRefusalError('VALUE', 'serialize', format, 'Cannot save .bcad: serialized payload is empty.');
  }
  // Bind embedded/store caches to the canonical post-roundtrip document so `evaluationKey`
  // matches `readStudioDoc` both in Safe Save verification and on reopen (studio#560).
  const roundTripDoc = validateSerializedDocRoundTrip(docJson, format);
  const extras = resolveEncodeExtras(doc, options, dryRun, roundTripDoc);
  const hasDisplayCache = Boolean(extras.embeddedCachedBodies?.length && !extras.embeddedTrustedCache?.displayMeshCache)
    || Boolean(extras.embeddedTrustedCache?.displayMeshCache);
  const enc = new TextEncoder();
  let out: Uint8Array;
  if (!needsContainer) {
    out = enc.encode(docJson);
  } else {
    const chunks: { header: Uint8Array; payload: Uint8Array }[] = [];
    chunks.push({ header: enc.encode(JSON.stringify({ kind: 'document' })), payload: enc.encode(docJson) });
    for (const h of refs) {
      const a = getBlob(h);
      if (!a) {
        throw saveRefusalError(
          'MESH_NOT_LOADED',
          'blob-completeness',
          'bcadpack',
          `the mesh data ${h.slice(0, 12)}… is not loaded: it cannot be saved`,
          { blob: h },
        );
      }
      chunks.push({ header: enc.encode(JSON.stringify({ kind: 'blob', sha256: h, dtype: blobTypeOf(a), count: a.length })), payload: new Uint8Array(a.buffer, a.byteOffset, a.byteLength) });
    }
    if (extras.embeddedTrustedCache) {
      chunks.push({
        header: enc.encode(JSON.stringify({ kind: 'trusted-cache-model', path: 'cache/model.json', sha256: extras.embeddedTrustedCache.modelSha256 })),
        payload: extras.embeddedTrustedCache.modelJson,
      });
      chunks.push({
        header: enc.encode(JSON.stringify({ kind: 'trusted-cache-bodies', path: 'cache/bodies.bin', sha256: extras.embeddedTrustedCache.bodiesSha256 })),
        payload: extras.embeddedTrustedCache.bodiesBin,
      });
    }
    if (extras.embeddedTrustedCache?.displayMeshCache) {
      chunks.push({
        header: enc.encode(JSON.stringify({ kind: 'display-mesh-cache', format: 'bcad-mesh-v1' })),
        payload: extras.embeddedTrustedCache.displayMeshCache,
      });
    } else if (extras.embeddedCachedBodies?.length) {
      chunks.push({
        header: enc.encode(JSON.stringify({ kind: 'display-mesh-cache', format: 'bcad-mesh-v1' })),
        payload: encodeDisplayMeshSnapshot(extras.embeddedCachedBodies, roundTripDoc),
      });
    }
    for (const entry of extras.pluginEntries) {
      chunks.push({
        header: enc.encode(JSON.stringify({ kind: 'plugin-entry', pluginId: entry.pluginId, path: entry.fullPath, sha256: entry.sha256 })),
        payload: entry.bytes,
      });
    }
    let size = 16; for (const c of chunks) size += 8 + pad8(c.header.length) + pad8(c.payload.length);
    out = new Uint8Array(size);
    const view = new DataView(out.buffer);
    out.set(enc.encode(MAGIC), 0); view.setUint32(8, VERSION, true); view.setUint32(12, chunks.length, true);
    let at = 16;
    for (const c of chunks) {
      view.setUint32(at, c.header.length, true); view.setUint32(at + 4, c.payload.length, true); at += 8;
      out.set(c.header, at); at += pad8(c.header.length);
      out.set(c.payload, at); at += pad8(c.payload.length);
    }
  }
  const report = verifyEncodedBytesSync(out, { expectContainer: needsContainer, hasCache: hasDisplayCache });
  // Only persist to external cacheStore AFTER full Safe Save verification succeeds and never in dryRun!
  if (!dryRun && extras.pendingStoreBundle && options?.cacheStore) {
    writeTrustedCacheToStore(options.cacheStore, extras.pendingStoreBundle);
  }
  return { bytes: out, report };
}

function runPreSaveChecks(doc: StudioDoc): void {
  validateRoundedInsetDocument(doc, true);
  assertSavedDrawingDocument(doc);
  assertRouteBundleDocument(doc);
  const [inspectionProblem] = checkDocumentInspectionViews(doc);
  if (inspectionProblem) throw refused(inspectionProblem);
  const [displayStateProblem] = checkDocumentDisplayAndPositionStates(doc);
  if (displayStateProblem) throw refused(displayStateProblem);
  const [namedSelectionProblem] = checkDocumentNamedSelections(doc);
  if (namedSelectionProblem) throw refused(namedSelectionProblem);
  const [designFormsProblem] = checkDocumentDesignForms(doc);
  if (designFormsProblem) throw refused(designFormsProblem);
  const [frameIsolationFinding] = validateDocumentFrameIsolation(doc);
  if (frameIsolationFinding) throw refusal(frameIsolationFinding.code, frameIsolationFinding.reason);
  const physicalProblem = checkDocumentPhysicalOverrides(doc as unknown as Record<string, unknown>);
  if (physicalProblem) throw refusal(physicalProblem.code, physicalProblem.message);
  const [contactSetFinding] = validateDocumentContactSets(doc);
  if (contactSetFinding) throw refusal(contactSetFinding.code, contactSetFinding.reason);
  const linkedProblem = checkDocumentLinkedDesignsAndMirrors(doc as unknown as Record<string, unknown>);
  if (linkedProblem) throw refusal(linkedProblem.code, linkedProblem.message);
  const mfgSetupProblem = checkDocumentManufacturingSetups(doc as unknown as Record<string, unknown>);
  if (mfgSetupProblem) throw refusal(mfgSetupProblem.code, mfgSetupProblem.message);
  const [sectionProblem] = checkDocumentSectionViews(doc);
  if (sectionProblem) throw refused(sectionProblem);
  const [canvasProblem] = checkDocumentCanvases(doc);
  if (canvasProblem) throw refused(canvasProblem);
  const regionProblem = regionExtrudeProblem(doc, true);
  if (regionProblem) throw refusal('BAD_REFERENCE', `Extrude region: ${regionProblem}`);
  const planeProblem = constructionPlaneDocumentProblem(doc);
  if (planeProblem) throw refusal('BAD_REFERENCE', planeProblem);
  const shellCornerProblem = shellCornerSaveProblem(doc);
  if (shellCornerProblem) throw refusal('VALUE', shellCornerProblem);
}

/** The file's bytes: plain JSON (indented, as before) without blobs/cache/plugins; the container with them. Throws when a named blob is missing or fails round-trip validation. */
export function encodeStudioFile(doc: StudioDoc, options?: EncodeStudioFileOptions): Uint8Array {
  const stored = storeAssembly(doc);
  runPreSaveChecks(doc);
  return encodeDocumentWithReport(doc, stored, options).bytes;
}

// Old task checkpoints authenticate the exact pre-table encoding of a document.
export function matchesStudioFileDigest(doc: StudioDoc, expected: string): boolean {
  const stored = storeAssembly(doc);
  runPreSaveChecks(doc);
  if (sha256Hex(encodeDocumentWithReport(doc, stored).bytes) === expected) return true;
  if (stored === doc) return false;
  try { return sha256Hex(encodeDocumentWithReport(doc, doc).bytes) === expected; }
  catch { return false; } // The legacy inline reader cannot admit large assemblies.
}

/**
 * Synchronous pre-write Safe Save verification: serializes, verifies UTF-8/doc/container/blob/cache/plugin round-trip,
 * and returns either verified bytes + report or a structured refusal explaining why saving was blocked.
 */
export function validateSafeSaveSync(
  doc: StudioDoc,
  options?: EncodeStudioFileOptions,
): { ok: true; bytes: Uint8Array; report: SafeSaveReport } | SafeSaveRefusal {
  let inferredFormat: 'json' | 'bcadpack' = (options?.cachedBodies?.length && options?.cache !== 'none' && options?.cache !== 'store')
    || options?.cache === 'embedded'
    || Boolean(options?.trustedCache && options?.cache !== 'none' && options?.cache !== 'store')
    || getPluginNamespaceEntries(doc).length > 0
    || Boolean(options?.pluginEntries?.length)
    ? 'bcadpack'
    : 'json';
  try {
    const stored = storeAssembly(doc);
    if (blobRefs(doc).size) inferredFormat = 'bcadpack';
    runPreSaveChecks(doc);
    const { bytes, report } = encodeDocumentWithReport(doc, stored, options, true);
    return { ok: true, bytes, report };
  } catch (error) {
    if (isRefusal(error)) {
      const d = (error.details ?? {}) as Record<string, unknown>;
      const stage = (typeof d.stage === 'string' ? d.stage : 'precheck') as SafeSaveStage;
      const format = (d.format === 'bcadpack' || d.format === 'json' ? d.format : inferredFormat);
      const reason = typeof d.reason === 'string' && d.reason ? d.reason : error.message.replace(/^\[[A-Z0-9_]+\]\s*/, '');
      return {
        ok: false,
        code: error.code,
        stage,
        format,
        message: error.message,
        reason,
        ...(error.details ? { details: error.details } : {}),
      };
    }
    const reason = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      code: 'VALUE',
      stage: 'precheck',
      format: inferredFormat,
      message: reason,
      reason,
    };
  }
}

/**
 * Full async Safe Save round-trip verification: performs synchronous structural validation AND asynchronously
 * re-decodes the exact serialized bytes via `readStudioFileWithCache` (including SHA-256 verification of all blobs).
 */
export async function validateSafeSave(
  doc: StudioDoc,
  options?: EncodeStudioFileOptions,
): Promise<(SafeSaveReport & { bytes: Uint8Array }) | SafeSaveRefusal> {
  const syncResult = validateSafeSaveSync(doc, options);
  if (!syncResult.ok) return syncResult;
  const reopened = await readStudioFileWithCache(syncResult.bytes);
  if ('error' in reopened) {
    return {
      ok: false,
      code: 'CONTAINER_DAMAGED',
      stage: 'sha256-roundtrip',
      format: syncResult.report.format,
      message: reopened.error,
      reason: `Cannot save .bcad: full round-trip read check failed (${reopened.error}).`,
      details: { safeSave: true, stage: 'sha256-roundtrip', format: syncResult.report.format, readError: reopened.error },
    };
  }
  return { ...syncResult.report, bytes: syncResult.bytes };
}

/** Whether the bytes are a container (else plain JSON text). */
export const isContainer = (bytes: Uint8Array) => bytes.length >= 16 && new TextDecoder().decode(bytes.subarray(0, 8)) === MAGIC;

interface DecodedStudioContainer {
  readonly text: string;
  readonly blobs: number;
  readonly meshCacheBytes: Uint8Array | null;
  readonly trustedCache: RawTrustedCachePayload | null;
  readonly trustedCacheCorruptedReason?: string;
  readonly pluginEntries: readonly PluginNamespaceEntry[];
}

async function decodeStudioContainer(bytes: Uint8Array): Promise<DecodedStudioContainer> {
  if (!isContainer(bytes)) {
    return { text: new TextDecoder().decode(bytes), blobs: 0, meshCacheBytes: null, trustedCache: null, pluginEntries: [] };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), dec = new TextDecoder();
  const version = view.getUint32(8, true), count = view.getUint32(12, true);
  if (version > VERSION) throw refusal('CONTAINER_NEWER', `this file was saved by a newer cad-studio (container version ${version}; this one reads ${VERSION})`);
  let at = 16, text: string | null = null, blobs = 0, meshCacheBytes: Uint8Array | null = null;
  let trustedModelBytes: Uint8Array | null = null;
  let trustedBodiesBytes: Uint8Array | null = null;
  let trustedCacheCorruptedReason: string | undefined;
  const pluginEntries: PluginNamespaceEntry[] = [];
  for (let k = 0; k < count; k++) {
    if (at + 8 > bytes.length) throw refusal('CONTAINER_DAMAGED', 'the file is cut short');
    const hl = view.getUint32(at, true), pl = view.getUint32(at + 4, true); at += 8;
    if (at + pad8(hl) + pl > bytes.length) throw refusal('CONTAINER_DAMAGED', 'the file is cut short');
    const header = JSON.parse(dec.decode(bytes.subarray(at, at + hl))) as { kind: string; sha256?: string; dtype?: BlobType; count?: number; format?: string; path?: string; pluginId?: string };
    at += pad8(hl);
    const payload = bytes.subarray(at, at + pl); at += pad8(pl);
    if (header.kind === 'document') { text = dec.decode(payload); continue; }
    if (header.kind === 'display-mesh-cache' && header.format === 'bcad-mesh-v1') { meshCacheBytes = new Uint8Array(payload); continue; }
    if (header.kind === 'trusted-cache-model') {
      const own = new Uint8Array(payload);
      if (typeof header.sha256 !== 'string' || sha256Hex(own) !== header.sha256) {
        trustedCacheCorruptedReason ??= 'trusted-cache-model-chunk-sha256-mismatch';
      }
      trustedModelBytes = own;
      continue;
    }
    if (header.kind === 'trusted-cache-bodies') {
      const own = new Uint8Array(payload);
      if (typeof header.sha256 !== 'string' || sha256Hex(own) !== header.sha256) {
        trustedCacheCorruptedReason ??= 'trusted-cache-bodies-chunk-sha256-mismatch';
      }
      trustedBodiesBytes = own;
      continue;
    }
    if (header.kind === 'plugin-entry') {
      const parsed = typeof header.path === 'string' ? parsePluginNamespacePath(header.path) : null;
      if (!parsed || header.pluginId !== parsed.pluginId || typeof header.sha256 !== 'string') {
        throw refusal('CONTAINER_DAMAGED', `plugin namespace chunk "${String(header.path)}" is malformed`);
      }
      const own = new Uint8Array(payload);
      if (sha256Hex(own) !== header.sha256) {
        throw refusal('CONTAINER_DAMAGED', `plugin namespace chunk "${parsed.fullPath}" failed SHA-256 verification`);
      }
      pluginEntries.push(Object.freeze({
        pluginId: parsed.pluginId,
        relativePath: parsed.relativePath,
        fullPath: parsed.fullPath,
        bytes: own,
        sha256: header.sha256,
      }));
      continue;
    }
    if (header.kind !== 'blob') continue;
    const width = header.dtype === 'f64' ? 8 : header.dtype === 'u32' || header.dtype === 'f32' || header.dtype === 'i32' ? 4 : header.dtype === 'u8' ? 1 : 0;
    if (!width || typeof header.count !== 'number' || !Number.isSafeInteger(header.count) || header.count < 0 || header.count * width !== pl || typeof header.sha256 !== 'string') throw refusal('CONTAINER_DAMAGED', 'a mesh chunk is malformed');
    // (Copied into its own owned buffer: aligned, safe for Node Buffer inputs, and not holding the whole file alive.)
    const own = new Uint8Array(payload), array: BlobArray = arrayOf(header.dtype!, own.buffer);
    if (await sha256(array) !== header.sha256) throw refusal('CONTAINER_DAMAGED', `a mesh chunk does not match its hash (${header.sha256.slice(0, 12)}…): the file is damaged`);
    putKnownBlob(header.sha256, array); blobs++;
  }
  if (text === null) throw refusal('CONTAINER_DAMAGED', 'the file has no document');
  const trustedCache: RawTrustedCachePayload | null = trustedModelBytes && trustedBodiesBytes
    ? { modelJson: trustedModelBytes, bodiesBin: trustedBodiesBytes, ...(meshCacheBytes ? { displayMeshCache: meshCacheBytes } : {}) }
    : null;
  return {
    text,
    blobs,
    meshCacheBytes,
    trustedCache,
    ...(trustedCacheCorruptedReason ? { trustedCacheCorruptedReason } : {}),
    pluginEntries: mergePluginNamespaceEntries([], pluginEntries),
  };
}

/**
 * A file's document text, its blobs checked and put in the store (a container), or the text as it is (plain
 * JSON). Refused when a blob's bytes do not hash to its name, or the container is cut short or from a newer studio.
 */
export async function decodeStudioFile(bytes: Uint8Array): Promise<{ text: string; blobs: number }> {
  const { text, blobs } = await decodeStudioContainer(bytes);
  return { text, blobs };
}

export interface ReadStudioFileOptions extends MigrateStudioDocOptions {}

export interface ReadStudioFileSuccess {
  doc: StudioDoc;
  notes: string[];
  migration?: StudioDocMigrationResult;
  backup?: BcadBackupSnapshot;
  warnings?: readonly BcadMigrationWarning[];
  forwardCompatibilityWarning?: string;
}

const SCHEMA_MIGRATION_TRIGGER_RE =
  /saved in an older form \(|saved by a newer cad-studio \(schema /;

function isLegacyOrNewerModelCandidate(raw: unknown, nativeError: string): boolean {
  if (SCHEMA_MIGRATION_TRIGGER_RE.test(nativeError)) return true;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const o = raw as Record<string, unknown>;
  if (!Array.isArray(o.nodes)) return false;
  if (o.format === 'barocss-cad-model') {
    const s = o.schema;
    if (s === undefined || s === null) return true;
    if (typeof s === 'number' && Number.isInteger(s) && (s < MIN_NATIVE_BCAD_SCHEMA || s > MAX_BCAD_SCHEMA)) {
      return true;
    }
    return false;
  }
  if (o.format === undefined) {
    const s = o.schema;
    return s === undefined || s === 0 || s === 1 || s === 2;
  }
  return false;
}

function readStudioTextWithOpenMigration(
  text: string,
  options?: ReadStudioFileOptions,
): ReadStudioFileSuccess | { error: string } {
  const nativeRead = readStudioDoc(text);
  if ('doc' in nativeRead) {
    return nativeRead;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return nativeRead;
  }
  let loaded: unknown;
  try {
    loaded = loadAssembly(parsed);
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }

  if (!isLegacyOrNewerModelCandidate(loaded, nativeRead.error)) {
    return nativeRead;
  }

  const migrated = migrateStudioDoc(loaded, {
    ...options,
    onBackupCreated: undefined,
  });

  const validated = readStudioDocValue(migrated.doc);
  if ('error' in validated && !migrated.isNewerSchema) {
    return validated;
  }

  const finalDoc = 'doc' in validated ? validated.doc : migrated.doc;
  const extraNotes = 'doc' in validated ? validated.notes : [];

  let finalBackup: BcadBackupSnapshot | null = null;
  if (migrated.migrated) {
    finalBackup = createBcadBackupSnapshot(text, migrated.fromSchema, migrated.toSchema, {
      filePath: options?.filePath,
      timestamp: options?.timestamp,
      includeVersionInBackupName: options?.includeVersionInBackupName,
    });
    if (options?.onBackupCreated) {
      options.onBackupCreated(finalBackup);
    }
  }

  const combinedNotes = [...migrated.notes];
  if (migrated.forwardCompatibilityWarning && !combinedNotes.includes(migrated.forwardCompatibilityWarning)) {
    combinedNotes.push(migrated.forwardCompatibilityWarning);
  }
  for (const n of extraNotes) {
    if (!combinedNotes.includes(n)) combinedNotes.push(n);
  }

  const finalMigration: StudioDocMigrationResult = {
    ...migrated,
    doc: finalDoc,
    backup: finalBackup,
  };

  return {
    doc: finalDoc,
    notes: combinedNotes,
    migration: finalMigration,
    ...(finalBackup ? { backup: finalBackup } : {}),
    ...(migrated.warnings.length > 0 ? { warnings: migrated.warnings } : {}),
    ...(migrated.forwardCompatibilityWarning ? { forwardCompatibilityWarning: migrated.forwardCompatibilityWarning } : {}),
  };
}

/** A .bcad file read: its blobs into the store, its document checked/migrated (engine/migrate.ts + schemaMigration.ts), and isolated `plugins/<plugin-id>/` payloads preserved. */
export async function readStudioFile(
  bytes: Uint8Array,
  options?: ReadStudioFileOptions,
): Promise<ReadStudioFileSuccess | { error: string }> {
  let decoded: DecodedStudioContainer;
  try { decoded = await decodeStudioContainer(bytes); }
  catch (e) {
    // (A container's own refusal keeps its code in front: "[CONTAINER_DAMAGED] This model file could not be read: …".)
    if (isRefusal(e)) return { error: `[${e.code}] This model file could not be read: ${e.message.slice(e.code.length + 3)}.` };
    return { error: `This model file could not be read: ${e instanceof Error ? e.message : String(e)}.` };
  }
  const read = readStudioTextWithOpenMigration(decoded.text, options);
  if ('error' in read) return read;
  const missing = missingBlobs(read.doc);
  if (missing.length) return { error: `This model names mesh data it does not hold (${missing.length} array${missing.length > 1 ? 's' : ''}): it was saved incompletely.` };
  const docWithPlugins = decoded.pluginEntries.length > 0
    ? withPluginNamespaceEntries(read.doc, decoded.pluginEntries)
    : read.doc;
  return { ...read, doc: docWithPlugins };
}

/** Decode a .bcad file and hydrate any matching instant-open `display-mesh-cache` chunk and preserved `plugins/<plugin-id>/` entries. */
export async function readStudioFileWithCache(
  bytes: Uint8Array,
  options?: ReadStudioFileOptions,
): Promise<(ReadStudioFileSuccess & { cachedBodies?: BodyResult[]; pluginEntries?: readonly PluginNamespaceEntrySummary[] }) | { error: string }> {
  let decoded: DecodedStudioContainer;
  try { decoded = await decodeStudioContainer(bytes); }
  catch (e) {
    if (isRefusal(e)) return { error: `[${e.code}] This model file could not be read: ${e.message.slice(e.code.length + 3)}.` };
    return { error: `This model file could not be read: ${e instanceof Error ? e.message : String(e)}.` };
  }
  const read = readStudioTextWithOpenMigration(decoded.text, options);
  if ('error' in read) return read;
  const missing = missingBlobs(read.doc);
  if (missing.length) return { error: `This model names mesh data it does not hold (${missing.length} array${missing.length > 1 ? 's' : ''}): it was saved incompletely.` };
  const docWithPlugins = decoded.pluginEntries.length > 0
    ? withPluginNamespaceEntries(read.doc, decoded.pluginEntries)
    : read.doc;
  const snapshot = decoded.meshCacheBytes ? decodeDisplayMeshSnapshot(decoded.meshCacheBytes, docWithPlugins) : null;
  return {
    ...read,
    doc: docWithPlugins,
    ...(snapshot ? { cachedBodies: snapshot.bodies } : {}),
    ...(decoded.pluginEntries.length > 0 ? { pluginEntries: listPluginNamespaceEntries(docWithPlugins) } : {}),
  };
}

export interface SaveStudioFileWithTrustedCacheOptions {
  readonly cache?: CacheSaveMode;
  readonly cacheStore?: TrustedGeometryCacheStore;
  readonly snapshot?: CadPartSnapshot;
  readonly cachedBodies?: readonly BodyResult[];
  readonly trustIdentity?: Partial<TrustedCacheIdentity>;
  readonly pluginEntries?: readonly PluginNamespaceEntry[];
}

export interface SaveStudioFileWithTrustedCacheResult {
  readonly bytes: Uint8Array;
  readonly fileSha256: string;
  readonly cacheMode: CacheSaveMode;
  readonly containerFormat: 'bcadpack' | 'json';
  readonly trustKey: TrustedCacheKey;
  readonly cachedBodyCount: number;
  readonly adoptable: boolean;
  readonly nonAdoptableReason?: string;
  readonly pluginEntries: readonly PluginNamespaceEntrySummary[];
}

/**
 * Save a `StudioDoc` with explicit cache mode (`'embedded' | 'store' | 'none'`) and deterministic byte output (#3869).
 * - `'embedded'`: embeds exact `cache/model.json` + `cache/bodies.bin` inside the `.bcad` file.
 * - `'store'`: writes cache ONLY to `cacheStore` (deduplicating bodies by SHA-256) and writes pure design definition to `.bcad` (100% reproducible SHA-256).
 * - `'none'`: writes pure design definition with no cache.
 */
export async function saveStudioFileWithTrustedCache(
  doc: StudioDoc,
  options: SaveStudioFileWithTrustedCacheOptions = {},
): Promise<SaveStudioFileWithTrustedCacheResult> {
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

  const encodeOpts: EncodeStudioFileOptions = {
    cache: cacheMode,
    cacheStore: options.cacheStore,
    trustedCache: bundle,
    trustIdentity: options.trustIdentity,
    cachedBodies: cacheMode === 'embedded' ? options.cachedBodies : undefined,
    pluginEntries: options.pluginEntries,
  };

  const bytes = encodeStudioFile(doc, encodeOpts);
  const mergedPlugins = mergePluginNamespaceEntries(getPluginNamespaceEntries(doc), options.pluginEntries);
  return {
    bytes,
    fileSha256: sha256Hex(bytes),
    cacheMode,
    containerFormat: isContainer(bytes) ? 'bcadpack' : 'json',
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

export interface OpenStudioFileWithTrustedCacheOptions extends ReadStudioFileOptions {
  readonly cacheStore?: TrustedGeometryCacheStore;
  readonly trustIdentity?: Partial<TrustedCacheIdentity>;
  readonly evalOptions?: CadPartEvaluationOptions;
}

export type OpenStudioFileWithTrustedCacheResult =
  | {
      readonly ok: true;
      readonly doc: StudioDoc;
      readonly notes: readonly string[];
      readonly state: TrustedModelState;
      readonly pluginEntries: readonly PluginNamespaceEntrySummary[];
      readonly migration?: StudioDocMigrationResult;
      readonly backup?: BcadBackupSnapshot;
      readonly warnings?: readonly BcadMigrationWarning[];
      readonly forwardCompatibilityWarning?: string;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

/**
 * Open a `.bcad` file (JSON, `BCADPACK`, or deterministic ZIP) using the 3-tier lookup order (#3869):
 *   1. Embedded container trusted cache (`cache/model.json` + `cache/bodies.bin`),
 *   2. Local content-addressed `cacheStore`,
 *   3. Deterministic cold full rebuild (`partSnapshot(doc)`).
 * Preserves all `plugins/<plugin-id>/` payloads onto the returned `doc` regardless of plugin state.
 */
export async function openStudioFileWithTrustedCache(
  bytes: Uint8Array,
  options: OpenStudioFileWithTrustedCacheOptions = {},
): Promise<OpenStudioFileWithTrustedCacheResult> {
  let decoded: DecodedStudioContainer;
  try {
    decoded = await decodeStudioContainer(bytes);
  } catch (e) {
    if (isRefusal(e)) return { ok: false, error: `[${e.code}] This model file could not be read: ${e.message.slice(e.code.length + 3)}.` };
    return { ok: false, error: `This model file could not be read: ${e instanceof Error ? e.message : String(e)}.` };
  }
  const read = readStudioTextWithOpenMigration(decoded.text, options);
  if ('error' in read) return { ok: false, error: read.error };
  const missing = missingBlobs(read.doc);
  if (missing.length) {
    return { ok: false, error: `This model names mesh data it does not hold (${missing.length} array${missing.length > 1 ? 's' : ''}): it was saved incompletely.` };
  }

  const doc = decoded.pluginEntries.length > 0
    ? withPluginNamespaceEntries(read.doc, decoded.pluginEntries)
    : read.doc;
  const pluginEntries = listPluginNamespaceEntries(doc);
  const trustKey = computeTrustedCacheKey(doc, options.trustIdentity);
  let fallbackReason: string | undefined;

  // Tier 1: Embedded container cache
  if (decoded.trustedCacheCorruptedReason) {
    fallbackReason = decoded.trustedCacheCorruptedReason;
  } else if (decoded.trustedCache) {
    const attempt = adoptTrustedGeometryCache(doc, decoded.trustedCache, {
      identity: options.trustIdentity,
      evalOptions: options.evalOptions,
    });
    if (attempt.adopted) {
      return {
        ok: true,
        doc,
        notes: read.notes,
        pluginEntries,
        ...(read.migration ? { migration: read.migration } : {}),
        ...(read.backup ? { backup: read.backup } : {}),
        ...(read.warnings ? { warnings: read.warnings } : {}),
        ...(read.forwardCompatibilityWarning ? { forwardCompatibilityWarning: read.forwardCompatibilityWarning } : {}),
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

  // Tier 2: Local content-addressed cache store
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
          ...(read.migration ? { migration: read.migration } : {}),
          ...(read.backup ? { backup: read.backup } : {}),
          ...(read.warnings ? { warnings: read.warnings } : {}),
          ...(read.forwardCompatibilityWarning ? { forwardCompatibilityWarning: read.forwardCompatibilityWarning } : {}),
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

  // Tier 3: Cold deterministic full rebuild
  const coldSnapshot = partSnapshot(doc);
  const kindById = new Map(coldSnapshot.document.features.map(f => [f.id, f.kind]));
  let stepReparsedCount = 0;
  for (const fid of coldSnapshot.recomputation.evaluated) {
    if (kindById.get(fid) === 'import') stepReparsedCount++;
  }
  const meshSnap = decoded.meshCacheBytes ? decodeDisplayMeshSnapshot(decoded.meshCacheBytes, doc) : null;
  return {
    ok: true,
    doc,
    notes: read.notes,
    pluginEntries,
    ...(read.migration ? { migration: read.migration } : {}),
    ...(read.backup ? { backup: read.backup } : {}),
    ...(read.warnings ? { warnings: read.warnings } : {}),
    ...(read.forwardCompatibilityWarning ? { forwardCompatibilityWarning: read.forwardCompatibilityWarning } : {}),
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

// Raw snapshot admission is distinct from a reader's normalized/defaulted result.
function rawDocument(input: unknown): StudioDoc {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw refusal('CONTAINER_DAMAGED', 'the snapshot has no document');
  const raw = input as Record<string, unknown>;
  if (raw.format !== 'barocss-cad-model' || raw.units !== 'mm' || typeof raw.schema !== 'number' || !Number.isInteger(raw.schema) || raw.schema < 1 || raw.schema > 4 || !Array.isArray(raw.nodes) || !raw.parameters || typeof raw.parameters !== 'object' || Array.isArray(raw.parameters) || Object.values(raw.parameters).some(v => typeof v !== 'number' || !Number.isFinite(v))) throw refusal('CONTAINER_DAMAGED', 'the snapshot is not a supported millimetre Model document');
  assertSavedDrawingDocument(raw);
  assertRouteBundleDocument(raw);
  const doc = raw as unknown as StudioDoc;
  // Reuse all existing node/connector/ownership checks without changing the original canonical document.
  const checked = readStudioDocValue(structuredClone(doc));
  if ('error' in checked) throw refusal('CONTAINER_DAMAGED', `the snapshot document is not admitted: ${checked.error}`);
  return doc;
}
function snapshotDocument(input: unknown, expectedKey: string): StudioDoc {
  if (typeof expectedKey !== 'string' || fnv64(canonical(input)) !== expectedKey) throw refusal('VERSION_LOG', 'the raw snapshot does not match its canonical content key');
  return rawDocument(input);
}
/** Save the original canonical document under its original key; this does not promise original file bytes. */
export function encodeStudioSnapshot(doc: StudioDoc, expectedKey: string): Uint8Array {
  const checked = snapshotDocument(doc, expectedKey);
  const shellCornerProblem = shellCornerSaveProblem(checked);
  if (shellCornerProblem) throw refusal('VALUE', shellCornerProblem);
  return encodeDocumentWithReport(checked, storeAssembly(checked)).bytes;
}
/** Raw snapshot only: key before admission, unchanged fields after admission. Original bytes belong to the caller. */
export async function readStudioSnapshot(bytes: Uint8Array, expectedKey: string): Promise<{ doc: StudioDoc; notes: string[] } | { error: string }> {
  try {
    const { text } = await decodeStudioFile(bytes), doc = snapshotDocument(loadAssembly(JSON.parse(text)), expectedKey), missing = missingBlobs(doc);
    if (missing.length) return { error: `The snapshot is missing ${missing.length} mesh arrays.` };
    return { doc, notes: [] };
  } catch (cause) { return { error: cause instanceof Error ? cause.message : String(cause) }; }
}
/** Explicit detached import, not snapshot-key authentication and not document migration. */
export async function readStudioWorkingCopy(bytes: Uint8Array): Promise<{ doc: StudioDoc; notes: string[] } | { error: string }> {
  try {
    const { text } = await decodeStudioFile(bytes), doc = rawDocument(loadAssembly(JSON.parse(text))), missing = missingBlobs(doc);
    if (missing.length) return { error: `The working-copy file is missing ${missing.length} mesh arrays.` };
    return { doc: structuredClone(doc), notes: [] };
  } catch (cause) { return { error: cause instanceof Error ? cause.message : String(cause) }; }
}
