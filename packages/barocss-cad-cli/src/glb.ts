import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import {
  aggregateGlbUvReports,
  generateGlbUvAtlas,
  resolveStudioBodyGlbMaterial,
  type GlbPbrMaterialOutput,
  type GlbUvFaceHint,
  type GlbUvReport,
} from '@barocss/cad-model/io/glbMaterial';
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
  type: 'VEC2' | 'VEC3' | 'VEC4' | 'SCALAR';
  min?: number[];
  max?: number[];
}

export interface EncodeBodiesGlbOptions {
  /** UV atlas gutter padding in normalized [0, 0.05] UV units (default 0.005). */
  readonly uvPadding?: number;
  /** Maximum normal deviation (degrees, default 45) within a non-cylindrical UV chart. */
  readonly maxChartAngleDeg?: number;
}

export interface GlbMaterialExportSummary {
  readonly bodyKey: string;
  readonly materialName: string;
  readonly source: 'appearance' | 'body-look' | 'physical-material' | 'default-appearance' | 'fallback';
  readonly baseColorFactor: readonly [number, number, number, number];
  readonly metallicFactor: number;
  readonly roughnessFactor: number;
  readonly hasPerFaceColors: boolean;
  readonly alphaMode?: 'OPAQUE' | 'MASK' | 'BLEND';
  readonly doubleSided?: boolean;
}

export interface BodyGlbExportReport {
  readonly bodyKey: string;
  readonly nodeName: string;
  readonly hasTextureUv: boolean;
  readonly hasVertexColors: boolean;
  readonly uvReport: GlbUvReport;
  readonly material: GlbMaterialExportSummary;
}

export interface BodiesGlbExportResult {
  readonly glb: Uint8Array;
  readonly uvReport: GlbUvReport;
  readonly bodyReports: readonly BodyGlbExportReport[];
  readonly materials: readonly GlbMaterialExportSummary[];
}

function align4(n: number): number {
  return (n + 3) & ~3;
}

function appendAlignedBufferView(
  parts: Uint8Array[],
  bufferViews: BufferViewDef[],
  binOffsetRef: { value: number },
  bytes: Uint8Array,
  target: number,
): number {
  const viewIndex = bufferViews.length;
  bufferViews.push({
    buffer: 0,
    byteOffset: binOffsetRef.value,
    byteLength: bytes.byteLength,
    target,
  });
  parts.push(bytes);
  binOffsetRef.value += bytes.byteLength;
  const pad = align4(binOffsetRef.value) - binOffsetRef.value;
  if (pad > 0) {
    parts.push(new Uint8Array(pad));
    binOffsetRef.value += pad;
  }
  return viewIndex;
}

/**
 * Encodes evaluated Studio display meshes into a deterministic binary glTF 2.0 (`.glb`) asset
 * with face-unwrapped `TEXCOORD_0` texture UVs, document PBR material mapping, optional
 * per-face `COLOR_0` vertex colors, and a structured UV distortion/overlap report (#4066).
 * Coordinates are converted from CAD millimetres into glTF metres (`* 0.001`).
 */
