// Trusted Lossless Geometry Cache & Content-Addressed Body Store (#3869).
//
// Guarantees:
// 1. Trust-key integrity: adoption requires exact match of
//    (documentSha256, kernelVersion, buildCommitSha, evaluatorTarget, platform).
//    Any 1-byte mismatch immediately rejects adoption and falls back to cold rebuild.
// 2. Lossless B-Rep principle: only strict-valid exact analytic/NURBS B-Reps are adoptable;
//    lossy/facet/approximate bodies mark their checkpoint `adoptable: false`.
// 3. Content-addressed body deduplication (`cache/bodies.bin`, magic `BCADBODY` v1):
//    each unique canonical exact B-Rep is hashed by SHA-256 and stored once, verified on read.
// 4. Deterministic bytes: zero timestamps, zero wall-time/duration metadata, sorted records.
import {
  exportPartTrustedCheckpoints,
  hydrateCadPartFromCheckpoints,
  isExactAdoptableBrep,
  reevaluate,
  type Brep,
  type CadPartCosmeticThread,
  type CadPartEvaluationOptions,
  type CadPartFeature,
  type CadPartOutput,
  type CadPartSnapshot,
  type PartTrustedCheckpoint,
  type PartTrustedCheckpointExport,
  type PartTrustedCheckpointPart,
} from '@barocss/cad';
import { withIds } from '../doc/ids';
import type { StudioDoc } from '../doc/types';
import { canonical } from '../util/revision';
import { sha256Hex, sha256Text } from '../util/sha256';
import { storeAssembly } from './assemblyFile';
import type { BodyResult } from './evaluate';
import { decodeDisplayMeshSnapshot, encodeDisplayMeshSnapshot } from './meshSnapshot';
import { bodyKeyOf, partSnapshot, toPartDocument } from './part';

const BODY_BIN_MAGIC = 'BCADBODY';
const BODY_BIN_VERSION = 1;
const PAD8 = (n: number): number => Math.ceil(n / 8) * 8;
const ENCODER = new TextEncoder();
const DECODER = new TextDecoder('utf-8', { fatal: true });
const HEX64_RE = /^[0-9a-f]{64}$/;

/** Persistence mode for the trusted warm geometry cache across API, CLI, and MCP (#3869). */
export type CacheSaveMode = 'embedded' | 'store' | 'none';

/** Kernel/build identity bound into every trusted cache trust key. */
export interface TrustedCacheIdentity {
  readonly kernelVersion: string;
  readonly buildCommitSha: string;
  readonly evaluatorTarget: string;
  readonly platform: string;
}

/** Complete integrity key required to match 100% before a warm cache may be adopted. */
export interface TrustedCacheKey extends TrustedCacheIdentity {
  readonly documentSha256: string;
}

/** Default deterministic runtime identity for `@barocss/cad-model` trusted caches. */
export const DEFAULT_TRUSTED_CACHE_IDENTITY: TrustedCacheIdentity = Object.freeze({
  kernelVersion: '0.5.117',
  buildCommitSha: '0.5.117-main',
  evaluatorTarget: 'barocss-cad-ts',
  platform: 'portable',
});

export function resolveTrustedCacheIdentity(override?: Partial<TrustedCacheIdentity>): TrustedCacheIdentity {
  return Object.freeze({
    kernelVersion: override?.kernelVersion ?? DEFAULT_TRUSTED_CACHE_IDENTITY.kernelVersion,
    buildCommitSha: override?.buildCommitSha ?? DEFAULT_TRUSTED_CACHE_IDENTITY.buildCommitSha,
    evaluatorTarget: override?.evaluatorTarget ?? DEFAULT_TRUSTED_CACHE_IDENTITY.evaluatorTarget,
    platform: override?.platform ?? DEFAULT_TRUSTED_CACHE_IDENTITY.platform,
  });
}

/** Validate a `CacheSaveMode` string value. */
export function isValidCacheSaveMode(v: unknown): v is CacheSaveMode {
  return v === 'embedded' || v === 'store' || v === 'none';
}

/**
 * Compute the canonical normalized SHA-256 digest of a `StudioDoc` (64 hex chars).
 * Ignores non-schema Symbols (such as preserved `plugins/<plugin-id>/` payloads) and sorts all keys
 * so semantically identical documents always yield identical digests.
 */
export function computeDocumentSha256(doc: StudioDoc): string {
  return sha256Text(canonical(storeAssembly(doc)));
}

