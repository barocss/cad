import { BarocssError } from '../core/barocss-error.js';
import { prepareEngineScene } from './engine-scene.js';
import type { EngineSceneV0, PreparedEngineScene, PreparedEngineSceneDraw } from './engine-scene.js';

export const EngineInstancingDiagnosticCode = Object.freeze({
  INPUT: 'INPUT',
  DUPLICATE: 'DUPLICATE',
  TRANSFORM: 'TRANSFORM',
} as const);
export type EngineInstancingDiagnosticCode =
  typeof EngineInstancingDiagnosticCode[keyof typeof EngineInstancingDiagnosticCode];

export class EngineInstancingError extends BarocssError {
  readonly code: EngineInstancingDiagnosticCode;
  constructor(code: EngineInstancingDiagnosticCode, detail: string, cause?: unknown) {
    super(
      code,
      'Engine instancing: ' + detail,
      cause === undefined ? { maxLength: 1024 } : { cause, maxLength: 1024 },
    );
    this.name = 'EngineInstancingError';
    this.code = code;
  }
}

/** Input descriptor for a single drawable mesh instance in a large assembly. */
export interface InstancedDrawInput {
  /** Stable instance identifier (node ID or assembly occurrence ID). */
  readonly id: string;
  /** Shared mesh/geometry identifier; instances with the same geometryId and materialId batch together. */
  readonly geometryId: string;
  /** Material identifier required to share a single instanced draw call. */
  readonly materialId: string;
  /** Column-major 4x4 world transform matrix (16 finite numbers). */
  readonly worldMatrix: ArrayLike<number>;
  /** Optional column-major 3x3 normal matrix (9 finite numbers). Derived from worldMatrix when omitted. */
  readonly normalMatrix?: ArrayLike<number>;
  /** Triangles per instance of this geometry (defaults to 0 if omitted). */
  readonly triangleCount?: number;
  /** Whether the instance is visible (defaults to true; hidden instances are skipped). */
  readonly visible?: boolean;
  /** Optional positive integer pick/instance ID (auto-assigned sequentially when omitted). */
  readonly pickId?: number;
}

/** Accepted source shapes for `prepareInstancedBatches`. */
export type InstancedBatchSource =
  | readonly InstancedDrawInput[]
  | PreparedEngineScene
  | EngineSceneV0;

/** Lookup record mapping an instance string ID to its packed batch slot. */
export interface InstancedInstanceRef {
  readonly batchIndex: number;
  readonly instanceIndex: number;
  readonly pickId: number;
  readonly geometryId: string;
  readonly materialId: string;
}

/** Lookup record mapping a numeric GPU pick ID back to its instance metadata. */
export interface InstancedPickRef {
  readonly batchIndex: number;
  readonly instanceIndex: number;
  readonly instanceId: string;
  readonly geometryId: string;
  readonly materialId: string;
}

/** One GPU-instanced draw batch sharing a single (geometryId, materialId) pair. */
export interface InstancedBatch {
  /** Composite stable key for this (geometryId, materialId) pair. */
  readonly key: string;
  readonly geometryId: string;
  readonly materialId: string;
  /** Ordered instance string IDs packed into this batch. */
  readonly instanceIds: readonly string[];
  /** Packed numeric pick/instance IDs aligned 1:1 with matrices (length = instanceCount). */
  readonly pickIds: Uint32Array;
  /** Tightly packed column-major 4x4 world transform matrices (length = instanceCount * 16). */
  readonly worldMatrices: Float32Array;
  /** Tightly packed column-major 3x3 normal matrices (length = instanceCount * 9). */
  readonly normalMatrices: Float32Array;
  /** Number of instances packed in this batch. */
  readonly instanceCount: number;
  /** Triangle count of a single geometry instance. */
  readonly trianglesPerInstance: number;
  /** Total rendered triangles across all instances in this batch. */
  readonly totalTriangles: number;
}

