import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, outputOf } from '@barocss/cad';
import {
  buildFeaMeshConvergenceReport,
  buildThermalMeshConvergenceReport,
  computeRelativeDeltaPct,
  computeRichardsonExtrapolation,
  runFeaMeshConvergenceSweep,
  runThermalMeshConvergenceSweep,
} from '../src/index.ts';

test('computeRelativeDeltaPct & computeRichardsonExtrapolation recover exact order-p continuum limit and refuse non-monotone data', () => {
  assert.equal(computeRelativeDeltaPct(100, 100), 0);
  assert.equal(computeRelativeDeltaPct(0, 0), 0);
  assert.equal(computeRelativeDeltaPct(100, 110), round4((10 / 110) * 100));

  // Synthetic 2nd-order sequence f(h) = 250 - 4*h^2 at h = 4, 2, 1 (uniform r = 2)
  const r2 = computeRichardsonExtrapolation(4, 2, 1, 250 - 4 * 16, 250 - 4 * 4, 250 - 4 * 1);
  assert.equal(r2.monotone, true);
  assert.ok(r2.observedOrder !== null && Math.abs(r2.observedOrder - 2.0) < 1e-3, `expected p≈2, got ${r2.observedOrder}`);
  assert.ok(r2.extrapolatedValue !== null && Math.abs(r2.extrapolatedValue - 250) < 1e-3, `expected f_ext≈250, got ${r2.extrapolatedValue}`);
  assert.ok(r2.gciFinePct !== null && r2.gciFinePct > 0);

  // Non-uniform refinement h = 5, 3.5, 2.45 (r = 1/0.7) for f(h) = 120 + 2*h^1.5
  const f = (h) => 120 + 2 * h ** 1.5;
  const rNonUniform = computeRichardsonExtrapolation(5, 3.5, 2.45, f(5), f(3.5), f(2.45));
  assert.equal(rNonUniform.monotone, true);
  assert.ok(rNonUniform.observedOrder !== null && Math.abs(rNonUniform.observedOrder - 1.5) < 1e-2);
  assert.ok(rNonUniform.extrapolatedValue !== null && Math.abs(rNonUniform.extrapolatedValue - 120) < 0.05);

  // Oscillatory sequence must NOT fabricate an extrapolation
  const osc = computeRichardsonExtrapolation(4, 2, 1, 100, 115, 108);
  assert.equal(osc.monotone, false);
  assert.equal(osc.observedOrder, null);
  assert.equal(osc.extrapolatedValue, null);
  assert.equal(osc.gciFinePct, null);

  // Non-uniform spacing with targetRatio <= ln(r12)/ln(r23) has no positive order p -> must refuse cleanly
  // r12 = 16/10 = 1.6, r23 = 10/7 = 1.4286 => minAsymptoticRatio = ln(1.6)/ln(1.4286) = 1.318
  // With e12 = 1.1, e23 = 1.0 => targetRatio = 1.1 < 1.318
  const nonAsymp = computeRichardsonExtrapolation(16, 10, 7, 100, 101.1, 102.1);
  assert.equal(nonAsymp.monotone, false);
  assert.equal(nonAsymp.observedOrder, null);
  assert.equal(nonAsymp.extrapolatedValue, null);
});

function round4(n) {
  return Math.round(n * 1e4) / 1e4;
}