/** Build the complete `TrustedCacheKey` for `doc` under `identity`. */
export function computeTrustedCacheKey(
  doc: StudioDoc,
  identity?: Partial<TrustedCacheIdentity>,
): TrustedCacheKey {
  const id = resolveTrustedCacheIdentity(identity);
  return Object.freeze({
    documentSha256: computeDocumentSha256(doc),
    kernelVersion: id.kernelVersion,
    buildCommitSha: id.buildCommitSha,
    evaluatorTarget: id.evaluatorTarget,
    platform: id.platform,
  });
}

/** Content-addressed lookup key for storing/fetching a manifest in a `TrustedGeometryCacheStore`. */
export function trustedManifestKey(trustKey: TrustedCacheKey): string {
  return sha256Text(canonical(trustKey));
}

/** Entry in `cache/model.json`'s `bodyTable` referencing one deduplicated exact body in `cache/bodies.bin`. */
export interface TrustedCacheBodyTableEntry {
  readonly index: number;
  readonly sha256: string;
  readonly byteLength: number;
  readonly exact: true;
}

export interface TrustedCacheCheckpointPartRef {
  readonly bodyIndex: number;
  readonly bodySha256: string;
  readonly cosmeticThreads?: readonly CadPartCosmeticThread[];
}

/** Per-feature checkpoint stored inside `cache/model.json` (zero timestamps / wall times). */
export interface TrustedCacheFeatureCheckpoint {
  readonly featureId: string;
  readonly featureIndex: number;
  readonly kind: CadPartFeature['kind'];
  readonly dependencies: readonly string[];
  readonly inputDeps: readonly string[];
  readonly memoKey: string;
  readonly featureFingerprint: string;
  readonly resultKind: PartTrustedCheckpoint['resultKind'];
  readonly adoptable: boolean;
  readonly nonAdoptableReason?: string;
  /** SHA-256 of the raw STEP payload when `kind === 'import'`, enabling zero-reparse verification. */
  readonly stepBlobSha256?: string;
  readonly parts?: readonly TrustedCacheCheckpointPartRef[];
  readonly sketch?: PartTrustedCheckpoint['sketch'];
  readonly plane?: PartTrustedCheckpoint['plane'];
  readonly curve?: PartTrustedCheckpoint['curve'];
  readonly faceNames?: readonly string[];
  readonly edgeNames?: readonly string[];
}

export interface TrustedCacheOutputEntry {
  readonly outputId: string;
  readonly bodyKey: string;
  readonly featureId: string;
  readonly bodyIndex: number;
  readonly bodySha256: string;
  readonly exact: true;
  readonly faceNames: readonly string[];
  readonly edgeNames: readonly string[];
}

/** Deterministic `cache/model.json` manifest (schemaVersion 1). */
export interface TrustedCacheModelManifest {
  readonly schemaVersion: 1;
  readonly trustKey: TrustedCacheKey;
  readonly adoptable: boolean;
  readonly nonAdoptableReason?: string;
  readonly bodyTable: readonly TrustedCacheBodyTableEntry[];
  readonly checkpoints: readonly TrustedCacheFeatureCheckpoint[];
  readonly consumed: Readonly<Record<string, 'all' | readonly number[]>>;
  readonly outputs: readonly TrustedCacheOutputEntry[];
  readonly hasDisplayMeshCache?: boolean;
}

/** Complete serialized trusted warm cache artifact (`cache/model.json` + `cache/bodies.bin` + optional mesh cache). */
export interface TrustedCacheBundle {
  readonly manifest: TrustedCacheModelManifest;
  readonly modelJson: Uint8Array;
  readonly modelSha256: string;
  readonly bodiesBin: Uint8Array;
  readonly bodiesSha256: string;
  readonly displayMeshCache?: Uint8Array;
}

/** Raw bytes representation extracted from a container or local store prior to verification. */
export interface RawTrustedCachePayload {
  readonly modelJson: Uint8Array;
  readonly bodiesBin: Uint8Array;
  readonly displayMeshCache?: Uint8Array;
}

/** Content-addressed local cache store shared across documents and revisions (#3869). */
export interface TrustedGeometryCacheStore {
  putBody(sha256: string, bytes: Uint8Array): void;
  getBody(sha256: string): Uint8Array | null;
  hasBody(sha256: string): boolean;
  putManifest(manifestKey: string, manifestBytes: Uint8Array): void;
  getManifest(manifestKey: string): Uint8Array | null;
  putDisplayMesh?(manifestKey: string, meshBytes: Uint8Array): void;
  getDisplayMesh?(manifestKey: string): Uint8Array | null;
  stats(): { readonly bodyCount: number; readonly manifestCount: number; readonly totalBodyBytes: number };
}

