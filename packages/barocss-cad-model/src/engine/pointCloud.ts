// Point cloud model helpers: import into content-addressed blobs, property coloring/filtering/LOD evaluation,
// octree spatial indexing, and scan-point snapping queries.
import {
  buildPointCloudDisplayBuffers,
  buildPointCloudOctree,
  computePointCloudBounds,
  computePointCloudFilterMask,
  queryNearestToPoint,
  queryRayPointCloud,
  queryScreenPointCloud,
  type PointCloudAxis,
  type PointCloudBounds,
  type PointCloudColorMode,
  type PointCloudColormap,
  type PointCloudDataLike,
  type PointCloudNearestHit,
  type PointCloudOctree,
  type PointCloudRayHit,
  type PointCloudScalarChannel,
  type PointCloudScreenHit,
} from '@barocss/cad';
import { EXTENSION_KEYS, getExtension } from '../util/extensions';
import { featureId, serialOf } from '../doc/ids';
import type {
  ModelNode,
  PointCloudDisplaySettings,
  PointCloudFileFormat,
  PointCloudNode,
  StudioDoc,
} from '../doc/types';
import { getBlob, pointCloudNodeBlobs, positionsArray } from './blobs';
import type { DisplayMesh } from './mesh';
import { refusal } from './refusal';

export const DEFAULT_POINT_CLOUD_MAX_DISPLAY_POINTS = 300_000;
export const DEFAULT_POINT_CLOUD_SIZE_PX = 3;
export const DEFAULT_POINT_CLOUD_UNIFORM_COLOR = '#38bdf8';

export interface PointCloudScalarSummary {
  readonly name: string;
  readonly min: number;
  readonly max: number;
}

export interface PointCloudBodyDisplay {
  readonly colorMode: PointCloudColorMode;
  readonly colorProperty?: string;
  readonly elevationAxis: PointCloudAxis;
  readonly colormap: PointCloudColormap;
  readonly uniformColor: string;
  readonly pointSize: number;
  readonly subsample: number;
  readonly maxDisplayPoints?: number;
  readonly filterProperty?: string;
  readonly filterMin?: number;
  readonly filterMax?: number;
}

export interface PointCloudBodyData {
  readonly format: PointCloudFileFormat;
  readonly unit: string;
  readonly pointCount: number;
  readonly activeCount: number;
  readonly displayedCount: number;
  readonly bounds: PointCloudBounds;
  readonly hasRgb: boolean;
  readonly hasNormals: boolean;
  readonly hasIntensity: boolean;
  readonly scalarChannels: readonly PointCloudScalarSummary[];
  readonly effectiveColorMode: PointCloudColorMode;
  readonly valueRange: readonly [number, number] | null;
  readonly display: PointCloudBodyDisplay;
  readonly rawPositions: Float32Array | Float64Array;
  readonly rawIntensity?: Float32Array;
  readonly rawScalars?: Readonly<Record<string, Float32Array | Float64Array>>;
  readonly positions: Float32Array | Float64Array;
  readonly colors: Float32Array;
  readonly sourceIndices: Uint32Array;
}

export interface ImportedPointCloudResult {
  readonly node: PointCloudNode;
  readonly pointCount: number;
  readonly scalarChannels: readonly PointCloudScalarSummary[];
  readonly warnings: readonly string[];
}

const EMPTY_F32 = new Float32Array(0);
const EMPTY_U32 = new Uint32Array(0);

function emptyPointCloudDisplayMesh(bounds: PointCloudBounds): DisplayMesh {
  return {
    positions: EMPTY_F32,
    normals: EMPTY_F32,
    faceOfVertex: EMPTY_F32,
    indices: EMPTY_U32,
    faces: [],
    edgeLines: EMPTY_F32,
    edgeOfSegment: EMPTY_F32,
    edges: [],
    bounds: {
      min: [bounds.min[0], bounds.min[1], bounds.min[2]],
      max: [bounds.max[0], bounds.max[1], bounds.max[2]],
    },
  };
}


