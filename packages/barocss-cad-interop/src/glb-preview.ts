import { prepareCadPreviewMesh } from './packet.js';
import type { PreparedCadMesh } from './packet.js';
import { prepareOwnNativeFaceMesh } from './native-face.js';
import {
  aggregateGlbUvReports,
  DEFAULT_INTEROP_GLB_MATERIAL,
  generateGlbUvAtlas,
  resolveGlbPbrMaterial,
  type GlbPbrMaterialInput,
  type GlbPbrMaterialOutput,
  type GlbUvReport,
} from './glb-uv-pbr.js';

type BufferView = { buffer: 0; byteOffset: number; byteLength: number; target: number };
type Accessor = {
  bufferView: number; componentType: number; count: number; type: 'SCALAR' | 'VEC2' | 'VEC3' | 'VEC4';
  min?: number[]; max?: number[];
};

const FLOAT = 5126;
const UNSIGNED_SHORT = 5123;
const UNSIGNED_INT = 5125;
const ARRAY_BUFFER = 34962;
const ELEMENT_ARRAY_BUFFER = 34963;
const NATIVE_GLB_MAX_BYTES = 1024 * 1024;
export const MAX_GLB_PREVIEW_PACKETS = 4096;

export interface CadPreviewGlbOptions {
  /** Emit normalized `[0, 1]` face-unwrapped `TEXCOORD_0` alongside preserved `_CAD_UV` (#4066). */
  readonly textureUv?: boolean;
  /** UV atlas gutter padding in normalized UV units (default 0.005). */
  readonly uvPadding?: number;
  /** Maximum normal deviation (degrees, default 45) within a non-cylindrical UV chart. */
  readonly maxChartAngleDeg?: number;
  /** Optional shared PBR material or per-surfaceId/bodyId PBR material map (#4066). */
  readonly materials?: GlbPbrMaterialInput | Readonly<Record<string, GlbPbrMaterialInput>>;
  /** Optional per-surfaceId/bodyId linear RGBA vertex color buffers (`COLOR_0`, 4 floats per vertex). */
  readonly vertexColors?: Readonly<Record<string, ArrayLike<number>>>;
}

export interface CadPreviewGlbSurfaceReport {
  readonly surfaceId: string;
  readonly materialName: string;
  readonly hasTextureUv: boolean;
  readonly hasVertexColors: boolean;
  readonly uvReport?: GlbUvReport;
}

export interface CadPreviewGlbExportReport {
  readonly schema: 'barocss-cad-preview-glb-report';
  readonly version: 1;
  readonly outputBytes: number;
  readonly surfaces: readonly CadPreviewGlbSurfaceReport[];
  readonly uvReport?: GlbUvReport;
  readonly materials: readonly GlbPbrMaterialOutput[];
}

export interface CadPreviewGlbExportResult {
  readonly glb: ArrayBuffer;
  readonly report: CadPreviewGlbExportReport;
}

export interface NativeGlbCurve {
  curveId: string;
  positions: Float32Array;
  parameters: number[];
  intervals: [number, number][];
  /** Present only for the explicit wide Curve display profile. */
  sampleVersion?: 1;
  /** Optional qualified provenance for a document-derived display node. */
  nodeMetadata?: Record<string, unknown>;
}

function align4(length: number): number { return (length + 3) & ~3; }

function isDirectMaterialInput(
  materials: GlbPbrMaterialInput | Readonly<Record<string, GlbPbrMaterialInput>> | undefined,
): materials is GlbPbrMaterialInput {
  if (!materials || typeof materials !== 'object') return false;
  return (
    'color' in materials
    || 'baseColorFactor' in materials
    || 'metallic' in materials
    || 'metallicFactor' in materials
    || 'roughness' in materials
    || 'roughnessFactor' in materials
    || 'opacity' in materials
    || 'alphaMode' in materials
    || 'alphaCutoff' in materials
    || 'emissiveColor' in materials
    || 'emissiveFactor' in materials
    || 'doubleSided' in materials
  );
}

