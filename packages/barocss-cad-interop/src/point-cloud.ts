// Interop helpers for point cloud import, property coloring, spatial indexing, and glTF/GLB interchange.
import {
  buildPointCloudDisplayBuffers,
  buildPointCloudOctree,
  computePointCloudBounds,
  downsamplePointCloudIndices,
  queryNearestToPoint,
  queryPointsWithinRadius,
  queryRayPointCloud,
  queryScreenPointCloud,
  resolveScalarChannel,
  samplePointCloudColormap,
  type PointCloudAxis,
  type PointCloudBounds,
  type PointCloudColorMode,
  type PointCloudColormap,
  type PointCloudDataLike,
  type PointCloudDisplayBuffers,
  type PointCloudDisplayOptions,
  type PointCloudNearestHit,
  type PointCloudOctree,
  type PointCloudRayHit,
  type PointCloudScalarChannel,
  type PointCloudScreenHit,
} from '@barocss/cad';
import {
  encodeBinaryE57,
  indexPointCloud,
  parseE57PointCloud,
  parsePlyPointCloud,
  parsePtsPointCloud,
  parseXyzPointCloud,
  PointCloudImportError,
  readPointCloud,
  unitScaleToMM,
  type ParsePointCloudOptions,
  type PointCloudFormat,
  type PointCloudImportErrorCode,
  type PointCloudParsed,
  type PointCloudUnit,
} from '@barocss/plugin-convergent-mesh';

export {
  buildPointCloudDisplayBuffers,
  buildPointCloudOctree,
  computePointCloudBounds,
  downsamplePointCloudIndices,
  encodeBinaryE57,
  indexPointCloud,
  parseE57PointCloud,
  parsePlyPointCloud,
  parsePtsPointCloud,
  parseXyzPointCloud,
  PointCloudImportError,
  queryNearestToPoint,
  queryPointsWithinRadius,
  queryRayPointCloud,
  queryScreenPointCloud,
  readPointCloud,
  resolveScalarChannel,
  samplePointCloudColormap,
  unitScaleToMM,
};
export type {
  ParsePointCloudOptions,
  PointCloudAxis,
  PointCloudBounds,
  PointCloudColorMode,
  PointCloudColormap,
  PointCloudDataLike,
  PointCloudDisplayBuffers,
  PointCloudDisplayOptions,
  PointCloudFormat,
  PointCloudImportErrorCode,
  PointCloudNearestHit,
  PointCloudOctree,
  PointCloudParsed,
  PointCloudRayHit,
  PointCloudScalarChannel,
  PointCloudScreenHit,
  PointCloudUnit,
};

export interface CadPointCloudInterchangePacket {
  readonly version: 1;
  readonly id: string;
  readonly format: PointCloudFormat;
  readonly lengthUnit: 'mm';
  readonly pointCount: number;
  readonly displayedCount: number;
  readonly positions: Float32Array | Float64Array;
  readonly colors: Float32Array;
  readonly bounds: PointCloudBounds;
  readonly colorMode: PointCloudColorMode;
  readonly scalarNames: readonly string[];
}

/** Convert a parsed point cloud into a normalized interop display packet. */
export function preparePointCloudInterchangePacket(
  id: string,
  cloud: PointCloudParsed,
  options: PointCloudDisplayOptions = {},
): CadPointCloudInterchangePacket {
  const display = buildPointCloudDisplayBuffers(cloud, options);
  return {
    version: 1,
    id,
    format: cloud.format,
    lengthUnit: 'mm',
    pointCount: cloud.pointCount,
    displayedCount: display.displayedCount,
    positions: display.positions,
    colors: display.colors,
    bounds: display.bounds,
    colorMode: display.effectiveColorMode,
    scalarNames: Object.keys(cloud.scalars),
  };
}

/**
 * Encode a point cloud interchange packet into a valid glTF 2.0 binary (`.glb`) asset
 * containing a `POINTS` primitive (positions in metres + `COLOR_0` linear sRGB attributes).
 */