export type PointCloudFormat = 'ply' | 'xyz' | 'pts' | 'e57';
export type PointCloudUnit = 'mm' | 'cm' | 'm' | 'in' | 'ft';
export interface ParsePointCloudOptions {
  readonly filename?: string;
  readonly format?: PointCloudFormat;
  readonly unit?: PointCloudUnit;
}
export interface PointCloudParsed {
  readonly format: PointCloudFormat;
  readonly pointCount: number;
  readonly unit: PointCloudUnit;
  readonly positions: Float32Array | Float64Array;
  readonly colors?: Uint8Array;
  readonly normals?: Float32Array;
  readonly intensity?: Float32Array;
  readonly scalars: Readonly<Record<string, PointCloudScalarChannel>>;
  readonly bounds: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] };
  readonly warnings: readonly string[];
}
export interface ConvergentMeshExtension {
  readonly readPointCloud?: (
    input: string | ArrayBuffer | Uint8Array,
    options?: ParsePointCloudOptions,
  ) => PointCloudParsed;
}

/** Parse a PLY, XYZ/CSV, PTS, or E57 file and store its numeric arrays cleanly as deduplicated blobs. */
export async function importPointCloudFile(
  input: string | ArrayBuffer | Uint8Array,
  options: ParsePointCloudOptions & { name?: string; display?: PointCloudDisplaySettings } = {},
): Promise<ImportedPointCloudResult> {
  const ext = getExtension<ConvergentMeshExtension>(EXTENSION_KEYS.convergentMesh);
  if (!ext?.readPointCloud) {
    throw refusal(
      'BAD_VALUE',
      `Extension "${EXTENSION_KEYS.convergentMesh}" (readPointCloud) is not registered. Call registerExtension("${EXTENSION_KEYS.convergentMesh}", impl) before importing point clouds.`,
    );
  }
  let parsed: PointCloudParsed;
  try {
    parsed = ext.readPointCloud(input, options);
  } catch (err) {
    if (err instanceof Error && err.name === 'PointCloudImportError') {
      const importErr = err as Error & { code?: string; format?: PointCloudFormat };
      throw refusal('BAD_VALUE', importErr.message, { code: importErr.code, format: importErr.format });
    }
    throw err;
  }

  const scalarArrays: Record<string, Float32Array | Float64Array> = {};
  const scalarRanges: Record<string, [number, number]> = {};
  const scalarChannels: PointCloudScalarSummary[] = [];
  for (const [k, ch] of Object.entries(parsed.scalars)) {
    scalarArrays[k] = ch.values;
    scalarRanges[k] = [ch.min, ch.max];
    scalarChannels.push({ name: k, min: ch.min, max: ch.max });
  }

  const defaultColorMode: PointCloudColorMode = options.display?.colorMode
    ?? (parsed.colors ? 'rgb' : parsed.intensity ? 'intensity' : 'elevation');

  const baseName = (options.name || options.filename || 'Scan').replace(/\.(ply|xyz|csv|txt|asc|pts|e57)$/i, '').trim() || 'Scan';
  const baseNode: PointCloudNode = {
    kind: 'point-cloud',
    name: baseName,
    format: parsed.format,
    unit: parsed.unit,
    pointCount: parsed.pointCount,
    bounds: parsed.bounds,
    ...(parsed.colors ? { hasRgb: true } : {}),
    ...(parsed.normals ? { hasNormals: true } : {}),
    ...(parsed.intensity ? { hasIntensity: true } : {}),
    ...(Object.keys(scalarRanges).length > 0 ? { scalarRanges } : {}),
    display: {
      colorMode: defaultColorMode,
      elevationAxis: 'z',
      colormap: defaultColorMode === 'intensity' ? 'viridis' : 'turbo',
      uniformColor: DEFAULT_POINT_CLOUD_UNIFORM_COLOR,
      pointSize: DEFAULT_POINT_CLOUD_SIZE_PX,
      subsample: 1,
      ...options.display,
    },
  };

  const node = await pointCloudNodeBlobs(baseNode, {
    positions: parsed.positions,
    ...(parsed.colors ? { colors: parsed.colors } : {}),
    ...(parsed.normals ? { normals: parsed.normals } : {}),
    ...(parsed.intensity ? { intensity: parsed.intensity } : {}),
    ...(Object.keys(scalarArrays).length > 0 ? { scalars: scalarArrays } : {}),
  });

  return {
    node,
    pointCount: parsed.pointCount,
    scalarChannels,
    warnings: parsed.warnings,
  };
}