/** In-memory content-addressed cache store (browser & Node safe, verifies SHA-256 on every read). */
export class MemoryTrustedCacheStore implements TrustedGeometryCacheStore {
  private readonly bodies = new Map<string, Uint8Array>();
  private readonly manifests = new Map<string, Uint8Array>();
  private readonly meshes = new Map<string, Uint8Array>();

  putBody(sha256: string, bytes: Uint8Array): void {
    if (!HEX64_RE.test(sha256)) throw new Error(`[VALUE] Invalid body sha256 "${sha256}".`);
    if (this.bodies.has(sha256)) return;
    const copy = new Uint8Array(bytes);
    if (sha256Hex(copy) !== sha256) {
      throw new Error(`[CONTAINER_DAMAGED] Body bytes do not match sha256 ${sha256.slice(0, 12)}…`);
    }
    this.bodies.set(sha256, copy);
  }

  getBody(sha256: string): Uint8Array | null {
    if (!HEX64_RE.test(sha256)) return null;
    const stored = this.bodies.get(sha256);
    if (!stored) return null;
    if (sha256Hex(stored) !== sha256) return null;
    return new Uint8Array(stored);
  }

  hasBody(sha256: string): boolean {
    return this.bodies.has(sha256);
  }

  putManifest(manifestKey: string, manifestBytes: Uint8Array): void {
    if (!HEX64_RE.test(manifestKey)) throw new Error(`[VALUE] Invalid manifest key "${manifestKey}".`);
    this.manifests.set(manifestKey, new Uint8Array(manifestBytes));
  }

  getManifest(manifestKey: string): Uint8Array | null {
    const stored = this.manifests.get(manifestKey);
    return stored ? new Uint8Array(stored) : null;
  }

  putDisplayMesh(manifestKey: string, meshBytes: Uint8Array): void {
    if (!HEX64_RE.test(manifestKey)) return;
    this.meshes.set(manifestKey, new Uint8Array(meshBytes));
  }

  getDisplayMesh(manifestKey: string): Uint8Array | null {
    const stored = this.meshes.get(manifestKey);
    return stored ? new Uint8Array(stored) : null;
  }

  stats(): { readonly bodyCount: number; readonly manifestCount: number; readonly totalBodyBytes: number } {
    let totalBodyBytes = 0;
    for (const b of this.bodies.values()) totalBodyBytes += b.byteLength;
    return {
      bodyCount: this.bodies.size,
      manifestCount: this.manifests.size,
      totalBodyBytes,
    };
  }
}

/**
 * Encode a deduplicated set of exact canonical B-Rep byte payloads into deterministic `cache/bodies.bin`
 * (`BCADBODY` v1, records canonically sorted by SHA-256, 8-byte aligned).
 */
export function encodeTrustedBodiesBin(
  bodiesBySha256: ReadonlyMap<string, Uint8Array>,
): {
  readonly bytes: Uint8Array;
  readonly table: readonly TrustedCacheBodyTableEntry[];
  readonly indexBySha256: ReadonlyMap<string, number>;
} {
  const sortedHashes = [...bodiesBySha256.keys()].sort();
  const table: TrustedCacheBodyTableEntry[] = [];
  const indexBySha256 = new Map<string, number>();
  let totalSize = 16; // magic(8) + version(4) + count(4)

  for (let i = 0; i < sortedHashes.length; i++) {
    const hash = sortedHashes[i];
    const payload = bodiesBySha256.get(hash)!;
    if (!HEX64_RE.test(hash)) {
      throw new Error(`[VALUE] Invalid body sha256 "${hash}".`);
    }
    table.push({ index: i, sha256: hash, byteLength: payload.byteLength, exact: true });
    indexBySha256.set(hash, i);
    totalSize += 64 + 8 + PAD8(payload.byteLength);
  }

  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);
  out.set(ENCODER.encode(BODY_BIN_MAGIC), 0);
  view.setUint32(8, BODY_BIN_VERSION, true);
  view.setUint32(12, sortedHashes.length, true);

  let at = 16;
  for (let i = 0; i < sortedHashes.length; i++) {
    const hash = sortedHashes[i];
    const payload = bodiesBySha256.get(hash)!;
    out.set(ENCODER.encode(hash), at);
    at += 64;
    view.setUint32(at, payload.byteLength, true);
    view.setUint32(at + 4, 1, true); // bit 0 = exact B-Rep
    at += 8;
    out.set(payload, at);
    at += PAD8(payload.byteLength);
  }

  return { bytes: out, table, indexBySha256 };
}

