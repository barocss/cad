import {
  buildSceneBvh,
  prepareInstancedBatches,
  raycastSceneBvh,
  raycastSceneBvhLinear,
  type InstancedDrawInput,
  type SceneBvhEntry,
  type SceneBvhGeometry,
  type SceneBvhRaycastStats,
} from '@barocss/gpu';

export interface GpuBvhInstancingInput {
  readonly gridSize: number;
  readonly geometryVariants: number;
  readonly materialVariants: number;
  readonly rayCount: number;
  readonly maxLeafSize: number;
}

export const GPU_BVH_INSTANCING_DEFAULTS: GpuBvhInstancingInput = {
  gridSize: 10,
  geometryVariants: 4,
  materialVariants: 3,
  rayCount: 48,
  maxLeafSize: 4,
};

export const GPU_BVH_GRID_OPTIONS: readonly {
  readonly value: number;
  readonly label: string;
}[] = [
  { value: 6, label: '6×6×2 (72 Parts)' },
  { value: 10, label: '10×10×2 (200 Parts)' },
  { value: 14, label: '14×14×2 (392 Parts)' },
  { value: 18, label: '18×18×2 (648 Parts)' },
];

export interface GpuBvhInstancingResult {
  readonly valid: boolean;
  readonly error: string | null;
  readonly instanceCount: number;
  readonly batchCount: number;
  readonly drawCallReductionPct: number;
  readonly bvhNodeCount: number;
  readonly bvhMaxDepth: number;
  readonly bvhBuildMs: number;
  readonly bvhRayMs: number;
  readonly linearRayMs: number;
  readonly speedupFactor: number;
  readonly rayCount: number;
  readonly hitCount: number;
  readonly parityMatches: number;
  readonly avgNodeVisitsPerRay: number;
  readonly avgTriTestsPerRay: number;
}

const UNIT_BOX_POSITIONS = new Float32Array([
  -0.5, -0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, -0.5, -0.5, 0.5, -0.5,
  -0.5, -0.5, 0.5, 0.5, -0.5, 0.5, 0.5, 0.5, 0.5, -0.5, 0.5, 0.5,
]);

const UNIT_BOX_NORMALS = new Float32Array([
  -1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1,
  -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1,
]);

const UNIT_BOX_INDICES = new Uint32Array([
  0, 2, 1, 0, 3, 2,
  4, 5, 6, 4, 6, 7,
  0, 1, 5, 0, 5, 4,
  2, 3, 7, 2, 7, 6,
  0, 4, 7, 0, 7, 3,
  1, 2, 6, 1, 6, 5,
]);

function makeTranslationColMajor(
  tx: number,
  ty: number,
  tz: number,
  scale: number,
): Float64Array {
  return new Float64Array([
    scale, 0, 0, 0,
    0, scale, 0, 0,
    0, 0, scale, 0,
    tx, ty, tz, 1,
  ]);
}

