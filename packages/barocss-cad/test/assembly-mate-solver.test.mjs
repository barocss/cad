// 3D Assembly Mate & Kinematic Constraint Solver (SE(3) Lie-Algebra LM) tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  solveAssemblyMates3D,
  decomposeAssemblyComponents,
  transformPointByPose,
  transformDirByPose,
  poseToMatrix4,
} from '../dist/index.js';

const byId = (arr, id) => arr.find(x => x.id === id);

test('3D assembly: concentric + coincident-plane + parallel mates fully constrain a flange onto a base plate', () => {
  // Grounded base plate at origin with top face at z = 10, bore axis along +Z at (20, 0, 10).
  // Free flange starts displaced and tilted; mate its bottom face (z=0, n=[0,0,-1]) flush onto z=10,
  // align its bore axis (+Z) with base bore at (20, 0, 10), and align its keyway X-axis with base X-axis.
  const res = solveAssemblyMates3D({
    bodies: [
      { id: 'base', position: [0, 0, 0], fixed: true },
      { id: 'flange', position: [15, 6, 18], rotation: [0.18, -0.12, 0.25, 0.94] },
    ],
    mates: [
      {
        id: 'm_plane',
        kind: 'coincident-plane',
        bodyA: 'base',
        pointA: [20, 0, 10],
        normalA: [0, 0, 1],
        bodyB: 'flange',
        pointB: [0, 0, 0],
        normalB: [0, 0, -1],
        orientation: 'anti-aligned',
      },
      {
        id: 'm_bore',
        kind: 'concentric',
        bodyA: 'base',
        originA: [20, 0, 10],
        axisA: [0, 0, 1],
        bodyB: 'flange',
        originB: [0, 0, 0],
        axisB: [0, 0, 1],
        orientation: 'aligned',
      },
      {
        id: 'm_key',
        kind: 'perpendicular',
        bodyA: 'base',
        axisA: [0, 1, 0],
        bodyB: 'flange',
        axisB: [1, 0, 0],
      },
    ],
  });

  assert.equal(res.converged, true);
  assert.equal(res.dof, 0);
  assert.ok(res.maxResidual <= 1e-6);

  const flange = byId(res.bodies, 'flange');
  assert.ok(Math.hypot(flange.position[0] - 20, flange.position[1], flange.position[2] - 10) < 1e-5);
  const zWorld = transformDirByPose(flange, [0, 0, 1]);
  assert.ok(Math.abs(zWorld[2] - 1) < 1e-5, `flange +Z aligned with world +Z (got ${zWorld})`);
  const mat = poseToMatrix4(flange);
  assert.equal(mat.length, 16);
  assert.ok(Math.abs(mat[3] - 20) < 1e-5 && Math.abs(mat[11] - 10) < 1e-5);
});

test('3D assembly: revolute hinge leaves 1 rotational DOF and soft-drag swings the arm smoothly', () => {
  // Grounded post with hinge at (0, 0, 0) along Z axis. Arm of length 10 starts along +X, dragged toward +Y.
  const res = solveAssemblyMates3D(
    {
      bodies: [
        { id: 'post', position: [0, 0, 0], fixed: true },
        { id: 'arm', position: [0, 0, 0], rotation: [0, 0, 0, 1] },
      ],
      mates: [
        {
          id: 'hinge',
          kind: 'revolute',
          bodyA: 'post',
          originA: [0, 0, 0],
          axisA: [0, 0, 1],
          bodyB: 'arm',
          originB: [0, 0, 0],
          axisB: [0, 0, 1],
          orientation: 'aligned',
        },
      ],
    },
    {
      // Drag rotation 90° around Z: q = [0, 0, sin(45°), cos(45°)]
      drag: [{ bodyId: 'arm', rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2], weight: 1e-2 }],
    },
  );

  assert.equal(res.converged, true);
  assert.equal(res.status, 'under-constrained');
  assert.equal(res.dof, 1);
  assert.deepEqual(res.underConstrainedBodyIds, ['arm']);
  const arm = byId(res.bodies, 'arm');
  assert.ok(Math.hypot(...arm.position) < 1e-5, 'hinge origin stays locked');
  const tip = transformPointByPose(arm, [10, 0, 0]);
  assert.ok(Math.abs(tip[0]) < 1e-3 && Math.abs(tip[1] - 10) < 1e-3 && Math.abs(tip[2]) < 1e-5, `arm swung to +Y (got ${tip})`);
});

