import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import { CliRefusalError } from './refusal.ts';

const GLB_MAGIC = 0x46546c67;
const GLB_VERSION = 2;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;
const MM_TO_M = 0.001;

interface BufferViewDef {
  buffer: number;
  byteOffset: number;
  byteLength: number;
  target: number;
}

interface AccessorDef {
  bufferView: number;
  byteOffset: number;
  componentType: number;
  count: number;
  type: 'VEC3' | 'SCALAR';
  min?: [number, number, number];
  max?: [number, number, number];
}

function align4(n: number): number {
  return (n + 3) & ~3;
}

function parseHexColor(color: string | undefined): [number, number, number, number] {
  if (typeof color === 'string') {
    const hex = color.trim().replace(/^#/, '');
    if (/^[0-9a-fA-F]{6}$/.test(hex)) {
      const r = parseInt(hex.slice(0, 2), 16) / 255;
      const g = parseInt(hex.slice(2, 4), 16) / 255;
      const b = parseInt(hex.slice(4, 6), 16) / 255;
      return [r, g, b, 1];
    }
  }
  return [0.72, 0.75, 0.79, 1];
}

function resolveBodyColor(doc: StudioDoc, body: BodyResult): [number, number, number, number] {
  const direct = doc.bodies?.[body.key]?.color;
  if (direct) return parseHexColor(direct);
  return [0.72, 0.75, 0.79, 1];
}

/**
 * Encodes evaluated Studio display meshes into a deterministic binary glTF 2.0 (`.glb`) asset.
 * Coordinates are converted from CAD millimetres into glTF metres (`* 0.001`).
 */
export function encodeBodiesGlb(bodies: readonly BodyResult[], doc: StudioDoc, assetTitle = 'barocss-cad'): Uint8Array {
  const nonEmpty = bodies.filter(b => b.mesh.positions.length >= 9 && b.mesh.indices.length >= 3);
  if (nonEmpty.length === 0) {
    throw new CliRefusalError({
      code: 'NO_BODY',
      message: 'There is no evaluated mesh body to export to GLB.',
    });
  }

  const parts: Uint8Array[] = [];
  let binOffset = 0;

  const bufferViews: BufferViewDef[] = [];
  const accessors: AccessorDef[] = [];
  const materials: Array<Record<string, unknown>> = [];
  const meshes: Array<Record<string, unknown>> = [];
  const nodes: Array<Record<string, unknown>> = [];

  const sorted = [...nonEmpty].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

  for (const body of sorted) {
    const srcPos = body.mesh.positions;
    const srcNorm = body.mesh.normals;
    const srcIdx = body.mesh.indices;
    const vertexCount = Math.floor(srcPos.length / 3);
    const indexCount = srcIdx.length;

    const posBytes = vertexCount * 3 * 4;
    const posArr = new Float32Array(vertexCount * 3);
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < vertexCount; i++) {
      const rawX = Number(srcPos[i * 3]);
      const rawY = Number(srcPos[i * 3 + 1]);
      const rawZ = Number(srcPos[i * 3 + 2]);
      if (!Number.isFinite(rawX) || !Number.isFinite(rawY) || !Number.isFinite(rawZ)) {
        throw new CliRefusalError({
          code: 'INVALID_MESH',
          message: `Body "${body.key}" contains non-finite vertex position at index ${i}.`,
          details: { bodyKey: body.key, vertexIndex: i },
        });
      }
      const sx = rawX * MM_TO_M;
      const sy = rawY * MM_TO_M;
      const sz = rawZ * MM_TO_M;
      posArr[i * 3] = sx === 0 ? 0 : sx;
      posArr[i * 3 + 1] = sy === 0 ? 0 : sy;
      posArr[i * 3 + 2] = sz === 0 ? 0 : sz;
      // Read back exact stored Float32 values so glTF 2.0 POSITION accessor min/max never drift from buffer bytes (#3886).
      const fx = posArr[i * 3] === 0 ? 0 : posArr[i * 3];
      const fy = posArr[i * 3 + 1] === 0 ? 0 : posArr[i * 3 + 1];
      const fz = posArr[i * 3 + 2] === 0 ? 0 : posArr[i * 3 + 2];
      posArr[i * 3] = fx;
      posArr[i * 3 + 1] = fy;
      posArr[i * 3 + 2] = fz;
      if (!Number.isFinite(fx) || !Number.isFinite(fy) || !Number.isFinite(fz)) {
        throw new CliRefusalError({
          code: 'INVALID_MESH',
          message: `Body "${body.key}" vertex position overflows Float32 at index ${i}.`,
          details: { bodyKey: body.key, vertexIndex: i },
        });
      }
      if (fx < min[0]) min[0] = fx;
      if (fy < min[1]) min[1] = fy;
      if (fz < min[2]) min[2] = fz;
      if (fx > max[0]) max[0] = fx;
      if (fy > max[1]) max[1] = fy;
      if (fz > max[2]) max[2] = fz;
    }

    const normArr = new Float32Array(vertexCount * 3);
    for (let i = 0; i < vertexCount; i++) {
      const nx = Number(srcNorm[i * 3] ?? 0);
      const ny = Number(srcNorm[i * 3 + 1] ?? 0);
      const nz = Number(srcNorm[i * 3 + 2] ?? 1);
      const len = Math.hypot(nx, ny, nz);
      // glTF 2.0 §3.7.2.1 requires all NORMAL vectors to be unit-length; fall back to [0, 0, 1] on zero/non-finite normals (#3886).
      if (!Number.isFinite(len) || len <= 1e-12) {
        normArr[i * 3] = 0;
        normArr[i * 3 + 1] = 0;
        normArr[i * 3 + 2] = 1;
      } else {
        const unx = nx / len;
        const uny = ny / len;
        const unz = nz / len;
        normArr[i * 3] = unx === 0 ? 0 : unx;
        normArr[i * 3 + 1] = uny === 0 ? 0 : uny;
        normArr[i * 3 + 2] = unz === 0 ? 0 : unz;
      }
    }

    const useUint32 = vertexCount > 65535;
    const idxComponentType = useUint32 ? 5125 : 5123;
    const idxTyped = useUint32 ? new Uint32Array(indexCount) : new Uint16Array(indexCount);
    for (let i = 0; i < indexCount; i++) {
      idxTyped[i] = srcIdx[i];
    }

    const posViewIndex = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset: binOffset, byteLength: posBytes, target: 34962 });
    const posBuf = new Uint8Array(posArr.buffer, posArr.byteOffset, posArr.byteLength);
    parts.push(posBuf);
    binOffset += posBytes;
    const posPad = align4(binOffset) - binOffset;
    if (posPad > 0) {
      parts.push(new Uint8Array(posPad));
      binOffset += posPad;
    }

    const normBytes = vertexCount * 3 * 4;
    const normViewIndex = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset: binOffset, byteLength: normBytes, target: 34962 });
    const normBuf = new Uint8Array(normArr.buffer, normArr.byteOffset, normArr.byteLength);
    parts.push(normBuf);
    binOffset += normBytes;
    const normPad = align4(binOffset) - binOffset;
    if (normPad > 0) {
      parts.push(new Uint8Array(normPad));
      binOffset += normPad;
    }

    const idxBytes = idxTyped.byteLength;
    const idxViewIndex = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset: binOffset, byteLength: idxBytes, target: 34963 });
    const idxBuf = new Uint8Array(idxTyped.buffer, idxTyped.byteOffset, idxTyped.byteLength);
    parts.push(idxBuf);
    binOffset += idxBytes;
    const idxPad = align4(binOffset) - binOffset;
    if (idxPad > 0) {
      parts.push(new Uint8Array(idxPad));
      binOffset += idxPad;
    }

    const posAccIndex = accessors.length;
    accessors.push({
      bufferView: posViewIndex,
      byteOffset: 0,
      componentType: 5126,
      count: vertexCount,
      type: 'VEC3',
      min: [min[0], min[1], min[2]],
      max: [max[0], max[1], max[2]],
    });

    const normAccIndex = accessors.length;
    accessors.push({
      bufferView: normViewIndex,
      byteOffset: 0,
      componentType: 5126,
      count: vertexCount,
      type: 'VEC3',
    });

    const idxAccIndex = accessors.length;
    accessors.push({
      bufferView: idxViewIndex,
      byteOffset: 0,
      componentType: idxComponentType,
      count: indexCount,
      type: 'SCALAR',
    });

    const matIndex = materials.length;
    materials.push({
      name: `${body.key}_material`,
      pbrMetallicRoughness: {
        baseColorFactor: resolveBodyColor(doc, body),
        metallicFactor: 0.2,
        roughnessFactor: 0.55,
      },
    });

    const meshIndex = meshes.length;
    const name = doc.bodies?.[body.key]?.name ?? body.key;
    meshes.push({
      name,
      primitives: [
        {
          attributes: {
            POSITION: posAccIndex,
            NORMAL: normAccIndex,
          },
          indices: idxAccIndex,
          material: matIndex,
          mode: 4,
        },
      ],
    });

    nodes.push({
      name,
      mesh: meshIndex,
    });
  }

  const binChunkLength = align4(binOffset);
  const gltf = {
    asset: {
      version: '2.0',
      generator: `barocss-cad (${assetTitle})`,
    },
    scene: 0,
    scenes: [
      {
        name: assetTitle,
        nodes: nodes.map((_, i) => i),
      },
    ],
    nodes,
    meshes,
    materials,
    buffers: [{ byteLength: binChunkLength }],
    bufferViews,
    accessors,
  };

  const jsonText = JSON.stringify(gltf);
  const rawJson = new TextEncoder().encode(jsonText);
  const jsonChunkLength = align4(rawJson.byteLength);
  const jsonChunk = new Uint8Array(jsonChunkLength);
  jsonChunk.set(rawJson, 0);
  jsonChunk.fill(0x20, rawJson.byteLength);

  const totalLength = 12 + 8 + jsonChunkLength + 8 + binChunkLength;
  const out = new Uint8Array(totalLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, GLB_MAGIC, true);
  view.setUint32(4, GLB_VERSION, true);
  view.setUint32(8, totalLength, true);

  view.setUint32(12, jsonChunkLength, true);
  view.setUint32(16, CHUNK_JSON, true);
  out.set(jsonChunk, 20);

  const binHeaderAt = 20 + jsonChunkLength;
  view.setUint32(binHeaderAt, binChunkLength, true);
  view.setUint32(binHeaderAt + 4, CHUNK_BIN, true);

  let cursor = binHeaderAt + 8;
  for (const part of parts) {
    out.set(part, cursor);
    cursor += part.byteLength;
  }

  return out;
}
