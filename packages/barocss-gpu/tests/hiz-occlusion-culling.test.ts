import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DRAW_INDEXED_INDIRECT_U32_STRIDE,
  HIZ_DOWNSAMPLE_WGSL,
  HIZ_OCCLUSION_CULL_WGSL,
  MESHLET_MAX_TRIANGLES,
  buildHiZPyramid,
  cullMeshletsAgainstHiZ,
  packDrawIndexedIndirectArgs,
  selectMeshletLod,
  type MeshletCluster,
} from '../src/viewer/hiz-occlusion-culling.ts';

describe('hiz-occlusion-culling', () => {
  it('builds a conservative max-depth mip pyramid and rejects invalid input', () => {
    const depth = new Float32Array([
      0.2, 0.4, 0.1, 0.3,
      0.6, 0.5, 0.2, 0.7,
      0.8, 0.1, 0.9, 0.2,
      0.3, 0.4, 0.1, 0.5,
    ]);
    const pyramid = buildHiZPyramid(depth, 4, 4);
    assert.equal(pyramid.levels.length, 3);
    assert.equal(pyramid.levels[0].width, 4);
    assert.equal(pyramid.levels[1].width, 2);
    assert.equal(pyramid.levels[2].width, 1);
    assert.ok(Math.abs(pyramid.levels[1].depths[0] - 0.6) < 1e-6);
    assert.ok(Math.abs(pyramid.levels[1].depths[1] - 0.7) < 1e-6);
    assert.ok(Math.abs(pyramid.levels[1].depths[2] - 0.8) < 1e-6);
    assert.ok(Math.abs(pyramid.levels[1].depths[3] - 0.9) < 1e-6);
    assert.ok(Math.abs(pyramid.levels[2].depths[0] - 0.9) < 1e-6);

    assert.throws(() => buildHiZPyramid(new Float32Array(3), 2, 2));
    assert.throws(() => buildHiZPyramid(new Float32Array([NaN]), 1, 1));
    assert.throws(() => buildHiZPyramid(new Float32Array([0.5]), 0, 1));
  });

  it('selects meshlet LOD based on projected screen size', () => {
    assert.equal(MESHLET_MAX_TRIANGLES, 64);
    assert.equal(selectMeshletLod(200, 3, 128), 0);
    assert.equal(selectMeshletLod(80, 3, 128), 1);
    assert.equal(selectMeshletLod(40, 3, 128), 2);
    assert.equal(selectMeshletLod(10, 3, 128), 3);
    assert.throws(() => selectMeshletLod(-1));
  });

  it('culls occluded clusters and emits compacted drawIndexedIndirect args', () => {
    // Near wall at depth 0.3 on the left half; open background at 0.9 on the right half.
    const depth = new Float32Array(16 * 16);
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        depth[y * 16 + x] = x < 8 ? 0.3 : 0.9;
      }
    }
    const pyramid = buildHiZPyramid(depth, 16, 16);

    const clusters: MeshletCluster[] = [
      {
        id: 10,
        instanceId: 1,
        aabb: { min: [0, 0, 0], max: [1, 1, 1] },
        indexCount: 192,
        firstIndex: 0,
        baseVertex: 0,
        lodLevel: 0,
        triangleCount: 64,
      },
      {
        id: 20,
        instanceId: 2,
        aabb: { min: [2, 0, 0], max: [3, 1, 1] },
        indexCount: 192,
        firstIndex: 192,
        baseVertex: 64,
        lodLevel: 0,
        triangleCount: 64,
      },
      {
        id: 30,
        instanceId: 3,
        aabb: { min: [4, 0, 0], max: [5, 1, 1] },
        indexCount: 96,
        firstIndex: 384,
        baseVertex: 128,
        lodLevel: 1,
        triangleCount: 32,
      },
    ];

    const result = cullMeshletsAgainstHiZ(
      clusters,
      pyramid,
      aabb => {
        if (aabb.min[0] === 0) {
          // Behind near left wall (0.5 > 0.3) -> culled.
          return { minX: 0.05, minY: 0.1, maxX: 0.4, maxY: 0.4, minDepth: 0.5, visible: true };
        }
        if (aabb.min[0] === 2) {
          // Visible in right half (0.6 < 0.9) and large enough for LOD 0.
          return { minX: 0.55, minY: 0.1, maxX: 0.95, maxY: 0.5, minDepth: 0.6, visible: true };
        }
        // Outside frustum -> culled.
        return { minX: 1.2, minY: 0.0, maxX: 1.5, maxY: 0.5, minDepth: 0.2, visible: false };
      },
      { baseLodThresholdPx: 6 },
    );

    assert.deepEqual(result.visibleClusterIds, [20]);
    assert.equal(result.culledCount, 2);
    assert.equal(result.drawCount, 1);
    assert.equal(result.lodCounts[0], 1);
    assert.equal(result.indirectArgs.length, DRAW_INDEXED_INDIRECT_U32_STRIDE);
    assert.deepEqual([...result.indirectArgs], [192, 1, 192, 64, 2]);
  });

  it('packs indirect args and exports Hi-Z WGSL compute shaders', () => {
    const packed = packDrawIndexedIndirectArgs([
      { indexCount: 192, instanceCount: 1, firstIndex: 0, baseVertex: 10, firstInstance: 3 },
    ]);
    assert.deepEqual([...packed], [192, 1, 0, 10, 3]);
    assert.ok(HIZ_DOWNSAMPLE_WGSL.includes('cs_hiz_downsample'));
    assert.ok(HIZ_OCCLUSION_CULL_WGSL.includes('cs_hiz_cull_meshlets'));
  });
});