export type DecodeTrustedBodiesBinResult =
  | {
      readonly ok: true;
      readonly records: readonly { readonly sha256: string; readonly bytes: Uint8Array; readonly exact: boolean }[];
      readonly bySha256: ReadonlyMap<string, Uint8Array>;
    }
  | { readonly ok: false; readonly reason: string };

/** Decode and SHA-256-verify every body record in `cache/bodies.bin`. */
export function decodeTrustedBodiesBin(bytes: Uint8Array): DecodeTrustedBodiesBinResult {
  if (bytes.byteLength < 16) return { ok: false, reason: 'bodies-bin-truncated' };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let magic: string;
  try {
    magic = DECODER.decode(bytes.subarray(0, 8));
  } catch {
    return { ok: false, reason: 'bodies-bin-bad-magic' };
  }
  if (magic !== BODY_BIN_MAGIC) return { ok: false, reason: 'bodies-bin-bad-magic' };
  const version = view.getUint32(8, true);
  if (version !== BODY_BIN_VERSION) return { ok: false, reason: `bodies-bin-unsupported-version:${version}` };
  const count = view.getUint32(12, true);

  const records: { readonly sha256: string; readonly bytes: Uint8Array; readonly exact: boolean }[] = [];
  const bySha256 = new Map<string, Uint8Array>();
  let at = 16;

  for (let i = 0; i < count; i++) {
    if (at + 72 > bytes.byteLength) return { ok: false, reason: `bodies-bin-record-truncated:${i}` };
    let hash: string;
    try {
      hash = DECODER.decode(bytes.subarray(at, at + 64));
    } catch {
      return { ok: false, reason: `bodies-bin-bad-hash:${i}` };
    }
    if (!HEX64_RE.test(hash)) return { ok: false, reason: `bodies-bin-bad-hash:${i}` };
    const byteLength = view.getUint32(at + 64, true);
    const flags = view.getUint32(at + 68, true);
    at += 72;
    const remaining = bytes.byteLength - at;
    if (byteLength > remaining) return { ok: false, reason: `bodies-bin-payload-oob:${i}` };
    const paddedLen = PAD8(byteLength);
    if (paddedLen > remaining) return { ok: false, reason: `bodies-bin-payload-oob:${i}` };
    const payload = new Uint8Array(bytes.subarray(at, at + byteLength));
    at += paddedLen;
    if (sha256Hex(payload) !== hash) {
      return { ok: false, reason: `body-sha256-mismatch:${hash.slice(0, 12)}` };
    }
    records.push({ sha256: hash, bytes: payload, exact: (flags & 1) === 1 });
    bySha256.set(hash, payload);
  }

  if (at !== bytes.byteLength) return { ok: false, reason: 'bodies-bin-trailing-bytes' };
  return { ok: true, records, bySha256 };
}

export interface BuildTrustedGeometryCacheOptions {
  readonly snapshot?: CadPartSnapshot;
  readonly identity?: Partial<TrustedCacheIdentity>;
  readonly cachedBodies?: readonly BodyResult[];
  readonly evalOptions?: CadPartEvaluationOptions;
}

/**
 * Build a deterministic, content-addressed trusted warm geometry cache bundle (`cache/model.json` +
 * `cache/bodies.bin`) from `doc` (or an already-evaluated `CadPartSnapshot`).
 * Non-exact / lossy bodies mark their checkpoint `adoptable: false` and are never baked as adoptable.
 */