/** Aggregate draw-call reduction and buffer footprint statistics. */
export interface InstancedBatchStats {
  /** Total visible instances admitted (= naive uninstanced draw call count). */
  readonly totalInstances: number;
  /** Total hidden/skipped instances. */
  readonly hiddenInstances: number;
  /** Resulting instanced draw call count (= batches.length). */
  readonly drawCallCount: number;
  /** Draw calls saved by instancing (`totalInstances - drawCallCount`). */
  readonly drawCallsSaved: number;
  /** Fraction of draw calls saved in [0, 1]. */
  readonly drawCallReductionRatio: number;
  /** Number of batches containing 2 or more repeated instances. */
  readonly instancedBatchCount: number;
  /** Number of unique geometries across visible batches. */
  readonly uniqueGeometryCount: number;
  /** Number of unique materials across visible batches. */
  readonly uniqueMaterialCount: number;
  /** Total triangle instances across all visible batches. */
  readonly totalTriangles: number;
  /** Total bytes for packed worldMatrices + normalMatrices + pickIds (104 bytes per instance). */
  readonly instanceBufferBytes: number;
}

/** Packed instancing plan ready for WebGPU/WebGL2 instance buffer upload and ID lookup. */
export interface InstancedBatchPlan {
  readonly batches: readonly InstancedBatch[];
  readonly instanceLookup: ReadonlyMap<string, InstancedInstanceRef>;
  readonly pickIdLookup: ReadonlyMap<number, InstancedPickRef>;
  readonly stats: InstancedBatchStats;
}

const CODE = EngineInstancingDiagnosticCode;
// 16 * 4 (world mat4) + 9 * 4 (normal mat3) + 4 (pick u32) = 104 bytes per visible instance.
const INSTANCE_BYTES_PER_ITEM = 104;

function check(condition: unknown, code: EngineInstancingDiagnosticCode, detail: string): asserts condition {
  if (!condition) throw new EngineInstancingError(code, detail);
}

function isEngineSceneV0(source: unknown): source is EngineSceneV0 {
  return (
    typeof source === 'object' &&
    source !== null &&
    'format' in source &&
    (source as { format?: unknown }).format === 'barocss-gpu-engine-scene'
  );
}

function isPreparedEngineScene(source: unknown): source is PreparedEngineScene {
  return (
    typeof source === 'object' &&
    source !== null &&
    'draws' in source &&
    Array.isArray((source as { draws?: unknown }).draws) &&
    'scene' in source
  );
}

function writeNormalMatrixFromWorld(world: ArrayLike<number>, out: Float32Array, offset: number): void {
  const a = world[0], b = world[1], c = world[2];
  const d = world[4], e = world[5], f = world[6];
  const g = world[8], h = world[9], i = world[10];
  const c0 = e * i - f * h;
  const c1 = f * g - d * i;
  const c2 = d * h - e * g;
  const det = a * c0 + b * c1 + c * c2;
  const basisScale = Math.hypot(a, b, c) * Math.hypot(d, e, f) * Math.hypot(g, h, i);
  const inv = 1 / det;
  check(
    Number.isFinite(det) && Number.isFinite(basisScale) && basisScale > 0 &&
    Math.abs(det) > 1e-12 * basisScale && Number.isFinite(inv),
    CODE.TRANSFORM,
    'World matrix upper 3x3 is singular or nonfinite',
  );
  // Column-major inverse transpose of upper 3x3:
  out[offset + 0] = c0 * inv;
  out[offset + 1] = c1 * inv;
  out[offset + 2] = c2 * inv;
  out[offset + 3] = (c * h - b * i) * inv;
  out[offset + 4] = (a * i - c * g) * inv;
  out[offset + 5] = (b * g - a * h) * inv;
  out[offset + 6] = (b * f - c * e) * inv;
  out[offset + 7] = (c * d - a * f) * inv;
  out[offset + 8] = (a * e - b * d) * inv;
}

interface NormalizedEntry {
  readonly id: string;
  readonly geometryId: string;
  readonly materialId: string;
  readonly worldMatrix: ArrayLike<number>;
  readonly normalMatrix: ArrayLike<number> | undefined;
  readonly triangleCount: number;
  readonly pickId: number | undefined;
}

function normalizeDraw(draw: PreparedEngineSceneDraw): NormalizedEntry {
  return {
    id: draw.id,
    geometryId: draw.geometryId,
    materialId: draw.materialId,
    worldMatrix: draw.node.worldMatrixF32,
    normalMatrix: draw.node.normalMatrixF32,
    triangleCount: draw.geometry.triangleCount,
    pickId: undefined,
  };
}

