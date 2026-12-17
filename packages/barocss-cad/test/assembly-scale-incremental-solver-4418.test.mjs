import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, outputOf, transformBrep } from '../dist/index.js';
import { evaluateCadAssembly } from '../dist/document/cad-assembly.js';
import {
  createAssembly,
  LazyAssemblyBrepStore,
  partitionAssemblyComponents,
  solveAssemblyIncremental,
} from '../dist/assembly/index.js';

function translateBrep(brep, dx, dy, dz) {
  return transformBrep(brep, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [dx, dy, dz] });
}

function makeBox(dx, dy, dz) {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-dx / 2, -dy / 2], max: [dx / 2, dy / 2] },
      { id: 'b', kind: 'extrude', sketch: 'sk', height: dz },
    ],
  });
  return outputOf(snap, 'b').brep;
}

test('#4418: cad-assembly limits support 1000+ part assemblies and LazyAssemblyBrepStore evicts & reloads', () => {
  assert.throws(
    () =>
      evaluateCadAssembly({
        schema: 'barocss-cad-assembly',
        version: 0,
        assemblyId: 'big',
        revision: 1,
        lengthUnit: 'mm',
        rotationUnit: 'deg',
        frame: 'assembly-space-xyz',
        parts: [],
        instances: [],
      }),
    /1\.\.1024/,
  );

  const store = new LazyAssemblyBrepStore();
  store.register({ partKey: 'p1', bounds: { min: [-5, -5, 0], max: [5, 5, 10] }, loadBrep: () => makeBox(10, 10, 10) });
  store.register({ partKey: 'p2', bounds: { min: [-10, -5, 0], max: [10, 5, 10] }, loadBrep: () => makeBox(20, 10, 10) });
  assert.equal(store.registeredCount, 2);
  assert.equal(store.isMaterialized('p1'), false);

  const b1 = store.materialize('p1');
  assert.ok(b1.faces.length >= 6);
  assert.equal(store.isMaterialized('p1'), true);
  assert.equal(store.totalLoadCalls, 1);
  // Cached hit does not increment load count
  assert.equal(store.materialize('p1'), b1);
  assert.equal(store.totalLoadCalls, 1);
  // Evict preserves descriptor and reloads on next materialize
  assert.equal(store.evict('p1'), true);
  assert.equal(store.getDescriptor('p1')?.partKey, 'p1');
  store.materialize('p1');
  assert.equal(store.totalLoadCalls, 2);
});

test('#4418: partitionAssemblyComponents & solveAssemblyIncremental only re-solves dirty connected component', () => {
  const asm = createAssembly('MultiComponentAsm');
  asm.addPart('base1', makeBox(10, 10, 10), { fixed: true });
  asm.addPart('slider1', makeBox(10, 10, 10));
  asm.addMate({
    id: 'm1',
    kind: 'rigid',
    targetA: { part: 'base1', origin: [10, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
    targetB: { part: 'slider1', origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
  });

  asm.addPart('base2', makeBox(10, 10, 10), { fixed: true, transform: { position: [100, 0, 0] } });
  asm.addPart('slider2', makeBox(10, 10, 10), { transform: { position: [100, 0, 0] } });
  asm.addMate({
    id: 'm2',
    kind: 'rigid',
    targetA: { part: 'base2', origin: [10, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
    targetB: { part: 'slider2', origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
  });

  asm.addPart('stand3', makeBox(5, 5, 5), { fixed: true, transform: { position: [200, 0, 0] } });

  const components = partitionAssemblyComponents(asm.flatten());
  assert.equal(components.length, 3);

  const initial = solveAssemblyIncremental(asm, null);
  assert.equal(initial.result.ok, true);
  assert.equal(initial.solvedComponentCount, 3);
  assert.equal(initial.reusedComponentCount, 0);

  const incremental = solveAssemblyIncremental(asm, initial.result, {
    dirtyPartIds: ['slider1'],
  });
  assert.equal(incremental.result.ok, true);
  assert.equal(incremental.totalComponents, 3);
  assert.equal(incremental.solvedComponentCount, 1);
  assert.equal(incremental.reusedComponentCount, 2);
  assert.equal(incremental.solvedLeafCount, 2);
  assert.equal(incremental.reusedLeafCount, 3);
  assert.deepEqual(incremental.result.poses['slider2'], initial.result.poses['slider2']);
});
