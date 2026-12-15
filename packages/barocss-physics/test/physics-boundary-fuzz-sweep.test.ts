import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PhysicsError,
  buildContactStopBvh,
  querySweptContact,
} from '../src/index.ts';
import {
  checkAssemblyStability,
  checkMotionClearance,
  simulateDropSettle,
} from '../src/engineering.ts';

const isInvalidConfig = (err: unknown): boolean =>
  err instanceof PhysicsError && err.code === 'INVALID_CONFIG';

const unitTriMesh = {
  key: 'tri',
  positions: new Float64Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
  indices: new Uint32Array([0, 1, 2]),
};

test('Sweep #6 @barocss/physics engineering entrypoints reject non-object poses, null brep, and malformed ignorePairs', () => {
  // stability: non-object pose & null brep
  for (const badPose of [null, 'bad', 123, []]) {
    assert.throws(
      () => checkAssemblyStability({
        bodies: [{ id: 'b', massKg: 1, comMM: [0, 0, 0], pose: badPose as never }],
        supportPointsMM: [[0, 0, 0], [10, 0, 0], [0, 10, 0]],
      }),
      isInvalidConfig,
    );
  }
  assert.throws(
    () => checkAssemblyStability({
      bodies: [{ id: 'b', brep: null as never, densityGPerCm3: 2.7 }],
      supportPointsMM: [[0, 0, 0], [10, 0, 0], [0, 10, 0]],
    }),
    isInvalidConfig,
  );

  // drop-settle: non-object initialPose
  assert.throws(
    () => simulateDropSettle({
      part: { kind: 'box', massKg: 1, halfExtentsMM: [10, 10, 10], initialPose: null as never },
    }),
    isInvalidConfig,
  );

  // clearance: non-array ignorePairs & non-array mesh.faces
  assert.throws(
    () => checkMotionClearance({
      parts: [
        { id: 'a', geometry: { kind: 'sphere', radiusMM: 5 } },
        { id: 'b', geometry: { kind: 'sphere', radiusMM: 5 }, initialPose: { positionMM: [30, 0, 0] } },
      ],
      steps: [{ t: 0, poses: {} }],
      ignorePairs: 'not-an-array' as never,
    }),
    isInvalidConfig,
  );
  assert.throws(
    () => checkMotionClearance({
      parts: [
        {
          id: 'm',
          geometry: {
            kind: 'mesh',
            positionsMM: [0, 0, 0, 10, 0, 0, 0, 10, 0],
            indices: [0, 1, 2],
            faces: 'bad-faces' as never,
          },
        },
        { id: 'b', geometry: { kind: 'sphere', radiusMM: 5 }, initialPose: { positionMM: [30, 0, 0] } },
      ],
      steps: [{ t: 0, poses: {} }],
    }),
    isInvalidConfig,
  );
});

test('Sweep #6 contact-stop BVH & swept contact guard NaN/Infinity leafSize, startOffset, and zero/NaN direction', () => {
  // leafSize = NaN / Infinity / negative must not cause infinite recursion
  for (const badLeaf of [Number.NaN, Infinity, -Infinity, 0, -5]) {
    const bvh = buildContactStopBvh(unitTriMesh, badLeaf);
    assert.equal(bvh.triangleCount, 1);
  }

  // Non-finite startOffset or zero/NaN direction must safely return zero-motion no-op
  const zeroDir = querySweptContact({
    moving: unitTriMesh,
    obstacles: [unitTriMesh],
    direction: [0, 0, 0],
    requestedDistance: 10,
  });
  assert.equal(zeroDir.tHit, 0);
  assert.equal(zeroDir.requestedDistance, 0);
  assert.equal(zeroDir.stopped, false);

  const nanOffset = querySweptContact({
    moving: unitTriMesh,
    obstacles: [unitTriMesh],
    delta: [10, 0, 0],
    startOffset: [Number.NaN, 0, 0],
  });
  assert.equal(nanOffset.tHit, 0);
  assert.equal(nanOffset.requestedDistance, 0);

  const infDelta = querySweptContact({
    moving: unitTriMesh,
    obstacles: [unitTriMesh],
    delta: [Infinity, 0, 0],
  });
  assert.equal(infDelta.tHit, 0);
  assert.equal(infDelta.requestedDistance, 0);
});