function validateMatrix(matrix: ArrayLike<number>, expectedLength: number, label: string): void {
  check(
    matrix !== null && matrix !== undefined && typeof matrix.length === 'number' && matrix.length === expectedLength,
    CODE.TRANSFORM,
    `${label} must have length ${expectedLength}`,
  );
  for (let i = 0; i < expectedLength; i++) {
    const v = matrix[i];
    check(typeof v === 'number' && Number.isFinite(v), CODE.TRANSFORM, `${label}[${i}] must be a finite number`);
  }
}

/**
 * Group repeated mesh/fastener instances sharing `(geometryId, materialId)` into tightly packed
 * GPU instancing batches with packed transform/normal Float32 buffers, bidirectional instance/pick
 * ID lookup maps, and draw-call reduction statistics.
 */
export function prepareInstancedBatches(source: InstancedBatchSource): InstancedBatchPlan {
  const entries: NormalizedEntry[] = [];
  let hiddenInstances = 0;

  if (Array.isArray(source)) {
    for (let i = 0; i < source.length; i++) {
      const item = source[i] as InstancedDrawInput;
      check(typeof item === 'object' && item !== null, CODE.INPUT, `Instance at index ${i} must be an object`);
      check(typeof item.id === 'string' && item.id.length > 0, CODE.INPUT, `Instance at index ${i} requires a non-empty string id`);
      check(
        typeof item.geometryId === 'string' && item.geometryId.length > 0,
        CODE.INPUT,
        `Instance "${item.id}" requires a non-empty string geometryId`,
      );
      check(
        typeof item.materialId === 'string' && item.materialId.length > 0,
        CODE.INPUT,
        `Instance "${item.id}" requires a non-empty string materialId`,
      );
      if (item.visible === false) {
        hiddenInstances++;
        continue;
      }
      validateMatrix(item.worldMatrix, 16, `Instance "${item.id}" worldMatrix`);
      if (item.normalMatrix !== undefined) {
        validateMatrix(item.normalMatrix, 9, `Instance "${item.id}" normalMatrix`);
      }
      const triangleCount = item.triangleCount ?? 0;
      check(
        typeof triangleCount === 'number' && Number.isInteger(triangleCount) && triangleCount >= 0,
        CODE.INPUT,
        `Instance "${item.id}" triangleCount must be a non-negative integer`,
      );
      if (item.pickId !== undefined) {
        check(
          typeof item.pickId === 'number' && Number.isInteger(item.pickId) && item.pickId > 0 && item.pickId <= 0xffffffff,
          CODE.INPUT,
          `Instance "${item.id}" pickId must be a uint32 in 1..4294967295`,
        );
      }
      entries.push({
        id: item.id,
        geometryId: item.geometryId,
        materialId: item.materialId,
        worldMatrix: item.worldMatrix,
        normalMatrix: item.normalMatrix,
        triangleCount,
        pickId: item.pickId,
      });
    }
  } else if (isEngineSceneV0(source)) {
    const prepared = prepareEngineScene(source);
    const totalMeshNodes = prepared.nodes.filter(n => n.type === 'mesh').length;
    hiddenInstances = totalMeshNodes - prepared.draws.length;
    for (const draw of prepared.draws) {
      if (draw.node.effectiveVisible) entries.push(normalizeDraw(draw));
    }
  } else if (isPreparedEngineScene(source)) {
    const totalMeshNodes = source.nodes.filter(n => n.type === 'mesh').length;
    hiddenInstances = Math.max(0, totalMeshNodes - source.draws.length);
    for (const draw of source.draws) {
      if (draw.node.effectiveVisible) entries.push(normalizeDraw(draw));
      else hiddenInstances++;
    }
  } else {
    throw new EngineInstancingError(CODE.INPUT, 'Expected an array of InstancedDrawInput, PreparedEngineScene, or EngineSceneV0');
  }

  // Group all visible instances by (geometryId, materialId) in deterministic first-seen order.
  const groupOrder: string[] = [];
  const groups = new Map<string, { geometryId: string; materialId: string; items: NormalizedEntry[] }>();
  const seenInstanceIds = new Set<string>();
  const usedPickIds = new Set<number>();

  for (const entry of entries) {
    check(!seenInstanceIds.has(entry.id), CODE.DUPLICATE, `Duplicate instance id: "${entry.id}"`);
    seenInstanceIds.add(entry.id);
    if (entry.pickId !== undefined) {
      check(!usedPickIds.has(entry.pickId), CODE.DUPLICATE, `Duplicate pickId: ${entry.pickId}`);
      usedPickIds.add(entry.pickId);
    }
    const key = `${entry.geometryId}\u0000${entry.materialId}`;
    let group = groups.get(key);
    if (!group) {
      group = { geometryId: entry.geometryId, materialId: entry.materialId, items: [] };
      groups.set(key, group);
      groupOrder.push(key);
    }
    group.items.push(entry);
  }

  let nextAutoPickId = 1;
  const allocatePickId = (): number => {
    while (usedPickIds.has(nextAutoPickId)) nextAutoPickId++;
    const assigned = nextAutoPickId++;
    usedPickIds.add(assigned);
    return assigned;
  };

  const batches: InstancedBatch[] = [];
  const instanceLookup = new Map<string, InstancedInstanceRef>();
  const pickIdLookup = new Map<number, InstancedPickRef>();
  const uniqueGeometries = new Set<string>();
  const uniqueMaterials = new Set<string>();
  let totalTriangles = 0;
  let instancedBatchCount = 0;

  for (let batchIndex = 0; batchIndex < groupOrder.length; batchIndex++) {
    const key = groupOrder[batchIndex];
    const group = groups.get(key)!;
    const count = group.items.length;
    const worldMatrices = new Float32Array(count * 16);
    const normalMatrices = new Float32Array(count * 9);
    const pickIds = new Uint32Array(count);
    const instanceIds: string[] = new Array(count);

    let batchTriangles = 0;
    const trianglesPerInstance = group.items[0].triangleCount;

    for (let instanceIndex = 0; instanceIndex < count; instanceIndex++) {
      const item = group.items[instanceIndex];
      const pickId = item.pickId ?? allocatePickId();
      instanceIds[instanceIndex] = item.id;
      pickIds[instanceIndex] = pickId;

      const mOffset = instanceIndex * 16;
      for (let k = 0; k < 16; k++) worldMatrices[mOffset + k] = item.worldMatrix[k];

      const nOffset = instanceIndex * 9;
      if (item.normalMatrix) {
        for (let k = 0; k < 9; k++) normalMatrices[nOffset + k] = item.normalMatrix[k];
      } else {
        writeNormalMatrixFromWorld(item.worldMatrix, normalMatrices, nOffset);
      }

      batchTriangles += item.triangleCount;

      instanceLookup.set(
        item.id,
        Object.freeze({
          batchIndex,
          instanceIndex,
          pickId,
          geometryId: group.geometryId,
          materialId: group.materialId,
        }),
      );
      pickIdLookup.set(
        pickId,
        Object.freeze({
          batchIndex,
          instanceIndex,
          instanceId: item.id,
          geometryId: group.geometryId,
          materialId: group.materialId,
        }),
      );
    }

    uniqueGeometries.add(group.geometryId);
    uniqueMaterials.add(group.materialId);
    totalTriangles += batchTriangles;
    if (count >= 2) instancedBatchCount++;

    batches.push(
      Object.freeze({
        key,
        geometryId: group.geometryId,
        materialId: group.materialId,
        instanceIds: Object.freeze(instanceIds),
        pickIds,
        worldMatrices,
        normalMatrices,
        instanceCount: count,
        trianglesPerInstance,
        totalTriangles: batchTriangles,
      }),
    );
  }

  const totalInstances = entries.length;
  const drawCallCount = batches.length;
  const drawCallsSaved = totalInstances - drawCallCount;
  const drawCallReductionRatio = totalInstances > 0 ? drawCallsSaved / totalInstances : 0;

  const stats: InstancedBatchStats = Object.freeze({
    totalInstances,
    hiddenInstances,
    drawCallCount,
    drawCallsSaved,
    drawCallReductionRatio,
    instancedBatchCount,
    uniqueGeometryCount: uniqueGeometries.size,
    uniqueMaterialCount: uniqueMaterials.size,
    totalTriangles,
    instanceBufferBytes: totalInstances * INSTANCE_BYTES_PER_ITEM,
  });

  return Object.freeze({
    batches: Object.freeze(batches),
    instanceLookup,
    pickIdLookup,
    stats,
  });
}