test('FEA mesh convergence sweep: uniform axial bar converges cleanly while coarse notched/holed stress-concentration bracket flags unconverged', () => {
  // 1. Uniform rectangular bar under pure axial tension along +X (constant stress field sigma = F / A)
  const barSnap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [36, 12] },
      { id: 'bar', kind: 'extrude', sketch: 'sk', height: 12 },
    ],
  });
  const barBrep = outputOf(barSnap, 'bar').brep;
  assert.ok(barBrep, 'expected evaluated bar B-Rep');

  const uniformReport = runFeaMeshConvergenceSweep({
    brep: barBrep,
    material: 'aluminum-6061',
    baselineVoxelSizeMM: 6,
    fixedFaceNormal: [-1, 0, 0],
    fixedPlaneOriginOf: (b) => [b[0][0], 0.5 * (b[0][1] + b[1][1]), 0.5 * (b[0][2] + b[1][2])],
    loadFaceNormal: [1, 0, 0],
    loadPlaneOriginOf: (b) => [b[1][0], 0.5 * (b[0][1] + b[1][1]), 0.5 * (b[0][2] + b[1][2])],
    loadForceN: [1000, 0, 0],
    convergenceThresholdPct: 5,
    refinementFactor: 0.67,
    levels: 3,
  });

  assert.equal(uniformReport.levels.length, 3);
  assert.ok(uniformReport.levels[1].elementCount > uniformReport.levels[0].elementCount);
  assert.ok(uniformReport.levels[2].elementCount > uniformReport.levels[1].elementCount);
  assert.equal(uniformReport.meshConverged, true, `expected uniform bar to converge, got: ${JSON.stringify(uniformReport)}`);
  assert.equal(uniformReport.status, 'converged');
  assert.equal(uniformReport.warnings.length, 0);
  assert.equal(uniformReport.recommendedVoxelSizeMM, null);
  assert.ok(uniformReport.maxDeltaPct <= 5);
  assert.ok(uniformReport.richardson !== undefined);

  // 2. Stress-concentration plate with central through-hole under cantilever bending at coarse voxel resolution
  const holedSnap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk_plate', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 20] },
      { id: 'plate', kind: 'extrude', sketch: 'sk_plate', height: 12 },
      { id: 'sk_hole', kind: 'sketch', profile: 'circle', center: [24, 10], radius: 5 },
      { id: 'hole_cyl', kind: 'extrude', sketch: 'sk_hole', height: 12 },
      { id: 'bracket', kind: 'difference', target: 'plate', tool: 'hole_cyl' },
    ],
  });
  const holeBrep = outputOf(holedSnap, 'bracket').brep;
  assert.ok(holeBrep, 'expected evaluated holed bracket B-Rep');

  const holedReport = runFeaMeshConvergenceSweep({
    brep: holeBrep,
    material: 'aluminum-6061',
    baselineVoxelSizeMM: 6,
    fixedFaceNormal: [-1, 0, 0],
    fixedPlaneOriginOf: (b) => [b[0][0], 0.5 * (b[0][1] + b[1][1]), 0.5 * (b[0][2] + b[1][2])],
    loadFaceNormal: [1, 0, 0],
    loadPlaneOriginOf: (b) => [b[1][0], 0.5 * (b[0][1] + b[1][1]), 0.5 * (b[0][2] + b[1][2])],
    loadForceN: [0, 0, -200],
    convergenceThresholdPct: 5,
    refinementFactor: 0.65,
    levels: 2,
  });

  assert.equal(holedReport.levels.length, 2);
  assert.equal(holedReport.meshConverged, false, `expected coarse holed bracket to flag unconverged, got: ${JSON.stringify(holedReport)}`);
  assert.equal(holedReport.status, 'unconverged');
  assert.ok(holedReport.maxDeltaPct > 5);
  assert.ok(holedReport.warnings.length >= 1);
  assert.ok(holedReport.recommendedVoxelSizeMM !== null && holedReport.recommendedVoxelSizeMM < holedReport.levels[1].voxelSizeMM);
});

