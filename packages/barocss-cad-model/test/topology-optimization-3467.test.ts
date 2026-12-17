import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPreservedMask,
  checkOverhangViolations,
  runTopologyOptimization,
  voxelIndex,
} from '../src/analysis/topologyOptimization';

describe('topologyOptimization (#3467)', () => {
  it('preserves keep-in solid bosses and keep-out void bores across SIMP iterations', () => {
    const dims = { nx: 6, ny: 6, nz: 6 };
    const result = runTopologyOptimization({
      dims,
      voxelSizeMm: 10,
      targetVolumeFraction: 0.45,
      iterations: 6,
      preservedRegions: [
        {
          id: 'boss-bottom',
          kind: 'keep-in',
          shape: {
            type: 'cylinder',
            center: [30, 30, 5],
            radius: 20,
            height: 10,
            axis: 'z',
          },
        },
        {
          id: 'bore-center',
          kind: 'keep-out',
          shape: {
            type: 'cylinder',
            center: [30, 30, 20],
            radius: 8,
            height: 40,
            axis: 'z',
          },
        },
      ],
    });

    assert.ok(result.preservedSolidCount > 0);
    assert.ok(result.preservedVoidCount > 0);
    for (let i = 0; i < result.preservedMask.length; i++) {
      if (result.preservedMask[i] === 1) {
        assert.equal(result.densities[i], 1);
      } else if (result.preservedMask[i] === -1) {
        assert.equal(result.densities[i], 0);
      }
    }
    assert.ok(Math.abs(result.achievedVolumeFraction - 0.45) < 0.05);
  });

  it('gives keep-out precedence when keep-in and keep-out overlap', () => {
    const dims = { nx: 4, ny: 4, nz: 4 };
    const mask = buildPreservedMask(dims, 10, [0, 0, 0], [
      {
        id: 'outer-solid',
        kind: 'keep-in',
        shape: { type: 'box', min: [0, 0, 0], max: [40, 40, 40] },
      },
      {
        id: 'inner-void',
        kind: 'keep-out',
        shape: { type: 'box', min: [10, 10, 10], max: [30, 30, 30] },
      },
    ]);
    assert.equal(mask[voxelIndex(0, 0, 0, dims)], 1);
    assert.equal(mask[voxelIndex(1, 1, 1, dims)], -1);
  });

  it('concentrates density along higher load-path sensitivity voxels', () => {
    const dims = { nx: 6, ny: 2, nz: 2 };
    const total = dims.nx * dims.ny * dims.nz;
    const sensitivity = new Array<number>(total).fill(0.05);
    for (let x = 0; x < dims.nx; x++) {
      sensitivity[voxelIndex(x, 0, 0, dims)] = 10.0;
    }

    const result = runTopologyOptimization({
      dims,
      voxelSizeMm: 5,
      targetVolumeFraction: 0.4,
      filterRadiusVoxels: 0,
      iterations: 8,
      sensitivityField: sensitivity,
    });

    const loadPathMean =
      Array.from({ length: dims.nx }, (_, x) => result.densities[voxelIndex(x, 0, 0, dims)]).reduce(
        (a, b) => a + b,
        0,
      ) / dims.nx;
    const unloadedMean =
      Array.from({ length: dims.nx }, (_, x) => result.densities[voxelIndex(x, 1, 1, dims)]).reduce(
        (a, b) => a + b,
        0,
      ) / dims.nx;

    assert.ok(loadPathMean > unloadedMean * 2);
  });

  it('detects unsupported overhang voxels along the build axis', () => {
    const dims = { nx: 3, ny: 3, nz: 3 };
    const densities = new Array<number>(27).fill(0);
    densities[voxelIndex(1, 1, 0, dims)] = 1;
    densities[voxelIndex(1, 1, 2, dims)] = 1;

    const violations = checkOverhangViolations(densities, dims, 'z', 45, 0.5);
    assert.deepEqual(violations, [voxelIndex(1, 1, 2, dims)]);
  });

  it('rejects invalid grid dimensions, volume fraction, and sensitivity length', () => {
    assert.throws(() =>
      runTopologyOptimization({
        dims: { nx: 0, ny: 2, nz: 2 },
        voxelSizeMm: 5,
        targetVolumeFraction: 0.5,
      }),
    );
    assert.throws(() =>
      runTopologyOptimization({
        dims: { nx: 2, ny: 2, nz: 2 },
        voxelSizeMm: 5,
        targetVolumeFraction: 1.5,
      }),
    );
    assert.throws(() =>
      runTopologyOptimization({
        dims: { nx: 2, ny: 2, nz: 2 },
        voxelSizeMm: 5,
        targetVolumeFraction: 0.5,
        sensitivityField: [1, 2, 3],
      }),
    );
  });
});