export function buildTrustedGeometryCache(
  doc: StudioDoc,
  options: BuildTrustedGeometryCacheOptions = {},
): TrustedCacheBundle {
  const trustKey = computeTrustedCacheKey(doc, options.identity);
  const partDoc = toPartDocument(doc);
  const snapshot = options.snapshot ?? partSnapshot(doc);
  const exported = exportPartTrustedCheckpoints(snapshot);

  const bodiesBySha256 = new Map<string, Uint8Array>();
  const featureById = new Map(partDoc.features.map(f => [f.id, f]));

  // First pass: collect & deduplicate canonical exact B-Rep payloads by SHA-256.
  const partHashesByFeature = new Map<string, readonly { readonly sha256: string; readonly brep: Brep; readonly cosmeticThreads?: readonly CadPartCosmeticThread[] }[]>();
  for (const cp of exported.checkpoints) {
    if (cp.resultKind !== 'solid' || !cp.adoptable || !cp.parts) continue;
    const refs: { readonly sha256: string; readonly brep: Brep; readonly cosmeticThreads?: readonly CadPartCosmeticThread[] }[] = [];
    for (const p of cp.parts) {
      const encoded = ENCODER.encode(canonical(p.brep));
      const hash = sha256Hex(encoded);
      if (!bodiesBySha256.has(hash)) {
        bodiesBySha256.set(hash, encoded);
      }
      refs.push({
        sha256: hash,
        brep: p.brep,
        ...(p.cosmeticThreads?.length ? { cosmeticThreads: p.cosmeticThreads } : {}),
      });
    }
    partHashesByFeature.set(cp.featureId, refs);
  }

  const encodedBin = encodeTrustedBodiesBin(bodiesBySha256);
  const checkpoints: TrustedCacheFeatureCheckpoint[] = exported.checkpoints.map((cp, idx) => {
    const feat = featureById.get(cp.featureId) as { kind?: string; step?: unknown } | undefined;
    const stepBlobSha256 = feat?.kind === 'import' && typeof feat.step === 'string'
      ? sha256Text(feat.step)
      : undefined;
    const partRefs = partHashesByFeature.get(cp.featureId);
    const faceNames: string[] = [];
    const edgeNames: string[] = [];
    if (partRefs) {
      for (const pr of partRefs) {
        for (const face of pr.brep.faces) if (face.name) faceNames.push(face.name);
        for (const edge of pr.brep.edges) if (edge.name) edgeNames.push(edge.name);
      }
    }
    return {
      featureId: cp.featureId,
      featureIndex: idx,
      kind: cp.kind,
      dependencies: cp.dependencies,
      inputDeps: cp.inputDeps,
      memoKey: cp.memoKey,
      featureFingerprint: sha256Text(cp.memoKey),
      resultKind: cp.resultKind,
      adoptable: cp.adoptable,
      ...(cp.nonAdoptableReason ? { nonAdoptableReason: cp.nonAdoptableReason } : {}),
      ...(stepBlobSha256 ? { stepBlobSha256 } : {}),
      ...(partRefs
        ? {
            parts: partRefs.map(pr => ({
              bodyIndex: encodedBin.indexBySha256.get(pr.sha256)!,
              bodySha256: pr.sha256,
              ...(pr.cosmeticThreads ? { cosmeticThreads: pr.cosmeticThreads } : {}),
            })),
          }
        : {}),
      ...(cp.sketch ? { sketch: cp.sketch } : {}),
      ...(cp.plane ? { plane: cp.plane } : {}),
      ...(cp.curve ? { curve: cp.curve } : {}),
      ...(faceNames.length ? { faceNames } : {}),
      ...(edgeNames.length ? { edgeNames } : {}),
    };
  });

  const outputs: TrustedCacheOutputEntry[] = [];
  if (exported.adoptable) {
    for (const out of snapshot.outputs) {
      const encoded = ENCODER.encode(canonical(out.brep));
      const hash = sha256Hex(encoded);
      const bodyIndex = encodedBin.indexBySha256.get(hash);
      if (bodyIndex === undefined) continue;
      outputs.push({
        outputId: out.id,
        bodyKey: bodyKeyOf(out.id, doc.nodes),
        featureId: out.feature,
        bodyIndex,
        bodySha256: hash,
        exact: true,
        faceNames: out.brep.faces.map(f => f.name).filter((n): n is string => typeof n === 'string'),
        edgeNames: out.brep.edges.map(e => e.name).filter((n): n is string => typeof n === 'string'),
      });
    }
  }

  const displayMeshCache = options.cachedBodies?.length
    ? encodeDisplayMeshSnapshot(options.cachedBodies, withIds(doc))
    : undefined;

  const manifest: TrustedCacheModelManifest = {
    schemaVersion: 1,
    trustKey,
    adoptable: exported.adoptable,
    ...(exported.nonAdoptableReason ? { nonAdoptableReason: exported.nonAdoptableReason } : {}),
    bodyTable: encodedBin.table,
    checkpoints,
    consumed: exported.consumed,
    outputs,
    ...(displayMeshCache ? { hasDisplayMeshCache: true } : {}),
  };

  const modelJson = ENCODER.encode(canonical(manifest));
  return {
    manifest,
    modelJson,
    modelSha256: sha256Hex(modelJson),
    bodiesBin: encodedBin.bytes,
    bodiesSha256: sha256Hex(encodedBin.bytes),
    ...(displayMeshCache ? { displayMeshCache } : {}),
  };
}