export function encodeBodiesGlbWithReport(
  bodies: readonly BodyResult[],
  doc: StudioDoc,
  assetTitle = 'barocss-cad',
  options: EncodeBodiesGlbOptions = {},
): BodiesGlbExportResult {
  const nonEmpty = bodies.filter(b => b.mesh.positions.length >= 9 && b.mesh.indices.length >= 3);
  if (nonEmpty.length === 0) {
    throw new CliRefusalError({
      code: 'NO_BODY',
      message: 'There is no evaluated mesh body to export to GLB.',
    });
  }

  const parts: Uint8Array[] = [];
  const binOffsetRef = { value: 0 };

  const bufferViews: BufferViewDef[] = [];
  const accessors: AccessorDef[] = [];
  const materials: GlbPbrMaterialOutput[] = [];
  const materialSummaries: GlbMaterialExportSummary[] = [];
  const bodyReports: BodyGlbExportReport[] = [];
  const meshes: Array<Record<string, unknown>> = [];
  const nodes: Array<Record<string, unknown>> = [];

  const sorted = [...nonEmpty].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

  for (const body of sorted) {
    const srcPos = body.mesh.positions;
    const srcNorm = body.mesh.normals;
    const srcIdx = body.mesh.indices;
    const rawVertexCount = Math.floor(srcPos.length / 3);

    // Upfront finite & Float32-metre overflow check matching #3886 contract.
    for (let i = 0; i < rawVertexCount; i++) {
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
      const fx = Math.fround(rawX * MM_TO_M);
      const fy = Math.fround(rawY * MM_TO_M);
      const fz = Math.fround(rawZ * MM_TO_M);
      if (!Number.isFinite(fx) || !Number.isFinite(fy) || !Number.isFinite(fz)) {
        throw new CliRefusalError({
          code: 'INVALID_MESH',
          message: `Body "${body.key}" vertex position overflows Float32 at index ${i}.`,
          details: { bodyKey: body.key, vertexIndex: i },
        });
      }
    }

    const resolvedMat = resolveStudioBodyGlbMaterial(doc, body);
    const faceHints: GlbUvFaceHint[] | undefined = body.mesh.faces?.length
      ? body.mesh.faces.map(f => ({ kind: f.kind, ...(f.exact ? { exact: f.exact } : {}) }))
      : undefined;

    const atlas = generateGlbUvAtlas({
      positions: srcPos,
      normals: srcNorm,
      indices: srcIdx,
      ...(body.mesh.faceOfVertex?.length ? { faceOfVertex: body.mesh.faceOfVertex } : {}),
      ...(faceHints ? { faceHints } : {}),
      ...(resolvedMat.triangleColors ? { triangleColors: resolvedMat.triangleColors } : {}),
      ...(options.uvPadding !== undefined ? { padding: options.uvPadding } : {}),
      ...(options.maxChartAngleDeg !== undefined ? { maxChartAngleDeg: options.maxChartAngleDeg } : {}),
    });

    const vertexCount = Math.floor(atlas.positions64.length / 3);
    const indexCount = atlas.indices.length;

    const posArr = new Float32Array(vertexCount * 3);
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < vertexCount; i++) {
      // Scale directly from Float64 mm -> Float32 metres in a single rounding step (no double Float32 rounding / mm overflow).
      const scaledX = atlas.positions64[i * 3] * MM_TO_M;
      const scaledY = atlas.positions64[i * 3 + 1] * MM_TO_M;
      const scaledZ = atlas.positions64[i * 3 + 2] * MM_TO_M;
      posArr[i * 3] = scaledX === 0 ? 0 : scaledX;
      posArr[i * 3 + 1] = scaledY === 0 ? 0 : scaledY;
      posArr[i * 3 + 2] = scaledZ === 0 ? 0 : scaledZ;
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
      const nx = atlas.normals[i * 3];
      const ny = atlas.normals[i * 3 + 1];
      const nz = atlas.normals[i * 3 + 2];
      const len = Math.hypot(nx, ny, nz);
      // glTF 2.0 §3.7.2.1 requires all NORMAL vectors to be unit-length; fall back to [0, 0, 1] on zero/non-finite normals (#3886).
      if (!Number.isFinite(len) || len <= 1e-12) {
        normArr[i * 3] = 0;
        normArr[i * 3 + 1] = 0;
        normArr[i * 3 + 2] = 1;
      } else {
        const ux = nx / len, uy = ny / len, uz = nz / len;
        normArr[i * 3] = ux === 0 ? 0 : ux;
        normArr[i * 3 + 1] = uy === 0 ? 0 : uy;
        normArr[i * 3 + 2] = uz === 0 ? 0 : uz;
      }
    }

    const uvArr = new Float32Array(vertexCount * 2);
    let minU = Infinity, minV = Infinity, maxU = -Infinity, maxV = -Infinity;
    for (let i = 0; i < vertexCount; i++) {
      const u = atlas.uvs[i * 2] === 0 ? 0 : atlas.uvs[i * 2];
      const v = atlas.uvs[i * 2 + 1] === 0 ? 0 : atlas.uvs[i * 2 + 1];
      uvArr[i * 2] = u;
      uvArr[i * 2 + 1] = v;
      const fu = uvArr[i * 2] === 0 ? 0 : uvArr[i * 2];
      const fv = uvArr[i * 2 + 1] === 0 ? 0 : uvArr[i * 2 + 1];
      if (fu < minU) minU = fu;
      if (fu > maxU) maxU = fu;
      if (fv < minV) minV = fv;
      if (fv > maxV) maxV = fv;
    }

    const useUint32 = vertexCount > 65535;
    const idxComponentType = useUint32 ? 5125 : 5123;
    const idxTyped = useUint32 ? new Uint32Array(indexCount) : new Uint16Array(indexCount);
    for (let i = 0; i < indexCount; i++) {
      idxTyped[i] = atlas.indices[i];
    }

    const posViewIndex = appendAlignedBufferView(
      parts,
      bufferViews,
      binOffsetRef,
      new Uint8Array(posArr.buffer, posArr.byteOffset, posArr.byteLength),
      34962,
    );
    const normViewIndex = appendAlignedBufferView(
      parts,
      bufferViews,
      binOffsetRef,
      new Uint8Array(normArr.buffer, normArr.byteOffset, normArr.byteLength),
      34962,
    );
    const uvViewIndex = appendAlignedBufferView(
      parts,
      bufferViews,
      binOffsetRef,
      new Uint8Array(uvArr.buffer, uvArr.byteOffset, uvArr.byteLength),
      34962,
    );

    let colorViewIndex: number | null = null;
    if (atlas.vertexColors) {
      colorViewIndex = appendAlignedBufferView(
        parts,
        bufferViews,
        binOffsetRef,
        new Uint8Array(atlas.vertexColors.buffer, atlas.vertexColors.byteOffset, atlas.vertexColors.byteLength),
        34962,
      );
    }

    const idxViewIndex = appendAlignedBufferView(
      parts,
      bufferViews,
      binOffsetRef,
      new Uint8Array(idxTyped.buffer, idxTyped.byteOffset, idxTyped.byteLength),
      34963,
    );

    // Preserve accessor order: [0] POSITION, [1] NORMAL for direct consumer compatibility (#3886).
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

    const uvAccIndex = accessors.length;
    accessors.push({
      bufferView: uvViewIndex,
      byteOffset: 0,
      componentType: 5126,
      count: vertexCount,
      type: 'VEC2',
      min: [minU, minV],
      max: [maxU, maxV],
    });

    let colorAccIndex: number | null = null;
    if (colorViewIndex !== null) {
      colorAccIndex = accessors.length;
      accessors.push({
        bufferView: colorViewIndex,
        byteOffset: 0,
        componentType: 5126,
        count: vertexCount,
        type: 'VEC4',
      });
    }

    const idxAccIndex = accessors.length;
    accessors.push({
      bufferView: idxViewIndex,
      byteOffset: 0,
      componentType: idxComponentType,
      count: indexCount,
      type: 'SCALAR',
    });

    const matIndex = materials.length;
    materials.push(resolvedMat.material);

    const matSummary: GlbMaterialExportSummary = Object.freeze({
      bodyKey: body.key,
      materialName: resolvedMat.material.name,
      source: resolvedMat.materialSource,
      baseColorFactor: [...resolvedMat.material.pbrMetallicRoughness.baseColorFactor] as [number, number, number, number],
      metallicFactor: resolvedMat.material.pbrMetallicRoughness.metallicFactor,
      roughnessFactor: resolvedMat.material.pbrMetallicRoughness.roughnessFactor,
      hasPerFaceColors: resolvedMat.hasPerFaceColors,
      ...(resolvedMat.material.alphaMode ? { alphaMode: resolvedMat.material.alphaMode } : {}),
      ...(resolvedMat.material.doubleSided !== undefined ? { doubleSided: resolvedMat.material.doubleSided } : {}),
    });
    materialSummaries.push(matSummary);

    const attributes: Record<string, number> = {
      POSITION: posAccIndex,
      NORMAL: normAccIndex,
      TEXCOORD_0: uvAccIndex,
    };
    if (colorAccIndex !== null) {
      attributes.COLOR_0 = colorAccIndex;
    }

    const meshIndex = meshes.length;
    const name = doc.bodies?.[body.key]?.name ?? body.key;
    meshes.push({
      name,
      primitives: [
        {
          attributes,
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

    bodyReports.push(Object.freeze({
      bodyKey: body.key,
      nodeName: name,
      hasTextureUv: true,
      hasVertexColors: colorAccIndex !== null,
      uvReport: atlas.report,
      material: matSummary,
    }));
  }

  const uvReport = aggregateGlbUvReports(bodyReports.map(r => r.uvReport));
  const binChunkLength = align4(binOffsetRef.value);
  const gltf = {
    asset: {
      version: '2.0',
      generator: `barocss-cad (${assetTitle})`,
      extras: {
        barocss: {
          uvReport,
          bodyCount: bodyReports.length,
        },
      },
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

  return {
    glb: out,
    uvReport,
    bodyReports: Object.freeze(bodyReports),
    materials: Object.freeze(materialSummaries),
  };
}

/**
 * Encodes evaluated Studio display meshes into a deterministic binary glTF 2.0 (`.glb`) asset.
 * Coordinates are converted from CAD millimetres into glTF metres (`* 0.001`).
 */
export function encodeBodiesGlb(
  bodies: readonly BodyResult[],
  doc: StudioDoc,
  assetTitle = 'barocss-cad',
  options?: EncodeBodiesGlbOptions,
): Uint8Array {
  return encodeBodiesGlbWithReport(bodies, doc, assetTitle, options).glb;
}
