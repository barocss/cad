import test from 'node:test';
import assert from 'node:assert/strict';
import * as api from '../dist/api/index.js';
import * as asm from '../dist/assembly/index.js';

test('ASM (#4904): measureMinClearance matches exact clearance on disjoint curved solids and stays fast', () => {
  // Four radius-10 cylinders spaced along X with a known minimum gap of 5mm between c0 and c1.
  // With high tessellation (segmentsPerQuarter: 24 -> 96 segments around each cylinder),
  // cold O(N^2) scanning without seed pruning would inspect thousands of unnecessary pairs.
  const cyl = api.createCylinderBrep(10, 30);
  const a = asm.createAssembly('clearance_perf_disjoint_cyls')
    .addPart('c0', cyl, { fixed: true, transform: { position: [0, 0, 0] } })
    .addPart('c1', cyl, { transform: { position: [25, 0, 0] } }) // center dist 25 -> gap 5mm
    .addPart('c2', cyl, { transform: { position: [80, 0, 0] } }) // center dist 55 -> gap 35mm
    .addPart('c3', cyl, { transform: { position: [160, 0, 0] } }); // center dist 80 -> gap 60mm

  const solved = asm.solveAssembly(a);
  const t0 = performance.now();
  const summary = asm.measureMinClearance(solved, { segmentsPerQuarter: 24 });
  const elapsedMs = performance.now() - t0;

  assert.ok(summary.closestPair, 'expected a closestPair');
  assert.equal(summary.closestPair.interfering, false);
  assert.ok(
    Math.abs(summary.minClearanceMm - 5) < 0.15,
    `expected minClearanceMm ~ 5, got ${summary.minClearanceMm}`,
  );
  assert.equal(summary.pairs.length, 6);
  for (const p of summary.pairs) {
    assert.equal(p.interfering, false);
  }
  assert.ok(elapsedMs < 5000, `expected measureMinClearance < 5000ms, got ${elapsedMs.toFixed(1)}ms`);
});

test('ASM (#4904): measureMinClearance detects interfering and touching pairs with default and explicit computeExactVolume', () => {
  const a = asm.createAssembly('clearance_perf_overlap')
    .addPart('b1', api.createBoxBrep(20, 20, 20), { fixed: true })
    .addPart('b2', api.createBoxBrep(20, 20, 20), { transform: { position: [10, 0, 0] } })
    .addPart('b3', api.createBoxBrep(20, 20, 20), { transform: { position: [45, 0, 0] } });

  const solved = asm.solveAssembly(a);
  const defaultSummary = asm.measureMinClearance(solved);
  const exactSummary = asm.measureMinClearance(solved, { computeExactVolume: true });

  assert.equal(defaultSummary.minClearanceMm, 0);
  assert.equal(exactSummary.minClearanceMm, 0);
  assert.ok(defaultSummary.closestPair?.interfering);
  assert.ok(exactSummary.closestPair?.interfering);
  assert.equal(defaultSummary.pairs.length, exactSummary.pairs.length);

  // Verify the disjoint pair b2–b3 (gap 15mm) matches identically in both modes.
  const dPair = defaultSummary.pairs.find(p => (p.idA === 'b2' && p.idB === 'b3') || (p.idA === 'b3' && p.idB === 'b2'));
  const ePair = exactSummary.pairs.find(p => (p.idA === 'b2' && p.idB === 'b3') || (p.idA === 'b3' && p.idB === 'b2'));
  assert.ok(dPair && ePair);
  assert.equal(dPair.interfering, false);
  assert.equal(ePair.interfering, false);
  assert.ok(Math.abs(dPair.minClearanceMm - 15) < 1e-3, `expected b2-b3 gap ~ 15, got ${dPair.minClearanceMm}`);
  assert.ok(Math.abs(ePair.minClearanceMm - 15) < 1e-3, `expected exact b2-b3 gap ~ 15, got ${ePair.minClearanceMm}`);
});

test('ASM (#4904): disjoint curved solids outside sagitta guard avoid false interference', () => {
  const cyl = api.createCylinderBrep(12, 20);
  const a = asm.createAssembly('clearance_perf_sagitta_guard')
    .addPart('left', cyl, { fixed: true, transform: { position: [0, 0, 0] } })
    .addPart('right', cyl, { transform: { position: [44, 0, 0] } }); // gap 20mm >> sagitta bound

  const solved = asm.solveAssembly(a);
  const summary = asm.measureMinClearance(solved, { segmentsPerQuarter: 8 });
  assert.equal(summary.closestPair?.interfering, false);
  assert.ok(
    Math.abs(summary.minClearanceMm - 20) < 0.2,
    `expected minClearanceMm ~ 20, got ${summary.minClearanceMm}`,
  );
});