test('3D assembly: prismatic slider leaves 1 translational DOF along rail and soft-drag slides cleanly', () => {
  const res = solveAssemblyMates3D(
    {
      bodies: [
        { id: 'rail', position: [0, 0, 0], fixed: true },
        { id: 'carriage', position: [0, 2, -1], rotation: [0.05, 0.05, 0.05, 0.996] },
      ],
      mates: [
        {
          id: 'slider',
          kind: 'prismatic',
          bodyA: 'rail',
          originA: [0, 0, 0],
          axisA: [1, 0, 0],
          refA: [0, 1, 0],
          bodyB: 'carriage',
          originB: [0, 0, 0],
          axisB: [1, 0, 0],
          refB: [0, 1, 0],
        },
      ],
    },
    {
      drag: [{ bodyId: 'carriage', position: [25, 4, 3], weight: 1e-2 }],
    },
  );

  assert.equal(res.converged, true);
  assert.equal(res.status, 'under-constrained');
  assert.equal(res.dof, 1);
  const c = byId(res.bodies, 'carriage');
  assert.ok(Math.abs(c.position[0] - 25) < 1e-2, `slid along X to ~25 (got ${c.position[0]})`);
  assert.ok(Math.abs(c.position[1]) < 1e-5 && Math.abs(c.position[2]) < 1e-5, `locked on rail Y=Z=0 (got ${c.position})`);
});

test('3D assembly: connected-component decomposition splits independent sub-assemblies', () => {
  const sys = {
    bodies: [
      { id: 'g1', position: [0, 0, 0], fixed: true },
      { id: 'a1', position: [3, 4, 5] },
      { id: 'g2', position: [100, 0, 0], fixed: true },
      { id: 'b1', position: [102, -3, 2] },
    ],
    mates: [
      { id: 'f1', kind: 'fixed-transform', bodyA: 'g1', bodyB: 'a1', relativePosition: [10, 0, 0] },
      { id: 'f2', kind: 'fixed-transform', bodyA: 'g2', bodyB: 'b1', relativePosition: [0, 15, 0] },
    ],
  };
  const decomp = decomposeAssemblyComponents(sys);
  assert.equal(decomp.componentCount, 2);

  const res = solveAssemblyMates3D(sys);
  assert.equal(res.converged, true);
  assert.equal(res.componentCount, 2);
  assert.equal(res.status, 'fully-constrained');
  assert.equal(res.dof, 0);
  const a1 = byId(res.bodies, 'a1');
  const b1 = byId(res.bodies, 'b1');
  assert.ok(Math.hypot(a1.position[0] - 10, a1.position[1], a1.position[2]) < 1e-5);
  assert.ok(Math.hypot(b1.position[0] - 100, b1.position[1] - 15, b1.position[2]) < 1e-5);
});

test('3D assembly: diagnostics detect conflicting contradictory mates', () => {
  const res = solveAssemblyMates3D({
    bodies: [
      { id: 'base', position: [0, 0, 0], fixed: true },
      { id: 'part', position: [5, 0, 0] },
    ],
    mates: [
      { id: 'd10', kind: 'distance', bodyA: 'base', pointA: [0, 0, 0], bodyB: 'part', pointB: [0, 0, 0], value: 10 },
      { id: 'd25', kind: 'distance', bodyA: 'base', pointA: [0, 0, 0], bodyB: 'part', pointB: [0, 0, 0], value: 25 },
    ],
  });
  assert.equal(res.converged, false);
  assert.equal(res.status, 'conflicting');
  assert.ok(res.conflictingMateIds.includes('d10') || res.conflictingMateIds.includes('d25'));
});