test('Thermal mesh convergence sweep supports 2-level, 3-level Richardson extrapolation, and near-cap coarsening schedule', () => {
  const boundsMM = [[0, 0, 0], [50, 20, 10]];
  const boundaries = {
    minX: { kind: 'fixed-temp', tempC: 25 },
    maxX: { kind: 'heat-flux', fluxWPerM2: 5000 },
  };

  // 1D steady conduction with well-resolved grid [12, 8, 8] -> [17, 11, 11] -> [24, 16, 16] converges cleanly across 3 levels
  const steady3 = runThermalMeshConvergenceSweep({
    boundsMM,
    material: 'aluminum-6061',
    baselineResolution: [12, 8, 8],
    boundaries,
    mode: 'steady',
    convergenceThresholdPct: 5,
    refinementFactor: 1.4,
    levels: 3,
  });
  assert.equal(steady3.levels.length, 3);
  assert.equal(steady3.meshConverged, true);
  assert.equal(steady3.status, 'converged');
  assert.equal(steady3.warnings.length, 0);
  assert.ok(steady3.richardson !== undefined);

  // Near-cap baseline [32, 32, 32] still produces strictly distinct levels (never compares identical grids!)
  const nearCap = runThermalMeshConvergenceSweep({
    boundsMM,
    material: 'aluminum-6061',
    baselineResolution: [32, 32, 32],
    boundaries,
    mode: 'steady',
    levels: 2,
  });
  assert.equal(nearCap.levels.length, 2);
  assert.ok(nearCap.levels[1].cellCount > nearCap.levels[0].cellCount);

  // Solver non-convergence flags solver_unconverged cleanly
  const badFea = buildFeaMeshConvergenceReport([
    {
      level: 0, voxelSizeMM: 5, elementCount: 10, nodeCount: 24, dofCount: 72,
      converged: true, iterations: 10, relativeResidual: 1e-8,
      maxVonMisesMPa: 50, minSafetyFactor: 5.5, maxDisplacementMM: 0.1, strainEnergyNMM: 1,
    },
    {
      level: 1, voxelSizeMM: 3.5, elementCount: 30, nodeCount: 64, dofCount: 192,
      converged: false, iterations: 1000, relativeResidual: 0.2,
      maxVonMisesMPa: 50.5, minSafetyFactor: 5.45, maxDisplacementMM: 0.101, strainEnergyNMM: 1.01,
    },
  ]);
  assert.equal(badFea.meshConverged, false);
  assert.equal(badFea.status, 'solver_unconverged');
  assert.ok(badFea.warnings.length >= 1);

  const badThermal = buildThermalMeshConvergenceReport([
    {
      level: 0, resolution: [4, 4, 4], cellCount: 64, converged: true, iterations: 20, maxResidualC: 1e-6,
      minTempC: 25, maxTempC: 60, meanTempC: 42, deltaTempC: 35, maxHeatFluxWPerM2: 5000,
    },
    {
      level: 1, resolution: [6, 6, 6], cellCount: 216, converged: true, iterations: 40, maxResidualC: 1e-6,
      minTempC: 25, maxTempC: 72, meanTempC: 48, deltaTempC: 47, maxHeatFluxWPerM2: 5100,
    },
  ]);
  assert.equal(badThermal.meshConverged, false);
  assert.equal(badThermal.status, 'unconverged');
  assert.ok(badThermal.maxTempDeltaPct > 5);
  assert.ok(badThermal.recommendedResolution !== null && badThermal.recommendedResolution[0] > 6 && badThermal.recommendedResolution[0] <= 32);

  // Unconverged thermal at [32, 32, 32] hard cap must NOT recommend > 32 (returns null with cap warning)
  const capThermal = buildThermalMeshConvergenceReport([
    {
      level: 0, resolution: [21, 21, 21], cellCount: 9261, converged: true, iterations: 20, maxResidualC: 1e-6,
      minTempC: 25, maxTempC: 60, meanTempC: 42, deltaTempC: 35, maxHeatFluxWPerM2: 5000,
    },
    {
      level: 1, resolution: [32, 32, 32], cellCount: 32768, converged: true, iterations: 40, maxResidualC: 1e-6,
      minTempC: 25, maxTempC: 72, meanTempC: 48, deltaTempC: 47, maxHeatFluxWPerM2: 5100,
    },
  ], { baselineIsFinest: true });
  assert.equal(capThermal.meshConverged, false);
  assert.equal(capThermal.recommendedResolution, null);
  assert.ok(capThermal.warnings.length >= 1);

  // 3-level FEA baseline-drift guard: coarse baseline differs 50% from finest even though finest pair agrees (2%) -> MUST flag unconverged!
  const baselineDrifted = buildFeaMeshConvergenceReport([
    {
      level: 0, voxelSizeMM: 6, elementCount: 20, nodeCount: 48, dofCount: 144,
      converged: true, iterations: 15, relativeResidual: 1e-8,
      maxVonMisesMPa: 10, minSafetyFactor: 27.6, maxDisplacementMM: 0.05, strainEnergyNMM: 0.5,
    },
    {
      level: 1, voxelSizeMM: 4, elementCount: 70, nodeCount: 140, dofCount: 420,
      converged: true, iterations: 25, relativeResidual: 1e-8,
      maxVonMisesMPa: 20, minSafetyFactor: 13.8, maxDisplacementMM: 0.1, strainEnergyNMM: 1.0,
    },
    {
      level: 2, voxelSizeMM: 2.67, elementCount: 240, nodeCount: 420, dofCount: 1260,
      converged: true, iterations: 40, relativeResidual: 1e-8,
      maxVonMisesMPa: 20.4, minSafetyFactor: 13.53, maxDisplacementMM: 0.102, strainEnergyNMM: 1.02,
    },
  ]);
  assert.equal(baselineDrifted.meshConverged, false);
  assert.equal(baselineDrifted.status, 'unconverged');
  assert.equal(baselineDrifted.recommendedVoxelSizeMM, 2.67);
  assert.ok(baselineDrifted.warnings.length >= 1);
});