/** Write a `TrustedCacheBundle` into a local content-addressed `TrustedGeometryCacheStore` (deduplicating bodies by SHA-256). */
export function writeTrustedCacheToStore(
  store: TrustedGeometryCacheStore,
  bundle: TrustedCacheBundle,
): { readonly manifestKey: string; readonly bodiesWritten: number; readonly bodiesDeduplicated: number } {
  const decoded = decodeTrustedBodiesBin(bundle.bodiesBin);
  if (!decoded.ok) {
    throw new Error(`[CONTAINER_DAMAGED] Cannot store invalid bodies.bin: ${decoded.reason}`);
  }
  let bodiesWritten = 0;
  let bodiesDeduplicated = 0;
  for (const rec of decoded.records) {
    if (store.hasBody(rec.sha256)) {
      bodiesDeduplicated++;
    } else {
      store.putBody(rec.sha256, rec.bytes);
      bodiesWritten++;
    }
  }
  const mKey = trustedManifestKey(bundle.manifest.trustKey);
  store.putManifest(mKey, bundle.modelJson);
  if (bundle.displayMeshCache && store.putDisplayMesh) {
    store.putDisplayMesh(mKey, bundle.displayMeshCache);
  }
  return { manifestKey: mKey, bodiesWritten, bodiesDeduplicated };
}

/** Look up and reassemble a `RawTrustedCachePayload` from a local `TrustedGeometryCacheStore` by `trustKey`. */
export function readTrustedCacheFromStore(
  store: TrustedGeometryCacheStore,
  trustKey: TrustedCacheKey,
): RawTrustedCachePayload | null {
  const mKey = trustedManifestKey(trustKey);
  const modelJson = store.getManifest(mKey);
  if (!modelJson) return null;
  let manifest: TrustedCacheModelManifest;
  try {
    manifest = JSON.parse(DECODER.decode(modelJson)) as TrustedCacheModelManifest;
  } catch {
    return null;
  }
  if (!manifest || manifest.schemaVersion !== 1 || !Array.isArray(manifest.bodyTable)) return null;

  const bodiesBySha256 = new Map<string, Uint8Array>();
  for (const entry of manifest.bodyTable) {
    if (!entry || typeof entry.sha256 !== 'string' || !HEX64_RE.test(entry.sha256)) return null;
    const bodyBytes = store.getBody(entry.sha256);
    if (!bodyBytes || bodyBytes.byteLength !== entry.byteLength) return null;
    bodiesBySha256.set(entry.sha256, bodyBytes);
  }
  const { bytes: bodiesBin } = encodeTrustedBodiesBin(bodiesBySha256);
  const displayMeshCache = store.getDisplayMesh?.(mKey) ?? undefined;
  return {
    modelJson,
    bodiesBin,
    ...(displayMeshCache ? { displayMeshCache } : {}),
  };
}

export type TrustedCacheRejectionReason =
  | 'manifest-parse-failed'
  | 'unsupported-schema-version'
  | 'document-digest-mismatch'
  | 'kernel-version-mismatch'
  | 'build-commit-mismatch'
  | 'evaluator-target-mismatch'
  | 'platform-mismatch'
  | 'non-adoptable-checkpoint'
  | 'bodies-bin-invalid'
  | 'body-table-mismatch'
  | 'step-blob-mismatch'
  | 'hydration-failed';

export type TrustedCacheAdoptionResult =
  | {
      readonly adopted: true;
      readonly trustKey: TrustedCacheKey;
      readonly manifest: TrustedCacheModelManifest;
      readonly snapshot: CadPartSnapshot;
      readonly evaluatedFeatures: readonly string[];
      readonly reusedFeatures: readonly string[];
      readonly stepReparsedCount: 0;
      readonly cachedBodies?: readonly BodyResult[];
    }
  | {
      readonly adopted: false;
      readonly trustKey: TrustedCacheKey;
      readonly reason: TrustedCacheRejectionReason;
      readonly detail: string;
    };

/**
 * Strictly verify and adopt a `RawTrustedCachePayload` for `doc`.
 * Rejects on ANY 1-byte mismatch in trustKey, body SHA-256, STEP blob SHA-256, or exactness check.
 */
