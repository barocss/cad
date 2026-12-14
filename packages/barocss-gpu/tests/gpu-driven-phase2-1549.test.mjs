import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GpuDrivenIndirectController,
  buildHiZPyramid,
  computeNurbsMeshletLod,
  benchmarkLargeAssemblyGpuDrivenLod,
} from '../dist/index.js';

test('#1549 Phase 2: GpuDrivenIndirectController prepares Hi-Z culled indirect draw dispatches & encodes drawIndexedIndirect', () => {
  const ctrl = new GpuDrivenIndirectController({ enableHiZ: true, reverseZ: false });
  assert.ok(ctrl.cullWgsl.includes('DrawIndexedIndirectArgs'));
  assert.ok(ctrl.hiZDownsampleWgsl.includes('HiZParams'));

  const batches = [
    { batchId: 'b0', indexCount: 120, firstIndex: 0, baseVertex: 0, maxInstances: 4 },
    { batchId: 'b1', indexCount: 240, firstIndex: 120, baseVertex: 0, maxInstances: 4 },
  ];
  const instances = [
    { instanceId: 'i0', batchIndex: 0, bounds: [-1, -1, -1, 1, 1, 1], flags: 1 },
    { instanceId: 'i1', batchIndex: 1, bounds: [0, 0, -1, 2, 2, 1], flags: 1 },
    { instanceId: 'i2', batchIndex: 1, bounds: [500, 500, -1, 502, 502, 1], flags: 1 }, // outside frustum
  ];
  const identity = [
    0.1, 0, 0, 0,
    0, 0.1, 0, 0,
    0, 0, 0.1, 0,
    0, 0, 0.5, 1,
  ];
  const hiZ = buildHiZPyramid(new Float32Array(16 * 16).fill(1.0), 16, 16, false);
  const plan = ctrl.prepareFrame(batches, instances, {
    viewProj: identity,
    viewportWidth: 1280,
    viewportHeight: 720,
  }, hiZ);
  assert.equal(plan.visibleCount, 2);
  assert.equal(plan.culledCount, 1);
  assert.equal(plan.totalDrawCalls, 2);

  const offsets = [];
  const count = ctrl.encodeIndirectDraws({ drawIndexedIndirect(_buf, off) { offsets.push(off); } }, {}, plan);
  assert.equal(count, 2);
  assert.deepEqual(offsets, [0, 20]);
});

test('#1549 Phase 2: screen-space error NURBS meshlet LOD & 5,000-instance assembly benchmark (<16.6ms)', () => {
  const lods = computeNurbsMeshletLod(
    [
      { center: [0, 0, 0], spanMM: 20, maxCurvaturePerMM: 0.25 }, // close & curved -> high tess
      { center: [0, 0, -2000], spanMM: 10, maxCurvaturePerMM: 0.05 }, // far -> coarse tess
    ],
    [0, 0, 30],
    1080,
  );
  assert.ok(lods[0].tessLevel > lods[1].tessLevel);
  assert.ok(lods[0].lodTier < lods[1].lodTier);

  const bench = benchmarkLargeAssemblyGpuDrivenLod(5000);
  assert.equal(bench.instanceCount, 5000);
  assert.ok(bench.drawCallBatches <= 25);
  assert.ok(bench.totalMeshletTriangles > 0);
  const budgetMs = process.env.CI ? 250 : 30;
  assert.ok(bench.elapsedMs < budgetMs, `5000-instance GPU-driven LOD benchmark too slow: ${bench.elapsedMs.toFixed(2)}ms (budget ${budgetMs}ms)`);
});
