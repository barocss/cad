// Compact binary snapshot for instant-open display meshes (`BCADMESH` v1).
// Stores typed-array geometry + lightweight face/edge metadata alongside an evaluationKey
// so stale or malformed caches are rejected without delaying document opening.
import type { StudioDoc } from '../doc/types';
import { pairNativeBounds } from './bounds';
import { evaluationKey } from './evalMemo';
import type { BodyResult } from './evaluate';
import type { DisplayEdge, DisplayFace, DisplayMesh } from './mesh';

const MAGIC = 'BCADMESH';
const VERSION = 1;
const pad8 = (n: number) => (n + 7) & ~7;

interface SnapshotBodyMeta {
  readonly key: string;
  readonly ref?: BodyResult['ref'];
  readonly topology?: BodyResult['topology'];
  readonly family: string;
  readonly role?: BodyResult['role'];
  readonly volume: number | null;
  readonly mass: number | null;
  readonly area?: number;
  readonly areaBasis?: BodyResult['areaBasis'];
  readonly nativeBounds?: BodyResult['nativeBounds'];
  readonly boundsBasis?: BodyResult['boundsBasis'];
  readonly volumeBasis?: BodyResult['volumeBasis'];
  readonly massMethod?: BodyResult['massMethod'];
  readonly centroid?: BodyResult['centroid'];
  readonly inertia?: BodyResult['inertia'];
  readonly bounds: DisplayMesh['bounds'];
  readonly quality?: number;
  readonly faces: DisplayFace[];
  readonly edges: DisplayEdge[];
  readonly posDtype: 'f32' | 'f64';
  readonly posLen: number;
  readonly normLen: number;
  readonly fovLen: number;
  readonly idxLen: number;
  readonly edgeLineDtype: 'f32' | 'f64';
  readonly edgeLineLen: number;
  readonly edgeSegLen: number;
}

interface SnapshotHeader {
  readonly docKey: string;
  readonly bodies: SnapshotBodyMeta[];
}

function bytesOf(arr: ArrayBufferView): Uint8Array {
  return new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
}

/** Serialize evaluated `BodyResult[]` into a 8-byte-aligned binary snapshot bound to `evaluationKey(doc)`. */
export function encodeDisplayMeshSnapshot(bodies: readonly BodyResult[], doc: StudioDoc): Uint8Array {
  const docKey = evaluationKey(doc);
  const enc = new TextEncoder();
  const metaList: SnapshotBodyMeta[] = [];
  const arrays: Uint8Array[] = [];
  let payloadBytes = 0;

  for (let i = 0; i < bodies.length; i++) {
    const b = bodies[i];
    const m = b.mesh;
    const posDtype: 'f32' | 'f64' = m.positions instanceof Float64Array ? 'f64' : 'f32';
    const edgeLineDtype: 'f32' | 'f64' = m.edgeLines instanceof Float64Array ? 'f64' : 'f32';
    metaList.push({
      key: b.key,
      ...(b.ref !== undefined ? { ref: b.ref } : {}),
      ...(b.topology !== undefined ? { topology: b.topology } : {}),
      family: b.family,
      ...(b.role !== undefined ? { role: b.role } : {}),
      volume: b.volume,
      mass: b.mass,
      ...(b.area !== undefined ? { area: b.area } : {}),
      ...(b.areaBasis !== undefined ? { areaBasis: b.areaBasis } : {}),
      ...(b.nativeBounds !== undefined ? { nativeBounds: b.nativeBounds } : {}),
      ...(b.boundsBasis !== undefined ? { boundsBasis: b.boundsBasis } : {}),
      ...(b.volumeBasis !== undefined ? { volumeBasis: b.volumeBasis } : {}),
      ...(b.massMethod !== undefined ? { massMethod: b.massMethod } : {}),
      ...(b.centroid !== undefined ? { centroid: b.centroid } : {}),
      ...(b.inertia !== undefined ? { inertia: b.inertia } : {}),
      bounds: m.bounds,
      ...(m.quality !== undefined ? { quality: m.quality } : {}),
      faces: m.faces,
      edges: m.edges,
      posDtype,
      posLen: m.positions.length,
      normLen: m.normals.length,
      fovLen: m.faceOfVertex.length,
      idxLen: m.indices.length,
      edgeLineDtype,
      edgeLineLen: m.edgeLines.length,
      edgeSegLen: m.edgeOfSegment.length,
    });
    const parts = [
      bytesOf(m.positions),
      bytesOf(m.normals),
      bytesOf(m.faceOfVertex),
      bytesOf(m.indices),
      bytesOf(m.edgeLines),
      bytesOf(m.edgeOfSegment),
    ];
    for (let k = 0; k < parts.length; k++) {
      arrays.push(parts[k]);
      payloadBytes += pad8(parts[k].byteLength);
    }
  }

  const header: SnapshotHeader = { docKey, bodies: metaList };
  const headerBytes = enc.encode(JSON.stringify(header));
  // Align header start to offset 24 (multiple of 8)
  const padded = new Uint8Array(24 + pad8(headerBytes.length) + payloadBytes);
  const pView = new DataView(padded.buffer);
  padded.set(enc.encode(MAGIC), 0);
  pView.setUint32(8, VERSION, true);
  pView.setUint32(12, headerBytes.length, true);
  pView.setUint32(16, payloadBytes, true);
  pView.setUint32(20, 0, true);
  let at = 24;
  padded.set(headerBytes, at);
  at += pad8(headerBytes.length);
  for (let i = 0; i < arrays.length; i++) {
    padded.set(arrays[i], at);
    at += pad8(arrays[i].byteLength);
  }
  return padded;
}