export function adoptTrustedGeometryCache(
  doc: StudioDoc,
  payload: RawTrustedCachePayload,
  options: { readonly identity?: Partial<TrustedCacheIdentity>; readonly evalOptions?: CadPartEvaluationOptions } = {},
): TrustedCacheAdoptionResult {
  const expectedKey = computeTrustedCacheKey(doc, options.identity);
  const reject = (reason: TrustedCacheRejectionReason, detail: string): TrustedCacheAdoptionResult => ({
    adopted: false,
    trustKey: expectedKey,
    reason,
    detail,
  });

  let manifest: TrustedCacheModelManifest;
  try {
    manifest = JSON.parse(DECODER.decode(payload.modelJson)) as TrustedCacheModelManifest;
  } catch (err) {
    return reject('manifest-parse-failed', err instanceof Error ? err.message : String(err));
  }
  if (!manifest || typeof manifest !== 'object' || manifest.schemaVersion !== 1 || !manifest.trustKey) {
    return reject('unsupported-schema-version', `Unsupported cache manifest schemaVersion=${String(manifest?.schemaVersion)}`);
  }

  // Strict 5-field trust-key integrity gate
  const tk = manifest.trustKey;
  if (tk.documentSha256 !== expectedKey.documentSha256) {
    return reject('document-digest-mismatch', `Expected documentSha256 ${expectedKey.documentSha256.slice(0, 12)}…, got ${String(tk.documentSha256).slice(0, 12)}…`);
  }
  if (tk.kernelVersion !== expectedKey.kernelVersion) {
    return reject('kernel-version-mismatch', `Expected kernelVersion "${expectedKey.kernelVersion}", got "${String(tk.kernelVersion)}".`);
  }
  if (tk.buildCommitSha !== expectedKey.buildCommitSha) {
    return reject('build-commit-mismatch', `Expected buildCommitSha "${expectedKey.buildCommitSha}", got "${String(tk.buildCommitSha)}".`);
  }
  if (tk.evaluatorTarget !== expectedKey.evaluatorTarget) {
    return reject('evaluator-target-mismatch', `Expected evaluatorTarget "${expectedKey.evaluatorTarget}", got "${String(tk.evaluatorTarget)}".`);
  }
  if (tk.platform !== expectedKey.platform) {
    return reject('platform-mismatch', `Expected platform "${expectedKey.platform}", got "${String(tk.platform)}".`);
  }

  if (!manifest.adoptable) {
    return reject('non-adoptable-checkpoint', manifest.nonAdoptableReason ?? 'One or more checkpoints are non-adoptable.');
  }

  const decodedBodies = decodeTrustedBodiesBin(payload.bodiesBin);
  if (!decodedBodies.ok) {
    return reject('bodies-bin-invalid', decodedBodies.reason);
  }
  if (!Array.isArray(manifest.bodyTable) || manifest.bodyTable.length !== decodedBodies.records.length) {
    return reject('body-table-mismatch', 'bodyTable length does not match cache/bodies.bin record count.');
  }

  const parsedBrepsByIndex: Brep[] = new Array(manifest.bodyTable.length);
  for (let i = 0; i < manifest.bodyTable.length; i++) {
    const entry = manifest.bodyTable[i];
    const rec = decodedBodies.records[i];
    if (!entry || !rec || entry.index !== i || entry.sha256 !== rec.sha256 || entry.byteLength !== rec.bytes.byteLength || !entry.exact || !rec.exact) {
      return reject('body-table-mismatch', `bodyTable[${i}] failed integrity match against cache/bodies.bin.`);
    }
    let brep: Brep;
    try {
      brep = JSON.parse(DECODER.decode(rec.bytes)) as Brep;
    } catch (err) {
      return reject('bodies-bin-invalid', `Failed to decode body[${i}] JSON: ${err instanceof Error ? err.message : String(err)}`);
    }
    const exactCheck = isExactAdoptableBrep(brep);
    if (!exactCheck.exact) {
      return reject('non-adoptable-checkpoint', `Body[${i}] is not exact/adoptable: ${exactCheck.reason ?? 'unknown'}`);
    }
    parsedBrepsByIndex[i] = brep;
  }

  // Reconstruct PartTrustedCheckpointExport and verify every STEP import hash against doc.
  const partDoc = toPartDocument(doc);
  if (!Array.isArray(manifest.checkpoints) || manifest.checkpoints.length !== partDoc.features.length) {
    return reject('hydration-failed', 'Checkpoint count does not match document feature count.');
  }

  const reconstructed: PartTrustedCheckpoint[] = [];
  for (let i = 0; i < manifest.checkpoints.length; i++) {
    const cp = manifest.checkpoints[i];
    const feat = partDoc.features[i] as { id: string; kind: string; step?: unknown };
    if (!cp || !cp.adoptable) {
      return reject('non-adoptable-checkpoint', cp?.nonAdoptableReason ?? `Checkpoint ${feat.id} is not adoptable.`);
    }
    if (feat.kind === 'import') {
      const stepHash = typeof feat.step === 'string' ? sha256Text(feat.step) : undefined;
      if (!cp.stepBlobSha256 || cp.stepBlobSha256 !== stepHash) {
        return reject('step-blob-mismatch', `STEP blob SHA-256 mismatch on feature "${feat.id}".`);
      }
    }

    let parts: PartTrustedCheckpointPart[] | undefined;
    if (cp.resultKind === 'solid') {
      if (!Array.isArray(cp.parts)) {
        return reject('hydration-failed', `Solid checkpoint "${cp.featureId}" missing parts.`);
      }
      parts = [];
      for (const pr of cp.parts) {
        const brep = parsedBrepsByIndex[pr.bodyIndex];
        const tableEntry = manifest.bodyTable[pr.bodyIndex];
        if (!brep || !tableEntry || tableEntry.sha256 !== pr.bodySha256) {
          return reject('body-table-mismatch', `Checkpoint "${cp.featureId}" references mismatched bodyIndex ${pr.bodyIndex}.`);
        }
        parts.push({
          brep,
          ...(pr.cosmeticThreads?.length ? { cosmeticThreads: pr.cosmeticThreads } : {}),
        });
      }
    }

    reconstructed.push({
      featureId: cp.featureId,
      kind: cp.kind,
      dependencies: cp.dependencies,
      inputDeps: cp.inputDeps,
      memoKey: cp.memoKey,
      resultKind: cp.resultKind,
      adoptable: true,
      ...(parts ? { parts } : {}),
      ...(cp.sketch ? { sketch: cp.sketch } : {}),
      ...(cp.plane ? { plane: cp.plane } : {}),
      ...(cp.curve ? { curve: cp.curve } : {}),
    });
  }

  const exportObj: PartTrustedCheckpointExport = {
    adoptable: true,
    checkpoints: reconstructed,
    consumed: manifest.consumed ?? {},
  };
  const hydrated = hydrateCadPartFromCheckpoints(partDoc, exportObj, options.evalOptions);
  if (!hydrated.ok) {
    return reject('hydration-failed', hydrated.reason);
  }

  const meshSnap = payload.displayMeshCache ? decodeDisplayMeshSnapshot(payload.displayMeshCache, withIds(doc)) : null;

  return {
    adopted: true,
    trustKey: expectedKey,
    manifest,
    snapshot: hydrated.snapshot,
    evaluatedFeatures: hydrated.snapshot.recomputation.evaluated,
    reusedFeatures: hydrated.snapshot.recomputation.reused,
    stepReparsedCount: 0,
    ...(meshSnap ? { cachedBodies: meshSnap.bodies } : {}),
  };
}

