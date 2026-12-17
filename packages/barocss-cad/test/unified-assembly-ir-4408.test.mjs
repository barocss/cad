import test from 'node:test';
import assert from 'node:assert/strict';
import * as api from '../dist/api/index.js';
import * as asm from '../dist/assembly/index.js';

test('ASM-01 (#4408): 16 canonical MateKinds and lossless round-trip mapping', () => {
  assert.equal(asm.UNIFIED_BASE_ID, 'base');
  assert.equal(asm.normalizeBaseId('root'), 'base');
  assert.equal(asm.normalizeBaseId('base'), 'base');
  assert.equal(asm.normalizeBaseId('arm:1'), 'arm:1');

  assert.equal(asm.UNIFIED_MATE_KINDS.length, 16);
  const expected = [
    'coincident', 'concentric', 'distance', 'angle', 'tangent',
    'lock', 'cam', 'fastened', 'ball', 'universal', 'cylindrical',
    'path', 'slot', 'gear', 'rack-pinion', 'screw',
  ];
  assert.deepEqual([...asm.UNIFIED_MATE_KINDS], expected);

  const pairs = [
    ['rigid', 'fastened'],
    ['revolute', 'concentric'],
    ['slider', 'cylindrical'],
    ['belt-pulley', 'gear'],
    ['width', 'distance'],
    ['cam-follower', 'cam'],
    ['coincident', 'coincident'],
    ['concentric', 'concentric'],
    ['distance', 'distance'],
    ['gear', 'gear'],
    ['rack-pinion', 'rack-pinion'],
    ['screw', 'screw'],
    ['slot', 'slot'],
  ];
  for (const [src, unified] of pairs) {
    assert.equal(asm.toUnifiedMateKind(src), unified);
    assert.equal(asm.fromUnifiedMateKind({ kind: unified, sourceKind: src }), src);
  }
});

test('ASM-01 (#4408): buildUnifiedAssemblyGraph & solveUnifiedAssembly return unified SolvedAssemblyState', () => {
  const a = asm.createAssembly('two_link')
    .addPart('root', api.createBoxBrep(20, 20, 10), { fixed: true })
    .addPart('arm', api.createBoxBrep(40, 10, 10), { fixed: false })
    .addMate({
      id: 'j1',
      kind: 'revolute',
      targetA: { part: 'root', origin: [0, 0, 10], axis: [0, 0, 1], xAxis: [1, 0, 0] },
      targetB: { part: 'arm', origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
      orientation: 'aligned',
    });

  const graph = asm.buildUnifiedAssemblyGraph(a);
  assert.equal(graph.baseId, 'base');
  assert.equal(graph.isAcyclic, true);
  assert.equal(graph.hasClosedLoops, false);
  assert.equal(graph.nodes[0].isBase, true);
  assert.equal(graph.mates[0].kind, 'concentric');
  assert.equal(graph.mates[0].sourceKind, 'revolute');
  assert.equal(graph.mates[0].metadata.axialLocked, true);

  const solved = asm.solveUnifiedAssembly(a, { drives: { j1: 45 } });
  assert.equal(solved.ok, true);
  assert.equal(solved.baseId, 'base');
  assert.equal(solved.solverPath, 'dag-fast-path');
  assert.equal(solved.dof, solved.detail.degreesOfFreedom);
  assert.ok(Array.isArray(solved.conflictingSubsets));
  assert.ok(Array.isArray(solved.suggestedFixes));
});
