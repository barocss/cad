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