/** Live warm or cold-rebuilt model state returned by `openStudioFileWithTrustedCache` & `reevaluateTrustedModelState`. */
export interface TrustedModelState {
  readonly doc: StudioDoc;
  readonly snapshot: CadPartSnapshot;
  readonly outputs: readonly CadPartOutput[];
  readonly trustKey: TrustedCacheKey;
  readonly adopted: boolean;
  readonly cacheSource: 'embedded' | 'store' | 'cold-rebuild';
  readonly fallbackReason?: string;
  readonly evaluatedFeatures: readonly string[];
  readonly reusedFeatures: readonly string[];
  readonly stepReparsedCount: number;
  readonly cachedBodies?: readonly BodyResult[];
}

/**
 * Incrementally re-evaluate an opened `TrustedModelState` after a parameter or feature edit (#3869 AC1):
 * unchanged upstream features (including adopted STEP imports!) are reused without re-evaluation or
 * STEP re-parsing, and ONLY features from the changed point onward are re-evaluated.
 */
export function reevaluateTrustedModelState(
  state: TrustedModelState,
  nextDoc: StudioDoc,
  options: { readonly identity?: Partial<TrustedCacheIdentity>; readonly evalOptions?: CadPartEvaluationOptions } = {},
): TrustedModelState {
  const nextPartDoc = toPartDocument(nextDoc);
  const nextSnapshot = reevaluate(state.snapshot, { document: nextPartDoc }, options.evalOptions);
  const kindById = new Map(nextPartDoc.features.map(f => [f.id, f.kind]));
  let stepReparsedCount = 0;
  for (const fid of nextSnapshot.recomputation.evaluated) {
    if (kindById.get(fid) === 'import') stepReparsedCount++;
  }
  return {
    doc: nextDoc,
    snapshot: nextSnapshot,
    outputs: nextSnapshot.outputs,
    trustKey: computeTrustedCacheKey(nextDoc, options.identity),
    adopted: state.adopted,
    cacheSource: state.cacheSource,
    evaluatedFeatures: nextSnapshot.recomputation.evaluated,
    reusedFeatures: nextSnapshot.recomputation.reused,
    stepReparsedCount,
  };
}