function loadRawPointCloudData(node: PointCloudNode): {
  data: PointCloudDataLike;
  rawScalars: Record<string, Float32Array | Float64Array>;
  scalarChannels: PointCloudScalarSummary[];
} {
  let positions: Float32Array | Float64Array | undefined;
  let colors: Uint8Array | undefined;
  let normals: Float32Array | undefined;
  let intensity: Float32Array | undefined;
  const rawScalars: Record<string, Float32Array | Float64Array> = {};
  const scalars: Record<string, PointCloudScalarChannel> = {};
  const scalarChannels: PointCloudScalarSummary[] = [];

  if (node.blob) {
    const pos = getBlob(node.blob.positions);
    if (!(pos instanceof Float32Array || pos instanceof Float64Array)) {
      throw refusal('MESH_NOT_LOADED', `Point cloud data (${node.blob.positions.slice(0, 12)}…) is not loaded: reopen the file it was saved in.`);
    }
    positions = pos;

    if (node.blob.colors) {
      const col = getBlob(node.blob.colors);
      if (col instanceof Uint8Array) colors = col;
    }
    if (node.blob.normals) {
      const nrm = getBlob(node.blob.normals);
      if (nrm instanceof Float32Array) normals = nrm;
    }
    if (node.blob.intensity) {
      const int = getBlob(node.blob.intensity);
      if (int instanceof Float32Array) intensity = int;
    }
    if (node.blob.scalars) {
      for (const [k, hash] of Object.entries(node.blob.scalars)) {
        const arr = getBlob(hash);
        if (arr instanceof Float32Array || arr instanceof Float64Array) rawScalars[k] = arr;
      }
    }
  } else {
    positions = positionsArray(node.positions ?? []);
    if (node.colors) colors = Uint8Array.from(node.colors);
    if (node.normals) normals = Float32Array.from(node.normals);
    if (node.intensity) intensity = Float32Array.from(node.intensity);
    if (node.scalars) {
      for (const [k, arr] of Object.entries(node.scalars)) rawScalars[k] = Float32Array.from(arr);
    }
  }

  if (intensity && !rawScalars.intensity) rawScalars.intensity = intensity;
  for (const [k, arr] of Object.entries(rawScalars)) {
    const saved = node.scalarRanges?.[k];
    let min = saved?.[0] ?? Infinity;
    let max = saved?.[1] ?? -Infinity;
    if (!saved) {
      for (let i = 0; i < arr.length; i++) {
        const v = arr[i];
        if (!Number.isFinite(v)) continue;
        if (v < min) min = v;
        if (v > max) max = v;
      }
      if (!Number.isFinite(min)) { min = 0; max = 0; }
    }
    scalars[k] = { name: k, values: arr, min, max };
    scalarChannels.push({ name: k, min, max });
  }

  const pointCount = Math.floor(positions.length / 3);
  const bounds = node.bounds ?? computePointCloudBounds(positions, pointCount);
  return {
    data: {
      pointCount,
      positions,
      ...(colors ? { colors } : {}),
      ...(normals ? { normals } : {}),
      ...(intensity ? { intensity } : {}),
      ...(Object.keys(scalars).length ? { scalars } : {}),
      bounds,
    },
    rawScalars,
    scalarChannels,
  };
}