function readTypedSlice(
  bytes: Uint8Array,
  cursor: { at: number },
  length: number,
  byteWidth: number,
  ctor: 'f32' | 'f64' | 'u32',
): Float32Array | Float64Array | Uint32Array | null {
  if (!Number.isSafeInteger(length) || length < 0) return null;
  const byteLen = length * byteWidth;
  if (cursor.at + byteLen > bytes.length) return null;
  const copied = bytes.slice(cursor.at, cursor.at + byteLen).buffer;
  cursor.at += pad8(byteLen);
  if (ctor === 'f64') return new Float64Array(copied);
  if (ctor === 'u32') return new Uint32Array(copied);
  return new Float32Array(copied);
}

/** Decode a cached mesh snapshot; returns null if malformed, unsupported, or `expectedDoc` mismatches. */
export function decodeDisplayMeshSnapshot(
  bytes: Uint8Array,
  expectedDoc?: StudioDoc,
): { docKey: string; bodies: BodyResult[] } | null {
  try {
    if (bytes.length < 24) return null;
    const dec = new TextDecoder();
    if (dec.decode(bytes.subarray(0, 8)) !== MAGIC) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint32(8, true) !== VERSION) return null;
    const headerLen = view.getUint32(12, true);
    const payloadLen = view.getUint32(16, true);
    const headerStart = 24;
    const payloadStart = headerStart + pad8(headerLen);
    if (headerLen === 0 || payloadStart + payloadLen > bytes.length) return null;
    const header = JSON.parse(dec.decode(bytes.subarray(headerStart, headerStart + headerLen))) as SnapshotHeader;
    if (!header || typeof header.docKey !== 'string' || !Array.isArray(header.bodies)) return null;
    if (expectedDoc && header.docKey !== evaluationKey(expectedDoc)) return null;

    const cursor = { at: payloadStart };
    const bodies: BodyResult[] = [];
    for (let i = 0; i < header.bodies.length; i++) {
      const b = header.bodies[i];
      if (!b || typeof b.key !== 'string' || typeof b.family !== 'string' || !b.bounds) return null;
      const positions = readTypedSlice(bytes, cursor, b.posLen, b.posDtype === 'f64' ? 8 : 4, b.posDtype);
      const normals = readTypedSlice(bytes, cursor, b.normLen, 4, 'f32');
      const faceOfVertex = readTypedSlice(bytes, cursor, b.fovLen, 4, 'f32');
      const indices = readTypedSlice(bytes, cursor, b.idxLen, 4, 'u32');
      const edgeLines = readTypedSlice(bytes, cursor, b.edgeLineLen, b.edgeLineDtype === 'f64' ? 8 : 4, b.edgeLineDtype);
      const edgeOfSegment = readTypedSlice(bytes, cursor, b.edgeSegLen, 4, 'f32');
      if (!positions || !normals || !faceOfVertex || !indices || !edgeLines || !edgeOfSegment) return null;
      const mesh: DisplayMesh = {
        positions: positions as Float32Array | Float64Array,
        normals: normals as Float32Array,
        faceOfVertex: faceOfVertex as Float32Array,
        indices: indices as Uint32Array,
        faces: Array.isArray(b.faces) ? b.faces : [],
        edgeLines: edgeLines as Float32Array | Float64Array,
        edgeOfSegment: edgeOfSegment as Float32Array,
        edges: Array.isArray(b.edges) ? b.edges : [],
        bounds: b.bounds,
        ...(b.quality !== undefined ? { quality: b.quality } : {}),
      };
      if (b.nativeBounds !== undefined) pairNativeBounds(mesh, b.nativeBounds);
      bodies.push({
        key: b.key,
        ...(b.ref !== undefined ? { ref: b.ref } : {}),
        ...(b.topology !== undefined ? { topology: b.topology } : {}),
        family: b.family,
        ...(b.role !== undefined ? { role: b.role } : {}),
        mesh,
        volume: b.volume,
        mass: b.mass,
        ...(b.area !== undefined ? { area: b.area } : {}),
        ...(b.areaBasis !== undefined ? { areaBasis: b.areaBasis } : {}),
        ...(b.nativeBounds !== undefined ? { nativeBounds: b.nativeBounds } : {}),
        ...(b.boundsBasis !== undefined ? { boundsBasis: b.boundsBasis } : {}),
        ...(b.volumeBasis !== undefined ? { volumeBasis: b.volumeBasis } : {}),
        ...(b.massMethod !== undefined ? { massMethod: b.massMethod } : {}),
        ...(b.centroid !== undefined ? { centroid: b.centroid } : {}),
        ...(b.inertia !== undefined ? { inertia: b.inertia } : {}),
      });
    }
    return { docKey: header.docKey, bodies };
  } catch {
    return null;
  }
}