export function encodePointCloudGlb(packet: CadPointCloudInterchangePacket): ArrayBuffer {
  const n = packet.displayedCount;
  if (!Number.isInteger(n) || n < 0) {
    throw new RangeError(`encodePointCloudGlb: displayedCount must be a non-negative integer (got ${n})`);
  }
  if (packet.positions.length < n * 3) {
    throw new RangeError(
      `encodePointCloudGlb: positions length (${packet.positions.length}) is smaller than displayedCount * 3 (${n * 3})`,
    );
  }
  if (packet.colors.length < n * 3) {
    throw new RangeError(
      `encodePointCloudGlb: colors length (${packet.colors.length}) is smaller than displayedCount * 3 (${n * 3})`,
    );
  }

  const extrasMeta = {
    barocssPointCloud: {
      format: packet.format,
      pointCount: packet.pointCount,
      displayedCount: n,
      colorMode: packet.colorMode,
      scalarNames: packet.scalarNames,
    },
  };

  // glTF 2.0 forbids zero-length buffers, bufferViews, accessors, and empty BIN chunks (#3885).
  if (n === 0) {
    const emptyJsonObj = {
      asset: { version: '2.0', generator: '@barocss/cad-interop' },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ name: packet.id, extras: extrasMeta }],
    };
    const enc = new TextEncoder();
    const rawJson = enc.encode(JSON.stringify(emptyJsonObj));
    const paddedJsonLen = (rawJson.byteLength + 3) & ~3;
    const totalLen = 12 + 8 + paddedJsonLen;
    const out = new ArrayBuffer(totalLen);
    const view = new DataView(out);
    const bytes = new Uint8Array(out);
    view.setUint32(0, 0x46546c67, true); // glTF
    view.setUint32(4, 2, true);
    view.setUint32(8, totalLen, true);
    view.setUint32(12, paddedJsonLen, true);
    view.setUint32(16, 0x4e4f534a, true); // JSON
    bytes.set(rawJson, 20);
    bytes.fill(0x20, 20 + rawJson.byteLength, 20 + paddedJsonLen);
    return out;
  }

  const posBytes = n * 12;
  const colBytes = n * 12;
  const binLength = ((posBytes + colBytes + 3) & ~3);
  const posM = new Float32Array(n * 3);
  const colF = new Float32Array(n * 3);

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < n; i++) {
    const k = 3 * i;
    const rx = packet.positions[k];
    const ry = packet.positions[k + 1];
    const rz = packet.positions[k + 2];
    if (!Number.isFinite(rx) || !Number.isFinite(ry) || !Number.isFinite(rz)) {
      throw new RangeError(`encodePointCloudGlb: non-finite position at point ${i} ([${rx}, ${ry}, ${rz}])`);
    }
    posM[k] = rx * 0.001;
    posM[k + 1] = ry * 0.001;
    posM[k + 2] = rz * 0.001;
    // Read back exact Float32 values stored in the binary buffer so accessor min/max match glTF 2.0 strictly (#3885).
    const fx = posM[k] === 0 ? 0 : posM[k];
    const fy = posM[k + 1] === 0 ? 0 : posM[k + 1];
    const fz = posM[k + 2] === 0 ? 0 : posM[k + 2];
    if (!Number.isFinite(fx) || !Number.isFinite(fy) || !Number.isFinite(fz)) {
      throw new RangeError(`encodePointCloudGlb: position overflows Float32 at point ${i}`);
    }
    if (fx < minX) minX = fx; if (fy < minY) minY = fy; if (fz < minZ) minZ = fz;
    if (fx > maxX) maxX = fx; if (fy > maxY) maxY = fy; if (fz > maxZ) maxZ = fz;

    const cr = packet.colors[k];
    const cg = packet.colors[k + 1];
    const cb = packet.colors[k + 2];
    if (!Number.isFinite(cr) || !Number.isFinite(cg) || !Number.isFinite(cb)) {
      throw new RangeError(`encodePointCloudGlb: non-finite color at point ${i} ([${cr}, ${cg}, ${cb}])`);
    }
    colF[k] = cr;
    colF[k + 1] = cg;
    colF[k + 2] = cb;
  }

  const jsonObj = {
    asset: { version: '2.0', generator: '@barocss/cad-interop' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: packet.id }],
    meshes: [{
      name: packet.id,
      primitives: [{
        mode: 0, // POINTS
        attributes: { POSITION: 0, COLOR_0: 1 },
        extras: extrasMeta,
      }],
    }],
    buffers: [{ byteLength: binLength }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBytes, target: 34962 },
      { buffer: 0, byteOffset: posBytes, byteLength: colBytes, target: 34962 },
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: n,
        type: 'VEC3',
        min: [minX, minY, minZ],
        max: [maxX, maxY, maxZ],
      },
      {
        bufferView: 1,
        componentType: 5126,
        count: n,
        type: 'VEC3',
      },
    ],
  };

  const enc = new TextEncoder();
  const rawJson = enc.encode(JSON.stringify(jsonObj));
  const paddedJsonLen = (rawJson.byteLength + 3) & ~3;
  const totalLen = 12 + 8 + paddedJsonLen + 8 + binLength;

  const out = new ArrayBuffer(totalLen);
  const view = new DataView(out);
  const bytes = new Uint8Array(out);

  view.setUint32(0, 0x46546c67, true); // glTF
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLen, true);

  view.setUint32(12, paddedJsonLen, true);
  view.setUint32(16, 0x4e4f534a, true); // JSON
  bytes.set(rawJson, 20);
  bytes.fill(0x20, 20 + rawJson.byteLength, 20 + paddedJsonLen);

  const binChunkHeader = 20 + paddedJsonLen;
  view.setUint32(binChunkHeader, binLength, true);
  view.setUint32(binChunkHeader + 4, 0x004e4942, true); // BIN
  const binStart = binChunkHeader + 8;
  bytes.set(new Uint8Array(posM.buffer), binStart);
  bytes.set(new Uint8Array(colF.buffer), binStart + posBytes);

  return out;
}