function normalizedDisplaySettings(node: PointCloudNode, data: PointCloudDataLike): PointCloudBodyDisplay {
  const d = node.display ?? {};
  const defaultMode: PointCloudColorMode = d.colorMode
    ?? (data.colors ? 'rgb' : data.intensity || data.scalars?.intensity ? 'intensity' : 'elevation');
  return {
    colorMode: defaultMode,
    ...(d.colorProperty ? { colorProperty: d.colorProperty } : {}),
    elevationAxis: d.elevationAxis ?? 'z',
    colormap: d.colormap ?? (defaultMode === 'intensity' ? 'viridis' : 'turbo'),
    uniformColor: d.uniformColor ?? DEFAULT_POINT_CLOUD_UNIFORM_COLOR,
    pointSize: typeof d.pointSize === 'number' && Number.isFinite(d.pointSize) ? Math.max(1, Math.min(20, d.pointSize)) : DEFAULT_POINT_CLOUD_SIZE_PX,
    subsample: typeof d.subsample === 'number' && Number.isFinite(d.subsample) ? Math.max(0.01, Math.min(1, d.subsample)) : 1,
    ...(d.maxDisplayPoints !== undefined ? { maxDisplayPoints: d.maxDisplayPoints } : { maxDisplayPoints: DEFAULT_POINT_CLOUD_MAX_DISPLAY_POINTS }),
    ...(d.filterProperty !== undefined ? { filterProperty: d.filterProperty } : {}),
    ...(d.filterMin !== undefined && Number.isFinite(d.filterMin) ? { filterMin: d.filterMin } : {}),
    ...(d.filterMax !== undefined && Number.isFinite(d.filterMax) ? { filterMax: d.filterMax } : {}),
  };
}

const evaluatedPointCloudCache = new WeakMap<ModelNode, PointCloudBodyData>();

/** Evaluate one `point-cloud` document node into its GPU-ready display buffers & metadata (memoized by node identity). */
export function evaluatePointCloudData(node: Extract<ModelNode, { kind: 'point-cloud' }>): PointCloudBodyData {
  const cached = evaluatedPointCloudCache.get(node);
  if (cached) return cached;

  const { data, rawScalars, scalarChannels } = loadRawPointCloudData(node);
  const display = normalizedDisplaySettings(node, data);
  const buffers = buildPointCloudDisplayBuffers(data, display);

  const built: PointCloudBodyData = {
    format: node.format,
    unit: node.unit,
    pointCount: data.pointCount,
    activeCount: buffers.activeCount,
    displayedCount: buffers.displayedCount,
    bounds: buffers.bounds,
    hasRgb: !!data.colors,
    hasNormals: !!data.normals,
    hasIntensity: !!data.intensity || !!rawScalars.intensity,
    scalarChannels,
    effectiveColorMode: buffers.effectiveColorMode,
    valueRange: buffers.valueRange ? [buffers.valueRange[0], buffers.valueRange[1]] : null,
    display,
    rawPositions: data.positions,
    ...(data.intensity ? { rawIntensity: data.intensity } : {}),
    ...(Object.keys(rawScalars).length ? { rawScalars } : {}),
    positions: buffers.positions,
    colors: buffers.colors,
    sourceIndices: buffers.sourceIndices,
  };
  evaluatedPointCloudCache.set(node, built);
  return built;
}

export interface EvaluatedPointCloudEntry {
  readonly key: string;
  readonly ref: { readonly node: number; readonly side: 'solid' };
  readonly family: 'point-cloud';
  readonly mesh: DisplayMesh;
  readonly pointCloud: PointCloudBodyData;
  readonly volume: null;
  readonly mass: null;
  readonly notes?: readonly { readonly text: string; readonly warning?: boolean }[];
}

/** Evaluate all active (non-suppressed) `point-cloud` nodes in `doc`. */
export function evaluatePointCloudBodies(doc: StudioDoc): EvaluatedPointCloudEntry[] {
  const out: EvaluatedPointCloudEntry[] = [];
  for (let i = 0; i < doc.nodes.length; i++) {
    const node = doc.nodes[i];
    if (!node || node.kind !== 'point-cloud' || node.suppressed) continue;
    const pc = evaluatePointCloudData(node);
    const id = featureId(doc.nodes, i);
    const serial = serialOf(id);
    const key = serial >= 0 ? `b${serial}` : id;
    out.push({
      key,
      ref: { node: i, side: 'solid' },
      family: 'point-cloud',
      mesh: emptyPointCloudDisplayMesh(pc.bounds),
      pointCloud: pc,
      volume: null,
      mass: null,
      notes: [
        { text: `${pc.format.toUpperCase()} scan · ${pc.pointCount.toLocaleString()} points (${pc.displayedCount.toLocaleString()} displayed, units: ${pc.unit})` },
      ],
    });
  }
  return out;
}

