import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  tessellateBrep,
  thickenSolid,
} from '../dist/index.js';
import { createBoxBrep, Location, part } from '../dist/api/index.js';
import * as asm from '../dist/assembly/index.js';

test('#4386 [P0]: tessellateBrep and brepMassProperties finish rapidly without OOM on near-tangent unequal-radius orthogonal cylinders', () => {
  const p = part('a')
    .cylinder({ r: 10, h: 40, z: -20 })
    .intersect(s =>
      s.cylinder({ r: 6, h: 40, z: -20 })
        .moved(Location.of({ position: [4 + 1e-6, 0, 0], rotation: [90, 0, 0] })),
    );
  const brep = evaluateCadPart(p.doc).outputs[0].brep;
  assert.equal(checkBrep(brep, { strict: true }).valid, true);

  const t0 = performance.now();
  const mesh = tessellateBrep(brep);
  const dtTess = performance.now() - t0;
  assert.ok(dtTess < 5000, `tessellateBrep took ${dtTess.toFixed(0)}ms`);
  assert.ok(mesh.indices.length / 3 > 20 && mesh.indices.length / 3 < 10_000, `triCount=${mesh.indices.length / 3}`);

  const mass = brepMassProperties(brep, 1);
  assert.ok(Number.isFinite(mass.volume) && mass.volume > 1800 && mass.volume < 2100, `volume=${mass.volume}`);
});

test('#4391 [P1]: thickenSolid on 9-point periodic rational NURBS torus succeeds at grid=40 and grid=20 without C0 seam crack', () => {
  const R = 25, r = 8, w = Math.SQRT1_2;
  const c = [[1, 0, 1], [1, 1, w], [0, 1, 1], [-1, 1, w], [-1, 0, 1], [-1, -1, w], [0, -1, 1], [1, -1, w], [1, 0, 1]];
  const k = [0, 0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1, 1];
  const torus = {
    kind: 'surface', id: 'torus', degreeU: 2, degreeV: 2, knotsU: k, knotsV: k,
    controlPoints: c.map(([cu, su]) => c.map(([cv, sv]) => [(R + r * cv) * cu, (R + r * cv) * su, r * sv])),
    weights: c.map(([, , wu]) => c.map(([, , wv]) => wu * wv)),
  };

  for (const grid of [20, 40]) {
    for (const side of ['normal', 'reverse', 'both']) {
      const solid = thickenSolid({ surface: torus, thickness: 2, side, grid, id: `tor_${grid}_${side}` });
      assert.equal(checkBrep(solid, { strict: true }).valid, true, `grid=${grid} side=${side} strict invalid`);
      assert.equal(solid.shells.length, 2, `grid=${grid} side=${side} expected 2 closed shells`);
    }
  }
});

test('#4388 [P0] + #4319: subassembly-local fixed:true stays world-grounded without cross-boundary mates and yields when externally mated', () => {
  // Case A (#4388): stationary multi-level subassembly with internal fixed:true and NO cross-boundary mates
  const box = createBoxBrep(10, 10, 10);
  const inner = asm.createAssembly('Inner')
    .addPart('p0', box, { fixed: true, transform: { position: [0, 0, 0] } })
    .addPart('p1', box, { fixed: false, transform: { position: [30, 0, 0] } })
    .addMate({
      id: 'd0',
      kind: 'distance',
      targetA: { part: 'p0', origin: [0, 0, 0], axis: [1, 0, 0], xAxis: [0, 1, 0] },
      targetB: { part: 'p1', origin: [0, 0, 0], axis: [1, 0, 0], xAxis: [0, 1, 0] },
      distanceMm: 30,
      mode: 'point',
    });
  const rootA = asm.createAssembly('RootA').addSubassembly('m0', inner);
  const flatA = asm.flattenAssembly(rootA);
  assert.equal(flatA.leaves.find(l => l.id === 'm0/p0')?.fixed, true, 'unmated subassembly internal fixed:true stays world-grounded');
  const solvedA = asm.solveAssembly(rootA);
  assert.equal(solvedA.ok, true);

  // Case B (#4319): movable subassembly constrained by parent-level mate demotes internal fixed:true
  const subB = asm.createAssembly('SubB')
    .addPart('base', box, { fixed: true, transform: { position: [0, 0, 0] } })
    .addPart('cap', box, { fixed: false, transform: { position: [0, 0, 10] } })
    .addMate({
      id: 'm_int',
      kind: 'rigid',
      targetA: { part: 'base', origin: [0, 0, 10], axis: [0, 0, 1], xAxis: [1, 0, 0] },
      targetB: { part: 'cap', origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
    });
  const rootB = asm.createAssembly('RootB')
    .addPart('frame', box, { fixed: true, transform: { position: [0, 0, 0] } })
    .addSubassembly('sub', subB, { fixed: false, transform: { position: [0, 0, 0] } })
    .addMate({
      id: 'm_ext',
      kind: 'rigid',
      targetA: { part: 'frame', origin: [50, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
      targetB: { part: 'sub/base', origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
    });
  const flatB = asm.flattenAssembly(rootB);
  assert.equal(flatB.leaves.find(l => l.id === 'sub/base')?.fixed, false, 'externally mated subassembly demotes internal fixed:true');
  const solvedB = asm.solveAssembly(rootB);
  assert.equal(solvedB.ok, true);
  assert.ok(Math.abs(solvedB.poses['sub/base'].position[0] - 50) < 1e-3);
  assert.ok(Math.abs(solvedB.poses['sub/cap'].position[0] - 50) < 1e-3);
});