function lookupSurfaceMaterial(
  surfaceId: string,
  materials: GlbPbrMaterialInput | Readonly<Record<string, GlbPbrMaterialInput>> | undefined,
  altKey?: string,
): GlbPbrMaterialInput | undefined {
  if (!materials) return undefined;
  if (isDirectMaterialInput(materials)) return materials;
  const map = materials as Readonly<Record<string, GlbPbrMaterialInput>>;
  if (Object.hasOwn(map, surfaceId)) return map[surfaceId];
  if (altKey && Object.hasOwn(map, altKey)) return map[altKey];
  return undefined;
}

/** Encode one or more CAD preview packets as a self-contained glTF 2.0 binary asset. */
export function encodeCadPreviewGlb(input: unknown, options?: CadPreviewGlbOptions): ArrayBuffer {
  const sources = Array.isArray(input) ? input : [input];
  if (sources.length < 1 || sources.length > MAX_GLB_PREVIEW_PACKETS) throw new RangeError(`GLB needs 1..${MAX_GLB_PREVIEW_PACKETS} preview packets`);
  const meshes: PreparedCadMesh[] = sources.map(source => prepareCadPreviewMesh(source, 0.001));
  const names = new Set(meshes.map(mesh => mesh.surfaceId));
  if (names.size !== meshes.length) throw new RangeError('GLB surfaceId values must be unique');
  const metadata = meshes.map(mesh => ({
    previewPacketVersion: 0,
    surfaceId: mesh.surfaceId,
    revision: mesh.revision,
    sourceLengthUnit: 'mm',
    approximate: true,
  }));
  return encodeMeshes(meshes, metadata, undefined, options).glb;
}

/**
 * Encode one or more CAD preview packets to GLB with face-unwrapped `TEXCOORD_0` UVs,
 * preserved `_CAD_UV`, optional PBR material / `COLOR_0` mapping, and a structured UV quality report (#4066).
 */
export function encodeCadPreviewGlbWithReport(
  input: unknown,
  options: CadPreviewGlbOptions = {},
): CadPreviewGlbExportResult {
  const sources = Array.isArray(input) ? input : [input];
  if (sources.length < 1 || sources.length > MAX_GLB_PREVIEW_PACKETS) throw new RangeError(`GLB needs 1..${MAX_GLB_PREVIEW_PACKETS} preview packets`);
  const meshes: PreparedCadMesh[] = sources.map(source => prepareCadPreviewMesh(source, 0.001));
  const names = new Set(meshes.map(mesh => mesh.surfaceId));
  if (names.size !== meshes.length) throw new RangeError('GLB surfaceId values must be unique');
  const effectiveOptions: CadPreviewGlbOptions = {
    ...options,
    textureUv: options.textureUv ?? true,
  };
  const metadata = meshes.map(mesh => ({
    previewPacketVersion: 0,
    surfaceId: mesh.surfaceId,
    revision: mesh.revision,
    sourceLengthUnit: 'mm',
    approximate: true,
  }));
  const encoded = encodeMeshes(meshes, metadata, undefined, effectiveOptions);
  return {
    glb: encoded.glb,
    report: Object.freeze({
      schema: 'barocss-cad-preview-glb-report',
      version: 1,
      outputBytes: encoded.glb.byteLength,
      surfaces: Object.freeze(encoded.surfaceReports),
      ...(encoded.uvReport ? { uvReport: encoded.uvReport } : {}),
      materials: Object.freeze(encoded.materials),
    }),
  };
}

/** Encode the CAD engine's native face mesh, retaining result-scoped face bindings. */
export function encodeOwnNativeFaceMeshGlb(input: unknown, displayId: string, packetRevision: number): ArrayBuffer {
  const prepared = prepareOwnNativeFaceMesh(input, displayId, packetRevision);
  return encodeMeshes([prepareCadPreviewMesh(prepared.packet, 0.001)], [{
    previewPacketVersion: 0, surfaceId: displayId, revision: packetRevision,
    sourceLengthUnit: 'mm', approximate: true, nativeFrame: 'part-xyz',
    context: prepared.context, faces: prepared.faces,
  }]).glb;
}

