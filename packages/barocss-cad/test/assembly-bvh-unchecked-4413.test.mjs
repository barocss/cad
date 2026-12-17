import test from 'node:test';
import assert from 'node:assert/strict';
import * as api from '../dist/api/index.js';
import * as asm from '../dist/assembly/index.js';

test('ASM-10 (#4413): TLAS BVH broad-phase scales to 500 bodies and matches exact overlaps', () => {
  const bodies = [];
  for (let i = 0; i < 500; i++) {
    const x = i * 50;
    bodies.push({
      bounds: {
        min: [x, 0, 0],
        max: [x + 10, 10, 10],
      },
    });
  }
  // Force one deliberate overlap between body 10 and body 11
  bodies[11] = {
    bounds: {
      min: [505, 0, 0],
      max: [515, 10, 10],
    },
  };

  const t0 = performance.now();
  const root = asm.buildBodyTlas(bodies);
  const pairs = asm.queryTlasOverlapPairs(bodies, root);
  const elapsedMs = performance.now() - t0;

  assert.deepEqual(pairs, [[10, 11]]);
  assert.ok(elapsedMs < 500, `Expected TLAS broad-phase < 500ms, got ${elapsedMs.toFixed(1)}ms`);
});

test('ASM-10 (#4413): checkAssemblyInterference always returns unchecked array', () => {
  const a = asm.createAssembly('unchecked_smoke')
    .addPart('b1', api.createBoxBrep(20, 20, 20), { fixed: true })
    .addPart('b2', api.createBoxBrep(20, 20, 20), { transform: { position: [10, 0, 0] } });

  const solved = asm.solveAssembly(a);
  const report = asm.checkAssemblyInterference(solved);
  assert.equal(report.hasInterference, true);
  assert.ok(Array.isArray(report.unchecked));
  assert.equal(report.unchecked.length, 0);
});
