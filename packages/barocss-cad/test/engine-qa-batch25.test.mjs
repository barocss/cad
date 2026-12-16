import test from 'node:test';
import assert from 'node:assert/strict';
import { solveAssemblyMates3D } from '../dist/index.js';
import { createAssembly, solveAssembly } from '../dist/assembly/index.js';
import { createBoxBrep, createCylinderBrep } from '../dist/api/index.js';

const Q_ID = [0, 0, 0, 1];

test('#4395: fixed: true subassembly with internal mates grounds its base while allowing internal fixed: false parts and subassemblies to drive', () => {
  const subL2 = createAssembly('subL2')
    .addPart('sleeve', createBoxBrep(20, 20, 10, { origin: [-10, -10, 0] }), { fixed: true })
    .addPart('rotor', createCylinderBrep(6, 25, { origin: [0, 0, 10] }), { fixed: false })
    .addMate({
      id: 'rev_rotor',
      kind: 'revolute',
      targetA: { part: 'sleeve', origin: [0, 0, 10], axis: [0, 0, 1], xAxis: [1, 0, 0] },
      targetB: { part: 'rotor', origin: [0, 0, 10], axis: [0, 0, 1], xAxis: [1, 0, 0] },
      orientation: 'aligned',
    });

  const subL1 = createAssembly('subL1')
    .addPart('rail', createBoxBrep(120, 20, 10, { origin: [0, -10, -10] }), { fixed: true })
    .addSubassembly('head', subL2, { fixed: false, transform: { position: [20, 0, 0] } })
    .addMate({
      id: 'sl_head',
      kind: 'slider',
      targetA: { part: 'rail', origin: [0, 0, 0], axis: [1, 0, 0], xAxis: [0, 1, 0] },
      targetB: { part: 'head/sleeve', origin: [0, 0, 0], axis: [1, 0, 0], xAxis: [0, 1, 0] },
      orientation: 'aligned',
    });

  const root = createAssembly('root3')
    .addPart('base', createBoxBrep(140, 60, 10, { origin: [-10, -30, -20] }), { fixed: true })
    .addSubassembly('stage', subL1, { fixed: true });

  const sol = solveAssembly(root, {
    drives: { 'stage/sl_head': 40, 'stage/head/rev_rotor': 90 },
  });
  assert.equal(sol.ok, true, `expected solve ok=true, got residualMm=${sol.residualMm}`);
  assert.ok(sol.residualMm < 1e-4, `residual too high: ${sol.residualMm}`);
  // stage/rail stays fixed at x=0, while stage/head/sleeve slides to x=40.
  assert.ok(Math.abs(sol.poses['stage/rail'].position[0]) < 1e-4);
  assert.ok(Math.abs(sol.poses['stage/head/sleeve'].position[0] - 40) < 1e-3, `sleeveX=${sol.poses['stage/head/sleeve'].position[0]}`);
});

test('#4327: solveAssemblyMates3D converges from obtuse (120/180 deg) concentric(aligned), 0-deg angle/perpendicular, and d=0 distance', () => {
  // 1) 120 deg obtuse concentric(aligned)
  const q120 = [Math.sin(Math.PI / 3), 0, 0, Math.cos(Math.PI / 3)];
  const r120 = solveAssemblyMates3D({
    bodies: [
      { id: 'A', position: [0, 0, 0], fixed: true },
      { id: 'B', position: [0, 0, 10], rotation: q120 },
    ],
    mates: [{
      id: 'm1', kind: 'concentric',
      bodyA: 'A', originA: [0, 0, 0], axisA: [0, 0, 1],
      bodyB: 'B', originB: [0, 0, 0], axisB: [0, 0, 1],
      orientation: 'aligned',
    }],
  });
  assert.equal(r120.converged, true, `120 deg concentric failed: maxResidual=${r120.maxResidual}`);
  assert.ok(r120.maxResidual < 1e-6);

  // 2) 180 deg antipodal concentric(aligned)
  const q180 = [1, 0, 0, 0];
  const r180 = solveAssemblyMates3D({
    bodies: [
      { id: 'A', position: [0, 0, 0], fixed: true },
      { id: 'B', position: [0, 0, 10], rotation: q180 },
    ],
    mates: [{
      id: 'm1', kind: 'concentric',
      bodyA: 'A', originA: [0, 0, 0], axisA: [0, 0, 1],
      bodyB: 'B', originB: [0, 0, 0], axisB: [0, 0, 1],
      orientation: 'aligned',
    }],
  });
  assert.equal(r180.converged, true, `180 deg concentric failed: maxResidual=${r180.maxResidual}`);
  assert.ok(r180.maxResidual < 1e-6);

  // 3) 0 deg start angle mate (45, 90, 180 deg)
  for (const targetRad of [Math.PI / 4, Math.PI / 2, Math.PI]) {
    const rAng = solveAssemblyMates3D({
      bodies: [
        { id: 'A', position: [0, 0, 0], fixed: true },
        { id: 'B', position: [0, 0, 0], rotation: Q_ID },
      ],
      mates: [{
        id: 'ang', kind: 'angle',
        bodyA: 'A', axisA: [1, 0, 0],
        bodyB: 'B', axisB: [1, 0, 0],
        value: targetRad,
      }],
    });
    assert.equal(rAng.converged, true, `angle(${(targetRad * 180 / Math.PI).toFixed(0)} deg) failed: maxResidual=${rAng.maxResidual}`);
    assert.ok(rAng.maxResidual < 1e-6);
  }

  // 4) d=0 coincident start distance(10)
  const rDist = solveAssemblyMates3D({
    bodies: [
      { id: 'A', position: [0, 0, 0], rotation: Q_ID, fixed: true },
      { id: 'B', position: [0, 0, 0], rotation: Q_ID },
    ],
    mates: [{
      id: 'm1', kind: 'distance',
      bodyA: 'A', pointA: [0, 0, 0],
      bodyB: 'B', pointB: [0, 0, 0],
      value: 10,
    }],
  });
  assert.equal(rDist.converged, true, `distance(10) from d=0 failed: maxResidual=${rDist.maxResidual}`);
  assert.ok(rDist.maxResidual < 1e-6);

  // 5) 0 deg aligned start perpendicular
  const rPerp = solveAssemblyMates3D({
    bodies: [
      { id: 'A', position: [0, 0, 0], rotation: Q_ID, fixed: true },
      { id: 'B', position: [0, 0, 0], rotation: Q_ID },
    ],
    mates: [{
      id: 'm1', kind: 'perpendicular',
      bodyA: 'A', axisA: [0, 0, 1],
      bodyB: 'B', axisB: [0, 0, 1],
    }],
  });
  assert.equal(rPerp.converged, true, `perpendicular from 0 deg failed: maxResidual=${rPerp.maxResidual}`);
  assert.ok(rPerp.maxResidual < 1e-6);
});
