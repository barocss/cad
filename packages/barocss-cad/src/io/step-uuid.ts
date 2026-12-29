// Pure RFC 4122 deterministic UUIDv5 (SHA-1) generator and STEP AP242 persistent ID reader/writer (#6081).
// Zero external dependencies; identical output in browser and Node.js.
import { brepInput } from '../brep/brep-core.js';
import type { StepEntity } from './step-parse-internal.js';
import { unicodeNameText } from './step-internal.js';

/** Default BaroCSS CAD RFC 4122 namespace UUID for deterministic AP242 feature/face IDs. */
export const DEFAULT_BAROCSS_STEP_UUID_NAMESPACE = '9e3f4a12-6c7b-5d2e-8a91-4b0e7c3d2a1f';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isValidUuid = (value: string): boolean => typeof value === 'string' && UUID_RE.test(value);

/** Pure RFC 4122 deterministic UUIDv5 (SHA-1) from a namespace UUID and UTF-8 name string. */
export function uuidv5(namespace: string, name: string): string {
  if (!isValidUuid(namespace)) brepInput(`STEP UUID: invalid RFC 4122 namespace UUID "${namespace}"`);
  const hex = namespace.replace(/-/g, '');
  const nm = new TextEncoder().encode(name);
  const len = 16 + nm.length;
  const paddedLen = ((len + 72) >> 6) << 6;
  const buf = new Uint8Array(paddedLen);
  for (let i = 0; i < 16; i++) buf[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  buf.set(nm, 16);
  buf[len] = 0x80;
  const view = new DataView(buf.buffer);
  const bitLen = len * 8;
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const H = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
  const w = new Int32Array(80);
  const rol = (n: number, c: number) => (n << c) | (n >>> (32 - c));

  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getInt32(off + i * 4, false);
    for (let i = 16; i < 80; i++) w[i] = rol(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
    let [a, b, c, d, e] = H;
    for (let i = 0; i < 80; i++) {
      const f = i < 20 ? (b & c) | (~b & d) : i < 40 ? b ^ c ^ d : i < 60 ? (b & c) | (b & d) | (c & d) : b ^ c ^ d;
      const k = i < 20 ? 0x5a827999 : i < 40 ? 0x6ed9eba1 : i < 60 ? 0x8f1bbcdc : 0xca62c1d6;
      const t = (rol(a, 5) + f + e + k + w[i]) | 0;
      e = d; d = c; c = rol(b, 30); b = a; a = t;
    }
    H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0; H[4] = (H[4] + e) | 0;
  }

  H[1] = (H[1] & ~0xf000) | 0x5000;
  H[2] = (H[2] & ~0xc0000000) | 0x80000000;
  const h = H.slice(0, 4).map(v => (v >>> 0).toString(16).padStart(8, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export interface StepFaceUuidTarget {
  readonly brepIndex: number;
  readonly bodyId: string;
  readonly faceId: string;
  readonly faceName?: string;
  readonly stepRef: string;
}

/** Derives canonical `${partPath}:${featureId}:${faceRole}` persistent key for an exported face. */
export function deriveStepFacePersistentKey(
  partName: string,
  target: Pick<StepFaceUuidTarget, 'brepIndex' | 'bodyId' | 'faceId' | 'faceName'>,
  brepCount: number,
): string {
  const partPath = brepCount > 1 ? `${partName}/${target.bodyId || `body_${target.brepIndex}`}` : partName;
  const raw = target.faceName?.trim() || target.faceId;
  const dotIdx = raw.indexOf('.');
  if (dotIdx > 0 && dotIdx < raw.length - 1) {
    return `${partPath}:${raw.slice(0, dotIdx)}:${raw.slice(dotIdx + 1)}`;
  }
  return `${partPath}:${target.bodyId || 'body'}:${raw}`;
}

/**
 * Stamps deterministic RFC 4122 UUIDv5 persistent identifiers onto exported AP242 ADVANCED_FACE entities
 * via ISO 10303-41 `ID_ATTRIBUTE` + `DESCRIPTION_ATTRIBUTE` + namespace `PROPERTY_DEFINITION`.
 */
export function writeStepPersistentUuids(
  add_: (entity: string) => string,
  productDefShape: string,
  targets: readonly StepFaceUuidTarget[],
  partName: string,
  brepCount: number,
  namespace: string = DEFAULT_BAROCSS_STEP_UUID_NAMESPACE,
): void {
  if (!isValidUuid(namespace)) brepInput(`STEP UUID: invalid uuidNamespace "${namespace}"`);
  if (targets.length === 0) return;
  add_(`PROPERTY_DEFINITION('persistent_id_namespace',${unicodeNameText(namespace)},${productDefShape})`);
  const keyCounts = new Map<string, number>();
  for (const t of targets) {
    const baseKey = deriveStepFacePersistentKey(partName, t, brepCount);
    const seen = keyCounts.get(baseKey) ?? 0;
    keyCounts.set(baseKey, seen + 1);
    const key = seen === 0 ? baseKey : `${baseKey}#${seen + 1}`;
    const uuid = uuidv5(namespace, key);
    add_(`ID_ATTRIBUTE(${unicodeNameText(uuid)},${t.stepRef})`);
    add_(`DESCRIPTION_ATTRIBUTE(${unicodeNameText(key)},${t.stepRef})`);
  }
}

export interface StepPersistentUuidEntry {
  readonly faceEntityId: number;
  readonly faceName: string;
  readonly uuid: string;
  readonly key: string | null;
  readonly importedFaceId?: string;
  readonly validUuidFormat: boolean;
  readonly expectedUuid: string | null;
  readonly matchesDeterministic: boolean | null;
}

export interface StepPersistentUuidReport {
  readonly schema: string | null;
  readonly isAp242: boolean;
  readonly namespace: string | null;
  readonly entries: readonly StepPersistentUuidEntry[];
  readonly duplicates: readonly string[];
  readonly mismatches: readonly string[];
  readonly valid: boolean;
}

const refOf = (v: unknown): number | null =>
  v !== null && typeof v === 'object' && 'ref' in v && typeof (v as { ref: unknown }).ref === 'number'
    ? (v as { ref: number }).ref
    : null;

/** Reads and validates AP242 deterministic UUIDv5 face metadata from parsed STEP Part 21 entities. */
export function readStepPersistentUuidsFromData(
  data: ReadonlyMap<number, StepEntity>,
  sourceSchema: string | null,
  importedFaceByStepEntityId?: ReadonlyMap<number, string>,
): StepPersistentUuidReport {
  let namespace: string | null = null;
  const uuidByFace = new Map<number, string>();
  const keyByFace = new Map<number, string>();

  for (const entity of data.values()) {
    if (entity.type === 'PROPERTY_DEFINITION' && entity.args[0] === 'persistent_id_namespace' && typeof entity.args[1] === 'string') {
      namespace = entity.args[1];
    } else if (entity.type === 'ID_ATTRIBUTE' && typeof entity.args[0] === 'string') {
      const fid = refOf(entity.args[1]);
      if (fid !== null) {
        const target = data.get(fid);
        if (target && (target.type === 'ADVANCED_FACE' || target.type === 'FACE_SURFACE')) {
          uuidByFace.set(fid, entity.args[0]);
        }
      }
    } else if (entity.type === 'DESCRIPTION_ATTRIBUTE' && typeof entity.args[0] === 'string') {
      const fid = refOf(entity.args[1]);
      if (fid !== null) {
        const target = data.get(fid);
        if (target && (target.type === 'ADVANCED_FACE' || target.type === 'FACE_SURFACE')) {
          keyByFace.set(fid, entity.args[0]);
        }
      }
    }
  }

  const entries: StepPersistentUuidEntry[] = [];
  const uuidSeen = new Map<string, number>();
  const duplicates: string[] = [];
  const mismatches: string[] = [];
  const nsValid = namespace !== null && isValidUuid(namespace);

  if (namespace !== null && !nsValid) {
    mismatches.push(`Invalid persistent_id_namespace UUID "${namespace}".`);
  }

  for (const [faceEntityId, uuid] of uuidByFace) {
    const faceEnt = data.get(faceEntityId);
    const faceName = typeof faceEnt?.args[0] === 'string' ? faceEnt.args[0] : '';
    const key = keyByFace.get(faceEntityId) ?? null;
    const validUuidFormat = isValidUuid(uuid) && uuid[14] === '5';
    const expectedUuid = nsValid && key !== null ? uuidv5(namespace!, key) : null;
    const matchesDeterministic = expectedUuid !== null ? uuid.toLowerCase() === expectedUuid : null;
    const importedFaceId = importedFaceByStepEntityId?.get(faceEntityId);

    const prevFace = uuidSeen.get(uuid.toLowerCase());
    if (prevFace !== undefined) {
      duplicates.push(uuid);
      mismatches.push(`Duplicate UUIDv5 "${uuid}" on ADVANCED_FACE #${faceEntityId} and #${prevFace}.`);
    } else {
      uuidSeen.set(uuid.toLowerCase(), faceEntityId);
    }
    if (!validUuidFormat) {
      mismatches.push(`ADVANCED_FACE #${faceEntityId} ("${faceName}") has non-UUIDv5 identifier "${uuid}".`);
    } else if (matchesDeterministic === false) {
      mismatches.push(`ADVANCED_FACE #${faceEntityId} ("${faceName}") UUID mismatch: got "${uuid}", expected "${expectedUuid}" for key "${key}".`);
    }

    entries.push({
      faceEntityId,
      faceName,
      uuid,
      key,
      ...(importedFaceId !== undefined ? { importedFaceId } : {}),
      validUuidFormat,
      expectedUuid,
      matchesDeterministic,
    });
  }

  const isAp242 = sourceSchema !== null && /AP242/i.test(sourceSchema);
  return {
    schema: sourceSchema,
    isAp242,
    namespace,
    entries,
    duplicates,
    mismatches,
    valid: mismatches.length === 0 && duplicates.length === 0,
  };
}
