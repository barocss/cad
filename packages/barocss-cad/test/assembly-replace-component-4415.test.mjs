import test from 'node:test';
import assert from 'node:assert/strict';
import * as api from '../dist/api/index.js';
import * as asm from '../dist/assembly/index.js';

test('ASM-12 (#4415): replaceComponent preserves mates and reports missing anchors', () => {
  const a = asm.createAssembly('replace_test')
    .addPart('base', api.createBoxBrep(40, 40, 10), { fixed: true })
    .addPart('pin', api.createCylinderBrep(5, 20), {
      fixed: false,
      anchors: [asm.definePartAnchor({ name: 'bottom', origin: [0, 0, 0], zAxis: [0, 0, 1], xAxis: [1, 0, 0] })],
    })
    .addMate({
      id: 'm_pin',
      kind: 'revolute',
      targetA: { part: 'base', origin: [0, 0, 10], axis: [0, 0, 1], xAxis: [1, 0, 0] },
      targetB: { part: 'pin', anchor: 'bottom' },
      orientation: 'aligned',
    });

  // Replace with thicker pin keeping existing anchor
  const report1 = a.replaceComponent('pin', api.createCylinderBrep(8, 25), { name: 'pin_v2' });
  assert.deepEqual(report1.preservedMateIds, ['m_pin']);
  assert.deepEqual(report1.missingAnchors, []);
  const solved1 = asm.solveAssembly(a, { drives: { m_pin: 30 } });
  assert.equal(solved1.ok, true);

  // Replace with explicit empty anchors list -> missingAnchors reports 'bottom'
  const report2 = a.replaceComponent('pin', api.createCylinderBrep(8, 25), { anchors: [] });
  assert.deepEqual(report2.preservedMateIds, ['m_pin']);
  assert.deepEqual(report2.missingAnchors, ['bottom']);
});

test('ASM-12 (#4415 / #4395): fixed 2-level subassembly preserves internal fixed: false revolute DOF', () => {
  const subL2 = asm.createAssembly('subL2')
    .addPart('sleeve', api.createBoxBrep(20, 20, 10), { fixed: true })
    .addPart('rotor', api.createCylinderBrep(6, 25), { fixed: false })
    .addMate({
      id: 'rev_rotor',
      kind: 'revolute',
      targetA: { part: 'sleeve', origin: [0, 0, 10], axis: [0, 0, 1], xAxis: [1, 0, 0] },
      targetB: { part: 'rotor', origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
      orientation: 'aligned',
    });

  const subL1 = asm.createAssembly('subL1')
    .addPart('rail', api.createBoxBrep(80, 20, 10), { fixed: true })
    .addSubassembly('stage', subL2, { fixed: false });

  const root = asm.createAssembly('root_asm')
    .addSubassembly('base_sub', subL1, { fixed: true });

  const solved = asm.solveAssembly(root, { drives: { 'base_sub/stage/rev_rotor': 45 } });
  assert.equal(solved.ok, true);

  root.setSubassemblyFixed('base_sub', false);
  assert.equal(root.getSubassembly('base_sub')?.fixed, false);
});

test('#4632: distance(mode: "point") mate preserves satisfied initial placement and orientation instead of teleporting along zAxis', () => {
  const base = api.createBoxBrep(18, 14, 6);
  const peg = api.createBoxBrep(6, 6, 8);
  const initPos = [32, 7, 0];
  const expectedDist = Math.hypot(32 - 9, 7 - 7, 0 - 6);

  const a = asm.createAssembly('dist_point_seed')
    .addPart('base', base, {
      fixed: true,
      anchors: [asm.definePartAnchor({ name: 'top', origin: [9, 7, 6], zAxis: [0, 0, 1], xAxis: [1, 0, 0] })],
    })
    .addPart('peg', peg, {
      fixed: false,
      transform: { position: initPos },
      anchors: [asm.definePartAnchor({ name: 'bottom', origin: [0, 0, 0], zAxis: [0, 0, 1], xAxis: [1, 0, 0] })],
    })
    .addMate({
      id: 'm_dist',
      kind: 'distance',
      mode: 'point',
      targetA: { part: 'base', anchor: 'top' },
      targetB: { part: 'peg', anchor: 'bottom' },
      distanceMm: expectedDist,
    });

  const solved = asm.solveAssembly(a);
  assert.equal(solved.ok, true);
  const pose = solved.poses.peg;
  assert.ok(pose);
  assert.ok(
    Math.hypot(
      pose.position[0] - initPos[0],
      pose.position[1] - initPos[1],
      pose.position[2] - initPos[2],
    ) < 1e-6,
    `expected peg near ${initPos}, got ${pose.position}`,
  );
  // Also confirm unsatisfied point-distance projects radially rather than snapping onto +Z.
  const aUnsat = asm.createAssembly('dist_point_unsat')
    .addPart('base', base, {
      fixed: true,
      anchors: [asm.definePartAnchor({ name: 'top', origin: [0, 0, 0], zAxis: [0, 0, 1], xAxis: [1, 0, 0] })],
    })
    .addPart('peg', peg, {
      fixed: false,
      transform: { position: [20, 0, 0] },
      anchors: [asm.definePartAnchor({ name: 'bottom', origin: [0, 0, 0], zAxis: [0, 0, 1], xAxis: [1, 0, 0] })],
    })
    .addMate({
      id: 'm_dist_10',
      kind: 'distance',
      mode: 'point',
      targetA: { part: 'base', anchor: 'top' },
      targetB: { part: 'peg', anchor: 'bottom' },
      distanceMm: 10,
    });

  const solvedUnsat = asm.solveAssembly(aUnsat);
  assert.equal(solvedUnsat.ok, true);
  const poseUnsat = solvedUnsat.poses.peg;
  assert.ok(poseUnsat);
  assert.ok(Math.abs(poseUnsat.position[0] - 10) < 1e-5, `expected X=10, got ${poseUnsat.position}`);
  assert.ok(Math.abs(poseUnsat.position[1]) < 1e-5, `expected Y=0, got ${poseUnsat.position}`);
  assert.ok(Math.abs(poseUnsat.position[2]) < 1e-5, `expected Z=0, got ${poseUnsat.position}`);
});
