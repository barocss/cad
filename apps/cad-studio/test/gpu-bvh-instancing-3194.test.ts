import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GPU_BVH_INSTANCING_DEFAULTS,
  runGpuBvhAndInstancingBenchmark,
} from '../src/ui/gpuBvhInstancingPanelModel';

test('GPU Scene BVH Raycast & Instanced Batch Profiler (#3194): matches linear ray hits 100% & batches draw calls', () => {
  const res = runGpuBvhAndInstancingBenchmark(GPU_BVH_INSTANCING_DEFAULTS);
  assert.equal(res.valid, true, `failed: ${res.error}`);
  assert.equal(res.instanceCount, 200);
  assert.equal(res.batchCount, 12, '4 geometries × 3 materials = 12 instanced batches');
  assert.ok(res.drawCallReductionPct > 90);
  assert.equal(res.parityMatches, res.rayCount, 'BVH hits must match linear raycast 100%');
  assert.ok(res.hitCount > 0);
  assert.ok(res.bvhNodeCount > 10 && res.bvhMaxDepth >= 2);
});
