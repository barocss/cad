import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SNAP_APERTURE_REDUCER_WGSL,
  SNAP_APERTURE_SIZE,
  packPickMrtKey,
  reduceSnapAperture,
  type PickMrtSample,
} from '../src/viewer/snap-aperture.ts';

function emptyAperture(): PickMrtSample[] {
  return Array.from({ length: SNAP_APERTURE_SIZE * SNAP_APERTURE_SIZE }, () => ({
    instanceId: 0,
    topologyId: 0,
    primitiveId: 0,
    depth: 1,
    kind: 'none' as const,
  }));
}

describe('snap-aperture (#3476)', () => {
  it('packs uint32 MRT pick keys and rejects invalid values', () => {
    const packed = packPickMrtKey(7, 42, 1024);
    assert.deepEqual([...packed], [7, 42, 1024]);
    assert.throws(() => packPickMrtKey(-1, 0, 0));
    assert.throws(() => packPickMrtKey(0, 1.5, 0));
  });

  it('prefers higher-priority snap targets over closer face pixels', () => {
    const samples = emptyAperture();
    // Center pixel is a face hit.
    samples[8 * SNAP_APERTURE_SIZE + 8] = {
      instanceId: 1,
      topologyId: 10,
      primitiveId: 100,
      depth: 0.4,
      kind: 'face',
    };
    // Offset pixel is a vertex hit (higher priority).
    samples[6 * SNAP_APERTURE_SIZE + 9] = {
      instanceId: 1,
      topologyId: 20,
      primitiveId: 200,
      depth: 0.45,
      kind: 'vertex',
    };

    const hit = reduceSnapAperture(samples);
    assert.ok(hit);
    assert.equal(hit.kind, 'vertex');
    assert.equal(hit.topologyId, 20);
    assert.equal(hit.pixelX, 9);
    assert.equal(hit.pixelY, 6);
  });

  it('breaks priority ties by distance to center and then depth', () => {
    const samples = emptyAperture();
    samples[8 * SNAP_APERTURE_SIZE + 10] = {
      instanceId: 2,
      topologyId: 1,
      primitiveId: 1,
      depth: 0.2,
      kind: 'edge',
    };
    samples[8 * SNAP_APERTURE_SIZE + 9] = {
      instanceId: 2,
      topologyId: 2,
      primitiveId: 2,
      depth: 0.5,
      kind: 'edge',
    };
    const hit = reduceSnapAperture(samples);
    assert.ok(hit);
    assert.equal(hit.topologyId, 2);
  });

  it('returns null on empty aperture and exports 17x17 WGSL compute shader', () => {
    assert.equal(reduceSnapAperture(emptyAperture()), null);
    assert.ok(SNAP_APERTURE_REDUCER_WGSL.includes('@compute @workgroup_size(17, 17, 1)'));
    assert.ok(SNAP_APERTURE_REDUCER_WGSL.includes('cs_reduce_snap_aperture'));
  });
});