const octreeCache = new WeakMap<Float32Array | Float64Array, PointCloudOctree>();

/** Return the lazily built and cached spatial octree over a point cloud's full scan points. */
export function pointCloudOctreeOf(pc: PointCloudBodyData): PointCloudOctree {
  let tree = octreeCache.get(pc.rawPositions);
  if (!tree) {
    tree = buildPointCloudOctree(pc.rawPositions, { bounds: computePointCloudBounds(pc.rawPositions, pc.pointCount) });
    octreeCache.set(pc.rawPositions, tree);
  }
  return tree;
}

function activePointCloudFilterMask(pc: PointCloudBodyData): Uint8Array | null {
  if (pc.display.filterMin === undefined && pc.display.filterMax === undefined) return null;
  const scalars: Record<string, PointCloudScalarChannel> = {};
  if (pc.rawScalars) {
    for (const [k, arr] of Object.entries(pc.rawScalars)) {
      const ch = pc.scalarChannels.find(s => s.name === k);
      scalars[k] = { name: k, values: arr, min: ch?.min ?? 0, max: ch?.max ?? 1 };
    }
  }
  return computePointCloudFilterMask({
    pointCount: pc.pointCount,
    positions: pc.rawPositions,
    ...(pc.rawIntensity ? { intensity: pc.rawIntensity } : {}),
    scalars,
  }, pc.display);
}

/** Snap screen cursor `(cursorX, cursorY)` to the exact 3D scan point within `pixelRadius` CSS px. */
export function snapPointCloudScreen(
  pc: PointCloudBodyData,
  project: (point: readonly [number, number, number]) => readonly number[],
  cursorX: number,
  cursorY: number,
  pixelRadius = 10,
  options: { clipPlane?: { normal: readonly [number, number, number]; offset: number } | null; displayedOnly?: boolean } = {},
): PointCloudScreenHit | null {
  const tree = pointCloudOctreeOf(pc);
  const filterMask = activePointCloudFilterMask(pc);
  return queryScreenPointCloud(tree, pc.rawPositions, project, cursorX, cursorY, pixelRadius, {
    filterMask,
    clipPlane: options.clipPlane ?? null,
    subsetIndices: options.displayedOnly && pc.displayedCount < pc.activeCount ? pc.sourceIndices : null,
  });
}

/** Find the closest 3D scan point to `target`. */
export function snapPointCloudNearest(
  pc: PointCloudBodyData,
  target: readonly [number, number, number],
  maxDistance?: number,
): PointCloudNearestHit | null {
  return queryNearestToPoint(pointCloudOctreeOf(pc), pc.rawPositions, target, {
    maxDistance,
    filterMask: activePointCloudFilterMask(pc),
  });
}

/** Find the closest scan point to a 3D world ray. */
export function snapPointCloudRay(
  pc: PointCloudBodyData,
  origin: readonly [number, number, number],
  direction: readonly [number, number, number],
  maxPerpDistance: number,
): PointCloudRayHit | null {
  return queryRayPointCloud(pointCloudOctreeOf(pc), pc.rawPositions, origin, direction, maxPerpDistance, {
    filterMask: activePointCloudFilterMask(pc),
  });
}

/** Return a shallow-copied document with patched display/coloring/filtering settings on a point-cloud node. */
export function withPointCloudDisplay(
  doc: StudioDoc,
  nodeIndex: number,
  patch: Partial<PointCloudDisplaySettings>,
): StudioDoc {
  const existing = doc.nodes[nodeIndex];
  if (!existing || existing.kind !== 'point-cloud') return doc;
  const nextDisplay: PointCloudDisplaySettings = { ...existing.display, ...patch };
  for (const k of ['filterProperty', 'filterMin', 'filterMax', 'colorProperty', 'maxDisplayPoints'] as const) {
    if (patch[k] === undefined && Object.prototype.hasOwnProperty.call(patch, k)) {
      delete nextDisplay[k];
    }
  }
  const nodes = doc.nodes.slice();
  nodes[nodeIndex] = { ...existing, display: nextDisplay };
  return { ...doc, nodes };
}
