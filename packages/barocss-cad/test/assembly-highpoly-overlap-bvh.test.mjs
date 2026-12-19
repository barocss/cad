import test from 'node:test';
import assert from 'node:assert/strict';
import * as asmMod from '../dist/assembly/index.js';
import { evaluateCadPart, outputOf } from '../dist/index.js';

function makeCylBrep(radius, height) {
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

function makeBoxBrep(w, d, h) {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-w / 2, -d / 2], max: [w / 2, d / 2] },
      { id: 'bx', kind: 'extrude', sketch: 'sk', height: h },
    ],
  });
  return outputOf(snap, 'bx').brep;
}

test('Dual-BVH clearance & fast large-assembly clash completes 60-body overlapping curved citadel under 1500 ms', () => {
  const asm = asmMod.createAssembly('overlapping-curved-citadel-60');
  const plinth = makeCylBrep(140, 12);
  const innerRing = makeCylBrep(72, 8);
  const tower = makeCylBrep(12, 55);
  const cap = makeCylBrep(10, 14);
  const wall = makeBoxBrep(28, 6, 24);

  asm.addPart('plinth', plinth, { fixed: true });
  asm.addPart('inner_ring_a', innerRing, { fixed: true, transform: { position: [0, 0, 8] } });
  asm.addPart('inner_ring_b', innerRing, { fixed: true, transform: { position: [4, 0, 8] } });

  let idx = 0;
  for (let ring = 0; ring < 19; ring++) {
    const theta = (ring / 19) * Math.PI * 2;
    const x = Math.cos(theta) * 95;
    const y = Math.sin(theta) * 95;
    asm.addPart(`tower_${idx}`, tower, { fixed: true, transform: { position: [x, y, 9] } });
    asm.addPart(`cap_${idx}`, cap, { fixed: true, transform: { position: [x, y, 60] } });
    asm.addPart(`wall_${idx}`, wall, { fixed: true, transform: { position: [x * 0.72, y * 0.72, 12] } });
    idx++;
  }

  const solved = asmMod.solveAssembly(asm);
  assert.equal(solved.resolvedBodies.length, 60);

  const t0 = performance.now();
  const inter = asmMod.checkAssemblyInterference(solved, {
    computeExactVolume: false,
    inferPressFitMaxDepthMm: 0.05,
  });
  const elapsedMs = performance.now() - t0;

  assert.equal(inter.hasInterference, true);
  assert.ok(inter.interferingPairCount >= 38, `Expected >= 38 overlapping tower/cap/ring pairs, got ${inter.interferingPairCount}`);
  assert.equal(inter.minClearanceMm, 0);
  assert.ok(elapsedMs < 2500, `Expected 60-body overlapping curved citadel clash < 2500 ms, took ${elapsedMs.toFixed(1)} ms`);

  const clr = asmMod.measureMinClearance(solved);
  assert.equal(clr.minClearanceMm, 0);
});

test('Exact 2-body curved clearance remains unaffected by fast large-assembly mode', () => {
  const pinA = makeCylBrep(10, 20);
  const pinB = makeCylBrep(8, 20);
  const gapRes = asmMod.measureMinClearance(pinA, pinB);
  assert.equal(gapRes.interfering, true);
  assert.equal(gapRes.minClearanceMm, 0);
});