/** Internal native-source display writer. Native source validation lives in native.ts. */
export function encodeNativePreviewGlb(
  meshes: PreparedCadMesh[], metadata: Record<string, unknown>[],
  curves: NativeGlbCurve[], assetMetadata: Record<string, unknown>,
  uvPbr?: CadPreviewGlbOptions & { readonly materialLookupKeys?: readonly (string | undefined)[] },
): ArrayBuffer {
  return encodeMeshes(meshes, metadata, { curves, assetMetadata, maxBytes: NATIVE_GLB_MAX_BYTES }, uvPbr).glb;
}

/** Internal native-source display writer returning UV quality & material report alongside GLB bytes (#4066). */
export function encodeNativePreviewGlbWithReport(
  meshes: PreparedCadMesh[], metadata: Record<string, unknown>[],
  curves: NativeGlbCurve[], assetMetadata: Record<string, unknown>,
  uvPbr?: CadPreviewGlbOptions & { readonly materialLookupKeys?: readonly (string | undefined)[] },
): {
  readonly glb: ArrayBuffer;
  readonly surfaceReports: readonly CadPreviewGlbSurfaceReport[];
  readonly uvReport?: GlbUvReport;
  readonly materials: readonly GlbPbrMaterialOutput[];
} {
  return encodeMeshes(meshes, metadata, { curves, assetMetadata, maxBytes: NATIVE_GLB_MAX_BYTES }, uvPbr);
}

function encodeFloat32Bytes(values: Float32Array): Uint8Array {
  const bytes = new Uint8Array(values.length * 4);
  const view = new DataView(bytes.buffer);
  for (let index = 0; index < values.length; index++) view.setFloat32(index * 4, values[index], true);
  return bytes;
}

function encodeUint16Bytes(values: Uint16Array): Uint8Array {
  const bytes = new Uint8Array(values.length * 2);
  const view = new DataView(bytes.buffer);
  for (let index = 0; index < values.length; index++) view.setUint16(index * 2, values[index], true);
  return bytes;
}

function encodeUint32Bytes(values: Uint32Array): Uint8Array {
  const bytes = new Uint8Array(values.length * 4);
  const view = new DataView(bytes.buffer);
  for (let index = 0; index < values.length; index++) view.setUint32(index * 4, values[index], true);
  return bytes;
}

interface GlbBinaryState {
  readonly chunks: Uint8Array[];
  readonly bufferViews: BufferView[];
  readonly accessors: Accessor[];
  binaryLength: number;
}

function glbAppendBytes(st: GlbBinaryState, bytes: Uint8Array, target: number): number {
  const padding = align4(st.binaryLength) - st.binaryLength;
  if (padding) {
    st.chunks.push(new Uint8Array(padding));
    st.binaryLength += padding;
  }
  const view = st.bufferViews.length;
  st.bufferViews.push({ buffer: 0, byteOffset: st.binaryLength, byteLength: bytes.byteLength, target });
  st.chunks.push(bytes);
  st.binaryLength += bytes.byteLength;
  return view;
}

function glbAddAttribute(st: GlbBinaryState, values: Float32Array, type: 'VEC2' | 'VEC3' | 'VEC4'): number {
  const accessor = st.accessors.length;
  const width = type === 'VEC4' ? 4 : type === 'VEC3' ? 3 : 2;
  st.accessors.push({
    bufferView: glbAppendBytes(st, encodeFloat32Bytes(values), ARRAY_BUFFER),
    componentType: FLOAT,
    count: values.length / width,
    type,
  });
  return accessor;
}

