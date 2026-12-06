import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeRigidBlockDof,
  createRigidSketchBlock,
  evaluateRigidSketchBlock,
  signedDoubleArea2D,
  solveRigidSketchBlock,
  ungroupRigidSketchBlock,
  verifyProperRigidTransform,
} from '../dist/index.js';

const HOLES = [
  { id: 'A', x: 10, y: 10, radiusMM: 2 },
  { id: 'B', x: 28, y: 10, radiusMM: 2 },
  { id: 'C', x: 10, y: 20, radiusMM: 2 },
];

const INTERNAL_CONSTRAINTS = [
  { id: 'c_dist_ab', kind: 'distance', entities: ['A', 'B'], value: 18 },
  { id: 'c_dist_ac', kind: 'distance', entities: ['A', 'C'], value: 10 },
  { id: 'c_dist_bc', kind: 'distance', entities: ['B', 'C'], value: Math.hypot(18, 10) },
  { id: 'c_rad_a', kind: 'radius', entities: ['A'], value: 2 },
  { id: 'c_rad_b', kind: 'radius', entities: ['B'], value: 2 },
  { id: 'c_rad_c', kind: 'radius', entities: ['C'], value: 2 },
];

const close = (a, b, tol = 1e-9, label = '') => assert.ok(Math.abs(a - b) <= tol, `${label}: ${a} !== ${b}`);

test('#1533: rigid group has 3 DOFs (2T+1R), translates (+7,+3) and rotates +90° about A\'=(17,13) preserving spacing, IDs, radii, and det=+1', () => {
  const block = createRigidSketchBlock({
    blockId: 'mount-holes',
    worldEntities: HOLES,
    internalConstraints: INTERNAL_CONSTRAINTS,
  });

  // Unconstrained rigid group: 2 translation + 1 rotation = 3 DOFs (never 0, never scale).
  const dof0 = computeRigidBlockDof(block);
  assert.deepEqual(dof0, { totalDof: 3, translationDof: 2, rotationDof: 1, remainingDof: 3, drivingAttachments: 0 });
  close(block.signedDoubleAreaRef, 180, 1e-12, 'initial signed double area');

  const solved = solveRigidSketchBlock(block, {
    requestedDeltaX: 7,
    requestedDeltaY: 3,
    requestedDeltaRotationDeg: 90,
  });
  assert.equal(solved.ok, true);
  const [A, B, C] = solved.evaluated.worldEntities;
  assert.equal(A.id, 'A');
  assert.equal(B.id, 'B');
  assert.equal(C.id, 'C');
  close(A.x, 17, 1e-12, 'A.x'); close(A.y, 13, 1e-12, 'A.y'); close(A.radiusMM, 2, 1e-12, 'A.r');
  close(B.x, 17, 1e-12, 'B.x'); close(B.y, 31, 1e-12, 'B.y'); close(B.radiusMM, 2, 1e-12, 'B.r');
  close(C.x, 7, 1e-12, 'C.x'); close(C.y, 13, 1e-12, 'C.y'); close(C.radiusMM, 2, 1e-12, 'C.r');

  // Pairwise distances: 18, 10, sqrt(424)
  close(Math.hypot(B.x - A.x, B.y - A.y), 18, 1e-12, '|AB|');
  close(Math.hypot(C.x - A.x, C.y - A.y), 10, 1e-12, '|AC|');
  close(Math.hypot(C.x - B.x, C.y - B.y), Math.sqrt(424), 1e-12, '|BC|');
  assert.equal(solved.evaluated.determinant, 1);
  close(solved.evaluated.signedDoubleAreaMM2, 180, 1e-12, 'preserved signed double area');
  assert.ok(solved.evaluated.maxSpacingDriftMM <= 1e-12);
});