export function runGpuBvhAndInstancingBenchmark(
  input: GpuBvhInstancingInput,
): GpuBvhInstancingResult {
  const g = Math.max(4, Math.min(20, Math.round(input.gridSize)));
  const geomVar = Math.max(1, Math.min(12, Math.round(input.geometryVariants)));
  const matVar = Math.max(1, Math.min(8, Math.round(input.materialVariants)));
  const rays = Math.max(8, Math.min(200, Math.round(input.rayCount)));
  const leaf = Math.max(1, Math.min(16, Math.round(input.maxLeafSize)));

  try {
    const geoms: SceneBvhGeometry[] = [];
    for (let v = 0; v < geomVar; v++) {
      geoms.push({
        id: `geom_part_${v}`,
        positions: UNIT_BOX_POSITIONS,
        normals: UNIT_BOX_NORMALS,
        indices: UNIT_BOX_INDICES,
      });
    }

    const entries: SceneBvhEntry[] = [];
    const instInputs: InstancedDrawInput[] = [];
    const spacing = 4.0;
    const half = ((g - 1) * spacing) / 2;

    let idx = 0;
    for (let iz = 0; iz < 2; iz++) {
      for (let iy = 0; iy < g; iy++) {
        for (let ix = 0; ix < g; ix++) {
          const gIdx = idx % geomVar;
          const mIdx = Math.floor(idx / geomVar) % matVar;
          const matId = `mat_steel_${mIdx}`;
          const geom = geoms[gIdx];
          const wm = makeTranslationColMajor(
            ix * spacing - half,
            iy * spacing - half,
            iz * spacing * 1.5,
            1.6,
          );
          const id = `part_${idx}`;
          entries.push({
            nodeId: id,
            geometryId: geom.id,
            materialId: matId,
            geometry: geom,
            worldMatrix: wm,
            visible: true,
          });
          instInputs.push({
            id,
            geometryId: geom.id,
            materialId: matId,
            worldMatrix: wm,
            triangleCount: 12,
            visible: true,
          });
          idx += 1;
        }
      }
    }

    const batchPlan = prepareInstancedBatches(instInputs);
    const tBuild0 = performance.now();
    const bvh = buildSceneBvh(entries, { maxLeafSize: leaf });
    const bvhBuildMs = performance.now() - tBuild0;

    // Generate deterministic camera picking rays sweeping across the grid
    const testRays: { origin: [number, number, number]; direction: [number, number, number] }[] = [];
    for (let r = 0; r < rays; r++) {
      const fx = ((r * 7) % g) * spacing - half;
      const fy = ((r * 11) % g) * spacing - half;
      testRays.push({
        origin: [fx + 0.15, fy - 0.12, 18],
        direction: [0, 0, -1],
      });
    }

    let totalNodeVisits = 0;
    let totalTriTests = 0;
    const bvhHits: (string | null)[] = [];
    const stats: SceneBvhRaycastStats = {
      nodesVisited: 0,
      aabbsTested: 0,
      entriesTested: 0,
      trianglesTested: 0,
    };

    const tBvh0 = performance.now();
    for (const ray of testRays) {
      const hit = raycastSceneBvh(bvh, ray, stats);
      bvhHits.push(hit ? hit.nodeId : null);
      totalNodeVisits += stats.nodesVisited;
      totalTriTests += stats.trianglesTested;
    }
    const bvhRayMs = Math.max(0.01, performance.now() - tBvh0);

    let hitCount = 0;
    let parityMatches = 0;
    const tLin0 = performance.now();
    for (let r = 0; r < testRays.length; r++) {
      const hit = raycastSceneBvhLinear(bvh, testRays[r]);
      const linId = hit ? hit.nodeId : null;
      if (linId !== null) hitCount += 1;
      if (linId === bvhHits[r]) parityMatches += 1;
    }
    const linearRayMs = Math.max(0.01, performance.now() - tLin0);

    const instanceCount = entries.length;
    const batchCount = batchPlan.batches.length;
    const drawCallReductionPct =
      instanceCount > 0 ? ((instanceCount - batchCount) / instanceCount) * 100 : 0;

    return {
      valid: true,
      error: null,
      instanceCount,
      batchCount,
      drawCallReductionPct,
      bvhNodeCount: bvh.stats.nodeCount,
      bvhMaxDepth: bvh.stats.maxDepth,
      bvhBuildMs,
      bvhRayMs,
      linearRayMs,
      speedupFactor: linearRayMs / bvhRayMs,
      rayCount: rays,
      hitCount,
      parityMatches,
      avgNodeVisitsPerRay: totalNodeVisits / rays,
      avgTriTestsPerRay: totalTriTests / rays,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      instanceCount: 0,
      batchCount: 0,
      drawCallReductionPct: 0,
      bvhNodeCount: 0,
      bvhMaxDepth: 0,
      bvhBuildMs: 0,
      bvhRayMs: 0,
      linearRayMs: 0,
      speedupFactor: 1,
      rayCount: rays,
      hitCount: 0,
      parityMatches: 0,
      avgNodeVisitsPerRay: 0,
      avgTriTestsPerRay: 0,
    };
  }
}
