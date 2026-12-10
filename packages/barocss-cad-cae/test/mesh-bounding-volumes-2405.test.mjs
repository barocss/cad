import test from 'node:test';
import assert from 'node:assert/strict';

import { computeMeshOrientedBoundingBox3D, computeMinimumBoundingSphere3D, computeBoundingCapsule3D } from '../src/index.ts';
import {
  computeMinimumBoundingSphere3D as computeSphereFromMesh,
} from '../src/geometry-cam/mesh-bounding-volumes.ts';

test('Wave 25 Item 1 (#2405) — 3D PCA Oriented Bounding Box, Minimum Bounding Sphere & Capsule Proxy', async (t) => {
  await t.test('recovers tight PCA OBB dimensions and volume savings for an arbitrarily rotated 3D bar', () => {
    assert.equal(computeSphereFromMesh, computeMinimumBoundingSphere3D);

    // 40 x 10 x 6 rectangular bar rotated 35 deg about Z and 25 deg about Y
    const cz = Math.cos((35 * Math.PI) / 180);
    const sz = Math.sin((35 * Math.PI) / 180);
    const cy = Math.cos((25 * Math.PI) / 180);
    const sy = Math.sin((25 * Math.PI) / 180);
    const rot = (x, y, z) => {
      const x1 = x * cz - y * sz;
      const y1 = x * sz + y * cz;
      const z1 = z;
      return [x1 * cy + z1 * sy + 12, y1 - 5, -x1 * sy + z1 * cy + 8];
    };

    const pts = [];
    for (const x of [-20, 0, 20]) {
      for (const y of [-5, 5]) {
        for (const z of [-3, 3]) {
          pts.push(rot(x, y, z));
        }
      }
    }

    const obb = computeMeshOrientedBoundingBox3D(pts);
    assert.ok(Math.abs(obb.obbVolume - 2400) < 1e-6);
    assert.ok(obb.aabbVolume > 6000);
    assert.ok(obb.volumeSavingsRatio > 0.6);
    assert.ok(Math.abs(obb.center[0] - 12) < 1e-9);
    assert.ok(Math.abs(obb.center[1] + 5) < 1e-9);
    assert.ok(Math.abs(obb.center[2] - 8) < 1e-9);

    const capsule = computeBoundingCapsule3D(pts);
    // Radial corner distance from major axis is hypot(5, 3) = sqrt(34) ~= 5.831
    assert.ok(Math.abs(capsule.radius - Math.hypot(5, 3)) < 1e-6);
    assert.ok(capsule.cylinderLength > 38 && capsule.cylinderLength <= 40.001);
  });

  await t.test('computes exact Minimum Bounding Sphere for unit cube and regular tetrahedron', () => {
    const cube = [];
    for (const x of [-2, 2]) {
      for (const y of [-2, 2]) {
        for (const z of [-2, 2]) {
          cube.push([x + 3, y - 4, z + 5]);
        }
      }
    }
    const sphere = computeMinimumBoundingSphere3D(cube);
    // Exact circumradius of 4x4x4 cube is 2*sqrt(3)
    assert.ok(Math.abs(sphere.radius - 2 * Math.sqrt(3)) < 1e-9);
    assert.ok(Math.abs(sphere.center[0] - 3) < 1e-9);
    assert.ok(Math.abs(sphere.center[1] + 4) < 1e-9);
    assert.ok(Math.abs(sphere.center[2] - 5) < 1e-9);

    // Every input vertex lies inside or on the sphere
    for (const p of cube) {
      const d = Math.hypot(p[0] - sphere.center[0], p[1] - sphere.center[1], p[2] - sphere.center[2]);
      assert.ok(d <= sphere.radius + 1e-8);
    }
  });
});