function encodeMeshes(
  meshes: PreparedCadMesh[], metadata: Record<string, unknown>[],
  native?: { curves: NativeGlbCurve[]; assetMetadata: Record<string, unknown>; maxBytes: number },
  uvPbr?: CadPreviewGlbOptions & { readonly materialLookupKeys?: readonly (string | undefined)[] },
): {
  readonly glb: ArrayBuffer;
  readonly surfaceReports: CadPreviewGlbSurfaceReport[];
  readonly uvReport?: GlbUvReport;
  readonly materials: GlbPbrMaterialOutput[];
} {
  const bin: GlbBinaryState = {
    chunks: [],
    bufferViews: [],
    accessors: [],
    binaryLength: 0,
  };
  const { chunks, bufferViews, accessors } = bin;

  const enableUv = uvPbr?.textureUv === true;
  const hasCustomMaterials = uvPbr?.materials !== undefined;
  const hasCustomColors = uvPbr?.vertexColors !== undefined;
  const enhancedMode = enableUv || hasCustomMaterials || hasCustomColors;

  const surfaceMaterials: GlbPbrMaterialOutput[] = [];
  const surfaceReports: CadPreviewGlbSurfaceReport[] = [];
  const collectedUvReports: GlbUvReport[] = [];

  if (!enhancedMode) {
    surfaceMaterials.push({
      name: DEFAULT_INTEROP_GLB_MATERIAL.name,
      doubleSided: DEFAULT_INTEROP_GLB_MATERIAL.doubleSided,
      pbrMetallicRoughness: {
        baseColorFactor: [...DEFAULT_INTEROP_GLB_MATERIAL.pbrMetallicRoughness.baseColorFactor],
        metallicFactor: DEFAULT_INTEROP_GLB_MATERIAL.pbrMetallicRoughness.metallicFactor,
        roughnessFactor: DEFAULT_INTEROP_GLB_MATERIAL.pbrMetallicRoughness.roughnessFactor,
      },
    });
  }

  const gltfMeshes = meshes.map((mesh, meshIdx) => {
    const altKey = uvPbr?.materialLookupKeys?.[meshIdx];
    const customColorBuf = uvPbr?.vertexColors
      ? (Object.hasOwn(uvPbr.vertexColors, mesh.surfaceId)
          ? uvPbr.vertexColors[mesh.surfaceId]
          : altKey && Object.hasOwn(uvPbr.vertexColors, altKey)
            ? uvPbr.vertexColors[altKey]
            : undefined)
      : undefined;

    let posF32 = mesh.positions;
    let normF32 = mesh.normals;
    let cadUvF32 = mesh.parameters;
    let texUvF32: Float32Array | null = null;
    let uvMin: readonly [number, number] | null = null;
    let uvMax: readonly [number, number] | null = null;
    let colorF32: Float32Array | null = null;
    let idxBuf: Uint16Array | Uint32Array = mesh.indices;
    let uvReport: GlbUvReport | undefined;

    if (customColorBuf !== undefined) {
      const vCount = mesh.positions.length / 3;
      if (customColorBuf.length !== vCount * 4) {
        throw new RangeError(`GLB vertexColors for "${mesh.surfaceId}" must have ${vCount * 4} RGBA floats`);
      }
      for (let i = 0; i < customColorBuf.length; i++) {
        if (!Number.isFinite(Number(customColorBuf[i]))) {
          throw new RangeError(`GLB vertexColors for "${mesh.surfaceId}" contains non-finite value`);
        }
      }
    }

    if (enableUv) {
      const atlas = generateGlbUvAtlas({
        positions: mesh.positions,
        normals: mesh.normals,
        indices: mesh.indices,
        cadUv: mesh.parameters,
        ...(customColorBuf ? { vertexColors: customColorBuf } : {}),
        ...(uvPbr?.uvPadding !== undefined ? { padding: uvPbr.uvPadding } : {}),
        ...(uvPbr?.maxChartAngleDeg !== undefined ? { maxChartAngleDeg: uvPbr.maxChartAngleDeg } : {}),
      });
      posF32 = atlas.positions;
      normF32 = atlas.normals;
      texUvF32 = atlas.uvs;
      uvMin = atlas.uvMin;
      uvMax = atlas.uvMax;
      if (atlas.cadUvs) cadUvF32 = atlas.cadUvs;
      if (atlas.vertexColors) colorF32 = atlas.vertexColors;
      idxBuf = atlas.positions.length / 3 > 65535 ? atlas.indices : Uint16Array.from(atlas.indices);
      uvReport = atlas.report;
      collectedUvReports.push(atlas.report);
    } else if (customColorBuf) {
      colorF32 = Float32Array.from(customColorBuf, v => {
        const n = Number(v);
        return n <= 0 ? 0 : n >= 1 ? 1 : n;
      });
    }

    const position = glbAddAttribute(bin, posF32, 'VEC3');
    const boundsMin = [Infinity, Infinity, Infinity], boundsMax = [-Infinity, -Infinity, -Infinity];
    for (let index = 0; index < posF32.length; index += 3) {
      for (let axis = 0; axis < 3; axis++) {
        boundsMin[axis] = Math.min(boundsMin[axis], posF32[index + axis]);
        boundsMax[axis] = Math.max(boundsMax[axis], posF32[index + axis]);
      }
    }
    accessors[position].min = boundsMin;
    accessors[position].max = boundsMax;
    const normal = glbAddAttribute(bin, normF32, 'VEC3');
    // CAD parameters are application data. They are kept strictly separate from normalized TEXCOORD_0 UVs.
    const parameter = glbAddAttribute(bin, cadUvF32, 'VEC2');
    const attributes: Record<string, number> = {
      POSITION: position,
      NORMAL: normal,
      _CAD_UV: parameter,
    };
    if (texUvF32 && uvMin && uvMax) {
      const texCoord = glbAddAttribute(bin, texUvF32, 'VEC2');
      accessors[texCoord].min = [uvMin[0], uvMin[1]];
      accessors[texCoord].max = [uvMax[0], uvMax[1]];
      attributes.TEXCOORD_0 = texCoord;
    }
    if (colorF32) {
      attributes.COLOR_0 = glbAddAttribute(bin, colorF32, 'VEC4');
    }

    const indices = accessors.length;
    if (idxBuf instanceof Uint32Array) {
      accessors.push({
        bufferView: glbAppendBytes(bin, encodeUint32Bytes(idxBuf), ELEMENT_ARRAY_BUFFER),
        componentType: UNSIGNED_INT,
        count: idxBuf.length,
        type: 'SCALAR',
      });
    } else {
      accessors.push({
        bufferView: glbAppendBytes(bin, encodeUint16Bytes(idxBuf), ELEMENT_ARRAY_BUFFER),
        componentType: UNSIGNED_SHORT,
        count: idxBuf.length,
        type: 'SCALAR',
      });
    }

    let matIndex = 0;
    if (enhancedMode) {
      const matInput = lookupSurfaceMaterial(mesh.surfaceId, uvPbr?.materials, altKey);
      const resolved = resolveGlbPbrMaterial(matInput, DEFAULT_INTEROP_GLB_MATERIAL, matInput?.name ?? DEFAULT_INTEROP_GLB_MATERIAL.name);
      matIndex = surfaceMaterials.length;
      surfaceMaterials.push(resolved);
    }

    surfaceReports.push({
      surfaceId: mesh.surfaceId,
      materialName: surfaceMaterials[matIndex].name,
      hasTextureUv: texUvF32 !== null,
      hasVertexColors: colorF32 !== null,
      ...(uvReport ? { uvReport } : {}),
    });

    return {
      name: mesh.surfaceId,
      primitives: [{ attributes, indices, material: matIndex, mode: 4 }],
    };
  });

  const curveMaterialIndex = surfaceMaterials.length;
  const curveMeshes = (native?.curves ?? []).map(curve => {
    const pointCount = curve.positions.length / 3;
    if (curve.sampleVersion !== undefined && curve.sampleVersion !== 1) {
      throw new RangeError('GLB Curve sample version must be 1 when present');
    }
    const maximumPoints = curve.sampleVersion === 1 ? 4093 : 1025;
    if (!Number.isInteger(pointCount) || pointCount < 2 || pointCount > maximumPoints ||
        curve.parameters.length !== pointCount || curve.intervals.length !== pointCount - 1 ||
        !curve.positions.every(Number.isFinite)) throw new RangeError('GLB Curve has invalid sample points');
    for (let index = 1; index < pointCount; index++) {
      const a = (index - 1) * 3, b = index * 3;
      if (curve.positions[a] === curve.positions[b] && curve.positions[a + 1] === curve.positions[b + 1] &&
          curve.positions[a + 2] === curve.positions[b + 2]) throw new RangeError('GLB Curve has a collapsed segment');
    }
    const position = glbAddAttribute(bin, curve.positions, 'VEC3');
    const boundsMin = [Infinity, Infinity, Infinity], boundsMax = [-Infinity, -Infinity, -Infinity];
    for (let index = 0; index < curve.positions.length; index += 3) {
      for (let axis = 0; axis < 3; axis++) {
        boundsMin[axis] = Math.min(boundsMin[axis], curve.positions[index + axis]);
        boundsMax[axis] = Math.max(boundsMax[axis], curve.positions[index + axis]);
      }
    }
    accessors[position].min = boundsMin;
    accessors[position].max = boundsMax;
    const indices = accessors.length;
    accessors.push({ bufferView: glbAppendBytes(bin, encodeUint16Bytes(Uint16Array.from({ length: pointCount }, (_, index) => index)),
      ELEMENT_ARRAY_BUFFER), componentType: UNSIGNED_SHORT, count: pointCount, type: 'SCALAR' });
    return { name: curve.curveId, primitives: [{ attributes: { POSITION: position }, indices, material: curveMaterialIndex, mode: 3 }] };
  });

  const combinedUvReport = collectedUvReports.length > 0 ? aggregateGlbUvReports(collectedUvReports) : undefined;
  const allMaterials: GlbPbrMaterialOutput[] = [
    ...surfaceMaterials,
    ...(native?.curves.length
      ? [{
          name: 'CAD Curve preview',
          doubleSided: true,
          pbrMetallicRoughness: {
            baseColorFactor: [0.9, 0.25, 0.1, 1] as [number, number, number, number],
            metallicFactor: 0,
            roughnessFactor: 1,
          },
        }]
      : []),
  ];

  const assetExtras = native
    ? {
        barocss: {
          ...native.assetMetadata,
          ...(combinedUvReport ? { uvReport: combinedUvReport } : {}),
        },
      }
    : combinedUvReport
      ? { barocss: { uvReport: combinedUvReport } }
      : undefined;

  const paddedBinaryLength = align4(bin.binaryLength);
  const document = {
    asset: {
      version: '2.0',
      generator: '@barocss/cad-interop',
      ...(assetExtras ? { extras: assetExtras } : {}),
    },
    scene: 0,
    scenes: [{ nodes: [...meshes, ...(native?.curves ?? [])].map((_, index) => index) }],
    nodes: [...meshes.map((mesh, index) => ({ mesh: index, name: mesh.surfaceId,
      extras: { barocss: metadata[index] } })),
      ...(native?.curves ?? []).map((curve, index) => ({ mesh: meshes.length + index, name: curve.curveId,
        extras: { barocss: { kind: 'curve', curveId: curve.curveId, sourceLengthUnit: 'mm',
          displayLengthUnit: 'm', approximate: true, parameters: curve.parameters,
          intervals: curve.intervals,
          ...(curve.sampleVersion === 1 ? { sampleVersion: 1 } : {}),
          ...(curve.nodeMetadata ?? {}) } } }))],
    meshes: [...gltfMeshes, ...curveMeshes],
    materials: allMaterials,
    buffers: [{ byteLength: paddedBinaryLength }],
    bufferViews,
    accessors,
  };
  const json = new TextEncoder().encode(JSON.stringify(document));
  const paddedJsonLength = align4(json.byteLength);
  const totalLength = 12 + 8 + paddedJsonLength + 8 + paddedBinaryLength;
  if (native && totalLength > native.maxBytes) throw new RangeError('BaroCAD GLB exceeds 1 MiB');
  const output = new ArrayBuffer(totalLength);
  const bytes = new Uint8Array(output);
  const header = new DataView(output);
  header.setUint32(0, 0x46546c67, true); // glTF
  header.setUint32(4, 2, true);
  header.setUint32(8, totalLength, true);
  header.setUint32(12, paddedJsonLength, true);
  header.setUint32(16, 0x4e4f534a, true); // JSON
  bytes.set(json, 20);
  bytes.fill(0x20, 20 + json.byteLength, 20 + paddedJsonLength);
  const binaryHeader = 20 + paddedJsonLength;
  header.setUint32(binaryHeader, paddedBinaryLength, true);
  header.setUint32(binaryHeader + 4, 0x004e4942, true); // BIN
  let offset = binaryHeader + 8;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return {
    glb: output,
    surfaceReports,
    ...(combinedUvReport ? { uvReport: combinedUvReport } : {}),
    materials: allMaterials,
  };
}
