import test from 'node:test';
import assert from 'node:assert/strict';
import * as asm from '../dist/assembly/index.js';
import { evaluateCadPart, outputOf } from '../dist/index.js';

function makeCylinderBrep(radius, height) {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius },
      { id: 'cyl', kind: 'extrude', sketch: 'sk', height },
    ],
  });
  return outputOf(snap, 'cyl').brep;
}

test('#4904 measureMinClearance and checkAssemblyInterference prune disjoint high-poly pairs quickly with exact distance', () => {
  const a = asm.createAssembly('disjoint-high-poly-array');
  const cyl10 = makeCylinderBrep(10, 24);
  const cyl8 = makeCylinderBrep(8, 24);

  for (let i = 0; i < 14; i++) {
    a.addPart(`orb_${i}`, i % 2 === 0 ? cyl10 : cyl8, {
      fixed: i === 0,
      transform: { position: [i * 35, 0, 0] },
    });
  }
  const solved = asm.solveAssembly(a);
  const t0 = performance.now();
  const clearance = asm.measureMinClearance(solved, { segmentsPerQuarter: 16 });
  const elapsedMs = performance.now() - t0;

  // Adjacent cylinder centers are 35 mm apart: R=10 to R=8 exact surface gap is 35 - 10 - 8 = 17 mm.
  assert.ok(Math.abs(clearance.minClearanceMm - 17) < 0.05, `Expected 17 mm exact clearance, got ${clearance.minClearanceMm}`);
  assert.ok(elapsedMs < 1500, `Expected fast pruned clearance evaluation (<1500 ms), took ${elapsedMs.toFixed(1)} ms`);

  const inter = asm.checkAssemblyInterference(solved, { computeExactVolume: false, segmentsPerQuarter: 16 });
  assert.equal(inter.hasInterference, false);
  assert.equal(inter.collisionPairCount, 0);
});

test('#4905 loft diagnostic explains shared base sketch plane vs oriented section frames', () => {
  assert.throws(
    () =>
      evaluateCadPart({
        format: 'barocss-cad-part',
        version: 1,
        units: 'mm',
        parameters: {},
        features: [
          { id: 'sk0', kind: 'sketch', plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] }, profile: 'circle', center: [0, 0], radius: 10 },
          { id: 'sk1', kind: 'sketch', plane: { origin: [0, 0, 25], normal: [0, 0, 1], xAxis: [1, 0, 0] }, profile: 'circle', center: [0, 0], radius: 6 },
          { id: 'loft1', kind: 'loft', sections: [{ sketch: 'sk0', z: 0 }, { sketch: 'sk1', z: 25 }] },
        ],
      }),
    /loft sections must be sketched on the same plane.*share one base sketch plane/,
  );
});
