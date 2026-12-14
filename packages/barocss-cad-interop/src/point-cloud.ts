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
  const posBytes = n * 12;
  const colBytes = n * 12;
  const binLength = ((posBytes + colBytes + 3) & ~3);
  const posM = new Float32Array(n * 3);
  const colF = new Float32Array(n * 3);

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < n; i++) {
    const k = 3 * i;
    const x = packet.positions[k] * 0.001;
    const y = packet.positions[k + 1] * 0.001;
    const z = packet.positions[k + 2] * 0.001;
    posM[k] = x; posM[k + 1] = y; posM[k + 2] = z;
    if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
    if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
    colF[k] = packet.colors[k];
    colF[k + 1] = packet.colors[k + 1];
    colF[k + 2] = packet.colors[k + 2];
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
        extras: {
          barocssPointCloud: {
            format: packet.format,
            pointCount: packet.pointCount,
            displayedCount: packet.displayedCount,
            colorMode: packet.colorMode,
            scalarNames: packet.scalarNames,
          },
        },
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
        min: n > 0 ? [minX, minY, minZ] : [0, 0, 0],
        max: n > 0 ? [maxX, maxY, maxZ] : [0, 0, 0],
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
