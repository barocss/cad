import test from 'node:test';
import assert from 'node:assert/strict';
import * as cad from '../dist/index.js';

test('ASM-06 (#4410): structured conflictingSubsets and suggestedFixes on contradictory mates', () => {
  const res = cad.solveAssemblyMates3D({
    bodies: [
      { id: 'A', position: [0, 0, 0], fixed: true },
      { id: 'B', position: [0, 0, 10] },
    ],
    mates: [
      {
        id: 'd1',
        kind: 'distance',
        bodyA: 'A', pointA: [0, 0, 0], normalA: [0, 0, 1],
        bodyB: 'B', pointB: [0, 0, 0], normalB: [0, 0, -1],
        distance: 10,
      },
      {
        id: 'd2',
        kind: 'distance',
        bodyA: 'A', pointA: [0, 0, 0], normalA: [0, 0, 1],
        bodyB: 'B', pointB: [0, 0, 0], normalB: [0, 0, -1],
        distance: 25,
      },
    ],
  });

  assert.equal(res.converged, false);
  assert.equal(res.status, 'conflicting');
  assert.ok(Array.isArray(res.conflictingSubsets) && res.conflictingSubsets.length >= 1);
  assert.equal(res.conflictingSubsets[0].code, 'ASM_CONFLICTING_SUBSET');
  assert.equal(res.conflictingSubsets[0].kind, 'contradictory');
  assert.ok(Array.isArray(res.suggestedFixes) && res.suggestedFixes.length >= 1);
});

test('ASM-06 (#4410): sparse row-basis rank detects redundancy past 120 unknowns (>20 free bodies)', () => {
  const N = 22; // 22 * 6 = 132 unknowns > 120
  const bodies = [{ id: 'base', position: [0, 0, 0], fixed: true }];
  const mates = [];
  for (let i = 1; i <= N; i++) {
    bodies.push({ id: `b${i}`, position: [i * 10, 0, 0] });
    mates.push({
      id: `m${i}`,
      kind: 'coincident-plane',
      bodyA: i === 1 ? 'base' : `b${i - 1}`,
      pointA: [0, 0, 0],
      normalA: [0, 0, 1],
      bodyB: `b${i}`,
      pointB: [0, 0, 0],
      normalB: [0, 0, 1],
      orientation: 'aligned',
    });
  }
  // Add an exact duplicate of m1 (linearly dependent row)
  mates.push({
    id: 'm1_dup',
    kind: 'coincident-plane',
    bodyA: 'base',
    pointA: [0, 0, 0],
    normalA: [0, 0, 1],
    bodyB: 'b1',
    pointB: [0, 0, 0],
    normalB: [0, 0, 1],
    orientation: 'aligned',
  });

  const res = cad.solveAssemblyMates3D({ bodies, mates });
  assert.equal(res.unknownCount, N * 6);
  assert.ok(res.redundantMateIds.includes('m1_dup'), `expected m1_dup in redundantMateIds, got ${JSON.stringify(res.redundantMateIds)}`);
  assert.ok(res.conflictingSubsets?.some(s => s.code === 'ASM_OVERCONSTRAINED_REDUNDANT'));
  assert.ok(res.suggestedFixes?.some(f => f.mateId === 'm1_dup' && f.action === 'suppress'));
});