test('#1533: external datum attachments govern DOF (3 -> 1 -> 0) and refuse improper reflection det=-1 atomically', () => {
  const baseBlock = createRigidSketchBlock({
    blockId: 'mount-holes',
    worldEntities: HOLES,
    internalConstraints: INTERNAL_CONSTRAINTS,
    externalAttachments: [{ id: 'ext_A', entityId: 'A', kind: 'point-coincident', targetX: 17, targetY: 13 }],
  });

  // 1 external coincidence at A leaves 1 rotational DOF.
  assert.deepEqual(computeRigidBlockDof(baseBlock), {
    totalDof: 3, translationDof: 0, rotationDof: 1, remainingDof: 1, drivingAttachments: 1,
  });

  // Pure rotation +90° around pinned datum A=(17,13) succeeds cleanly.
  const rotated = solveRigidSketchBlock(baseBlock, { requestedDeltaRotationDeg: 90 });
  assert.equal(rotated.ok, true);
  close(rotated.evaluated.worldEntities[0].x, 17);
  close(rotated.evaluated.worldEntities[1].y, 31);
  close(rotated.evaluated.worldEntities[2].x, 7);

  // Conflicting translation that tries to pull A off its external datum refuses atomically.
  const badMove = solveRigidSketchBlock(rotated.block, { requestedDeltaX: 5, requestedDeltaY: 0 });
  assert.equal(badMove.ok, false);
  assert.equal(badMove.code, 'RIGID_BLOCK_EXTERNAL_CONFLICT');
  assert.deepEqual(badMove.block, rotated.block, 'input block must remain untouched on atomic conflict');

  // Adding a second distinct external coincidence at B=(17,31) fixes the remaining rotational DOF (0 DOFs).
  const fixed2 = solveRigidSketchBlock(rotated.block, {
    extraAttachments: [{ id: 'ext_B', entityId: 'B', kind: 'point-coincident', targetX: 17, targetY: 31 }],
  });
  assert.equal(fixed2.ok, true);
  assert.deepEqual(fixed2.dof, { totalDof: 3, translationDof: 0, rotationDof: 0, remainingDof: 0, drivingAttachments: 2 });

  // INDEPENDENT REFLECTION CONTROL: holding A=(17,13) and B=(17,31) fixed, demanding C=(27,13)
  // preserves all pairwise distances (18, 10, sqrt(424)) and radii, but flips signed double area +180 -> -180 mm^2!
  const reflected = [
    { id: 'A', x: 17, y: 13, radiusMM: 2 },
    { id: 'B', x: 17, y: 31, radiusMM: 2 },
    { id: 'C', x: 27, y: 13, radiusMM: 2 },
  ];
  close(signedDoubleArea2D(reflected[0], reflected[1], reflected[2]), -180, 1e-12, 'reflected signed double area');
  const oracle = verifyProperRigidTransform(HOLES, reflected);
  assert.equal(oracle.ok, false);
  assert.equal(oracle.isReflection, true);
  assert.equal(oracle.determinant, -1);

  const beforeSnapshot = JSON.stringify(fixed2.block);
  const reflectAttempt = solveRigidSketchBlock(fixed2.block, {
    extraAttachments: [{ id: 'ext_C_reflect', entityId: 'C', kind: 'point-coincident', targetX: 27, targetY: 13 }],
  });
  assert.equal(reflectAttempt.ok, false);
  assert.equal(reflectAttempt.code, 'RIGID_BLOCK_REFLECTION_CONFLICT');
  assert.equal(JSON.stringify(reflectAttempt.block), beforeSnapshot, 'reflection refusal must be atomic (zero mutations)');
  assert.equal(evaluateRigidSketchBlock(reflectAttempt.block).worldEntities[2].x, 7, 'C stays at proper rigid (7,13)');
});

test('#1533: atomic ungroup restores internal constraint IDs intact or refuses conflicts without half-ungrouped state', () => {
  const block = createRigidSketchBlock({
    blockId: 'mount-holes',
    worldEntities: HOLES,
    internalConstraints: INTERNAL_CONSTRAINTS,
  });

  // Conflicting existing constraint ID -> atomic refusal leaving block intact.
  const clashId = ungroupRigidSketchBlock(block, [{ id: 'c_dist_ab', kind: 'distance', entities: ['A', 'B'], value: 18 }]);
  assert.equal(clashId.ok, false);
  assert.equal(clashId.code, 'RIGID_BLOCK_UNGROUP_CONFLICT');
  assert.deepEqual(clashId.block, block);

  // Conflicting geometric distance value on the same pair -> atomic refusal leaving block intact.
  const clashVal = ungroupRigidSketchBlock(block, [{ id: 'ext_conflict', kind: 'distance', entities: ['A', 'B'], value: 22 }]);
  assert.equal(clashVal.ok, false);
  assert.equal(clashVal.code, 'RIGID_BLOCK_UNGROUP_CONFLICT');
  assert.deepEqual(clashVal.block, block);

  // Clean ungroup -> restores all 6 internal constraints with exact IDs.
  const clean = ungroupRigidSketchBlock(block, []);
  assert.equal(clean.ok, true);
  assert.deepEqual(clean.restoredConstraintIds, INTERNAL_CONSTRAINTS.map(c => c.id));
});
