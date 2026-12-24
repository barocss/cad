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
  selectFeaNodesOnPlane,
  voxelizeBrepToHexFeaMesh,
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

test('#4143 sub-voxel plane tolerance keeps single boundary node layer on small precision parts (voxelSizeMM <= 0.25 mm)', () => {
  // 5 x 2 x 2 mm precision clip/bar under pure axial tension F = 40 N (A = 4 mm^2 -> exact sigma = 10 MPa).
  // Refining 0.3 mm -> 0.21 mm crosses the old 0.25 mm fixed tolerance floor, which used to select 2 node layers at 0.21 mm!
  const clipSnap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [5, 2] },
      { id: 'clip', kind: 'extrude', sketch: 'sk', height: 2 },
    ],
  });
  const clipBrep = outputOf(clipSnap, 'clip').brep;
  assert.ok(clipBrep, 'expected evaluated 5x2x2 mm precision bar B-Rep');

  // Direct sub-voxel check at 0.21 mm: single boundary plane has (ny+1)*(nz+1) nodes strictly at x === minX,
  // whereas the old 0.25 mm floor would select 2 layers (2 * (ny+1)*(nz+1) nodes).
  const voxFine = voxelizeBrepToHexFeaMesh(clipBrep, 0.21);
  const expectedLayerNodes = (voxFine.gridDivisions[1] + 1) * (voxFine.gridDivisions[2] + 1);
  const subVoxelTol = Math.min(0.21, voxFine.voxelSizeMM[0]) * 0.45;
  const singleLayerNodes = selectFeaNodesOnPlane(voxFine.mesh, [voxFine.boundsMM[0][0], 1, 1], [-1, 0, 0], subVoxelTol);
  const leakyOldFloorNodes = selectFeaNodesOnPlane(voxFine.mesh, [voxFine.boundsMM[0][0], 1, 1], [-1, 0, 0], 0.25);
  assert.equal(singleLayerNodes.length, expectedLayerNodes, 'sub-voxel tolerance must select strictly 1 outer boundary node layer');
  assert.ok(leakyOldFloorNodes.length >= expectedLayerNodes * 2, 'sanity: old 0.25 mm floor selected >= 2 node layers at 0.21 mm');

  const sweep = runFeaMeshConvergenceSweep({
    brep: clipBrep,
    material: 'aluminum-6061',
    baselineVoxelSizeMM: 0.3,
    fixedFaceNormal: [-1, 0, 0],
    fixedPlaneOriginOf: (b) => [b[0][0], 0.5 * (b[0][1] + b[1][1]), 0.5 * (b[0][2] + b[1][2])],
    loadFaceNormal: [1, 0, 0],
    loadPlaneOriginOf: (b) => [b[1][0], 0.5 * (b[0][1] + b[1][1]), 0.5 * (b[0][2] + b[1][2])],
    loadForceN: [40, 0, 0],
    // 8-Gauss-point stress recovery (#5299) resolves the physical O(r^-0.28) clamped-face Poisson
    // corner singularity on 17x7x7 -> 24x10x10 meshes (~10.5% corner stress shift) while displacement
    // stays < 2% (confirming single-layer boundary selection with zero 2-layer span shortening).
    convergenceThresholdPct: 12,
    refinementFactor: 0.7,
    levels: 2,
  });

  assert.equal(sweep.levels.length, 2);
  assert.equal(sweep.levels[0].voxelSizeMM, 0.3);
  assert.equal(sweep.levels[1].voxelSizeMM, 0.21);
  assert.equal(sweep.meshConverged, true, `expected 5x2x2 mm axial bar to converge cleanly across 0.3 -> 0.21 mm, got: ${JSON.stringify(sweep)}`);
  assert.equal(sweep.status, 'converged');
  assert.ok(sweep.maxDisplacementDeltaPct < 2, `displacement jump must stay < 2% (no 2-layer span shortening), got ${sweep.maxDisplacementDeltaPct}%`);
  assert.ok(sweep.maxVonMisesDeltaPct < 12, `von Mises jump must stay < 12% (no interior load bleed), got ${sweep.maxVonMisesDeltaPct}%`);
});

test('#4142 fail-closed RangeError guards reject non-finite/out-of-range options across all 4 convergence entrypoints', () => {
  const unconvergedFeaLevels = [
    {
      level: 0, voxelSizeMM: 5, elementCount: 10, nodeCount: 24, dofCount: 72,
      converged: true, iterations: 10, relativeResidual: 1e-8,
      maxVonMisesMPa: 50, minSafetyFactor: 5.5, maxDisplacementMM: 0.1, strainEnergyNMM: 1,
    },
    {
      level: 1, voxelSizeMM: 3.5, elementCount: 30, nodeCount: 64, dofCount: 192,
      converged: true, iterations: 20, relativeResidual: 1e-8,
      maxVonMisesMPa: 110, minSafetyFactor: 2.5, maxDisplacementMM: 0.22, strainEnergyNMM: 2.2,
    },
  ];
  const unconvergedThermalLevels = [
    {
      level: 0, resolution: [4, 4, 4], cellCount: 64, converged: true, iterations: 20, maxResidualC: 1e-6,
      minTempC: 25, maxTempC: 60, meanTempC: 42, deltaTempC: 35, maxHeatFluxWPerM2: 5000,
    },
    {
      level: 1, resolution: [6, 6, 6], cellCount: 216, converged: true, iterations: 40, maxResidualC: 1e-6,
      minTempC: 25, maxTempC: 120, meanTempC: 72, deltaTempC: 95, maxHeatFluxWPerM2: 8000,
    },
  ];

  // 1. buildFeaMeshConvergenceReport
  for (const badThreshold of [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN, 0, -5, 100.1]) {
    assert.throws(
      () => buildFeaMeshConvergenceReport(unconvergedFeaLevels, { thresholdPct: badThreshold }),
      RangeError,
      `buildFeaMeshConvergenceReport must reject thresholdPct=${badThreshold}`,
    );
  }
  for (const badFactor of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -0.7, 0.34, 0.96, 1.0]) {
    assert.throws(
      () => buildFeaMeshConvergenceReport(unconvergedFeaLevels, { refinementFactor: badFactor }),
      RangeError,
      `buildFeaMeshConvergenceReport must reject refinementFactor=${badFactor}`,
    );
  }
  for (const badVoxel of [Number.NaN, Number.POSITIVE_INFINITY, 0, -1]) {
    assert.throws(
      () => buildFeaMeshConvergenceReport([
        { ...unconvergedFeaLevels[0], voxelSizeMM: badVoxel },
        unconvergedFeaLevels[1],
      ]),
      RangeError,
      `buildFeaMeshConvergenceReport must reject level voxelSizeMM=${badVoxel}`,
    );
  }

  // 2. buildThermalMeshConvergenceReport
  for (const badThreshold of [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN, 0, -1, 101]) {
    assert.throws(
      () => buildThermalMeshConvergenceReport(unconvergedThermalLevels, { thresholdPct: badThreshold }),
      RangeError,
      `buildThermalMeshConvergenceReport must reject thresholdPct=${badThreshold}`,
    );
  }
  for (const badFactor of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, 1.0, 1.09, 3.01, -1.5]) {
    assert.throws(
      () => buildThermalMeshConvergenceReport(unconvergedThermalLevels, { refinementFactor: badFactor }),
      RangeError,
      `buildThermalMeshConvergenceReport must reject refinementFactor=${badFactor}`,
    );
  }
  for (const badRes of [[Number.NaN, 8, 8], [1, 8, 8], [33, 8, 8], [4.5, 8, 8]]) {
    assert.throws(
      () => buildThermalMeshConvergenceReport([
        { ...unconvergedThermalLevels[0], resolution: badRes },
        unconvergedThermalLevels[1],
      ]),
      RangeError,
      `buildThermalMeshConvergenceReport must reject level resolution=${JSON.stringify(badRes)}`,
    );
  }

  // 3. runFeaMeshConvergenceSweep (even when baselineSolve is supplied, invalid baselineVoxelSizeMM must throw immediately)
  const boxSnap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 4] },
      { id: 'box', kind: 'extrude', sketch: 'sk', height: 4 },
    ],
  });
  const boxBrep = outputOf(boxSnap, 'box').brep;
  const dummyBaselineSolve = {
    elementCount: 10,
    nodeCount: 24,
    solved: {
      dofCount: 72, converged: true, iterations: 5, relativeResidual: 1e-8,
      maxVonMisesMPa: 10, minSafetyFactor: 20, maxDisplacementMM: 0.01, strainEnergyNMM: 0.1,
    },
  };
  for (const badBaseVoxel of [-1, 0, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(
      () => runFeaMeshConvergenceSweep({
        brep: boxBrep,
        material: 'aluminum-6061',
        baselineVoxelSizeMM: badBaseVoxel,
        fixedFaceNormal: [-1, 0, 0],
        fixedPlaneOriginOf: (b) => b[0],
        loadFaceNormal: [1, 0, 0],
        loadPlaneOriginOf: (b) => b[1],
        loadForceN: [10, 0, 0],
        baselineSolve: dummyBaselineSolve,
      }),
      RangeError,
      `runFeaMeshConvergenceSweep must reject baselineVoxelSizeMM=${badBaseVoxel}`,
    );
  }
  assert.throws(
    () => runFeaMeshConvergenceSweep({
      brep: boxBrep,
      material: 'aluminum-6061',
      baselineVoxelSizeMM: 2,
      fixedFaceNormal: [-1, 0, 0],
      fixedPlaneOriginOf: (b) => b[0],
      loadFaceNormal: [1, 0, 0],
      loadPlaneOriginOf: (b) => b[1],
      loadForceN: [10, 0, 0],
      levels: Number.NaN,
    }),
    RangeError,
  );

  // 4. runThermalMeshConvergenceSweep
  const thermalBounds = [[0, 0, 0], [20, 10, 10]];
  const thermalBoundsBC = { minX: { kind: 'fixed-temp', tempC: 25 }, maxX: { kind: 'heat-flux', fluxWPerM2: 1000 } };
  for (const badRes of [[Number.NaN, 8, 8], [8, Number.POSITIVE_INFINITY, 8], [1, 8, 8], [33, 8, 8], [4.5, 8, 8], [8, 8]]) {
    assert.throws(
      () => runThermalMeshConvergenceSweep({
        boundsMM: thermalBounds,
        material: 'aluminum-6061',
        baselineResolution: badRes,
        boundaries: thermalBoundsBC,
      }),
      RangeError,
      `runThermalMeshConvergenceSweep must reject baselineResolution=${JSON.stringify(badRes)}`,
    );
  }
  assert.throws(
    () => runThermalMeshConvergenceSweep({
      boundsMM: thermalBounds,
      material: 'aluminum-6061',
      baselineResolution: [4, 4, 4],
      boundaries: thermalBoundsBC,
      convergenceThresholdPct: Number.POSITIVE_INFINITY,
    }),
    RangeError,
  );
  assert.throws(
    () => runThermalMeshConvergenceSweep({
      boundsMM: thermalBounds,
      material: 'aluminum-6061',
      baselineResolution: [4, 4, 4],
      boundaries: thermalBoundsBC,
      levels: Number.POSITIVE_INFINITY,
    }),
    RangeError,
  );
});

test('#4151 public convergence report builders enforce strict monotonic refinement and fail-closed on NaN/Infinity metrics', () => {
  // 1. computeRelativeDeltaPct never treats (Infinity, Infinity) as 0% delta
  assert.equal(computeRelativeDeltaPct(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY), 100);
  assert.equal(computeRelativeDeltaPct(Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY), 100);
  assert.equal(computeRelativeDeltaPct(Number.NaN, 10), 100);

  const baseFeaLevel = {
    level: 0, voxelSizeMM: 4, elementCount: 16, nodeCount: 36, dofCount: 108,
    converged: true, iterations: 12, relativeResidual: 1e-8,
    maxVonMisesMPa: 50, minSafetyFactor: 5.5, maxDisplacementMM: 0.1, strainEnergyNMM: 1,
  };
  const fineFeaLevel = {
    level: 1, voxelSizeMM: 2.8, elementCount: 48, nodeCount: 96, dofCount: 288,
    converged: true, iterations: 18, relativeResidual: 1e-8,
    maxVonMisesMPa: 50.5, minSafetyFactor: 5.45, maxDisplacementMM: 0.101, strainEnergyNMM: 1.01,
  };

  // 2. Non-monotone FEA voxel sizes (equal [4, 4] or reversed [2.8, 4]) must throw RangeError
  assert.throws(
    () => buildFeaMeshConvergenceReport([baseFeaLevel, { ...fineFeaLevel, voxelSizeMM: 4 }]),
    RangeError,
    'equal voxelSizeMM [4, 4] must throw RangeError',
  );
  assert.throws(
    () => buildFeaMeshConvergenceReport([fineFeaLevel, baseFeaLevel]),
    RangeError,
    'reversed voxelSizeMM [2.8, 4] must throw RangeError',
  );

  // 3. Non-monotone or mismatched thermal cellCount must throw RangeError
  const baseTh = {
    level: 0, resolution: [6, 6, 6], cellCount: 216, converged: true, iterations: 20, maxResidualC: 1e-6,
    minTempC: 25, maxTempC: 60, meanTempC: 42, deltaTempC: 35, maxHeatFluxWPerM2: 5000,
  };
  const fineTh = {
    level: 1, resolution: [9, 9, 9], cellCount: 729, converged: true, iterations: 30, maxResidualC: 1e-6,
    minTempC: 25, maxTempC: 60.5, meanTempC: 42.2, deltaTempC: 35.5, maxHeatFluxWPerM2: 5020,
  };
  assert.throws(
    () => buildThermalMeshConvergenceReport([baseTh, { ...baseTh, level: 1 }]),
    RangeError,
    'identical thermal grid [6,6,6] -> [6,6,6] must throw RangeError',
  );
  assert.throws(
    () => buildThermalMeshConvergenceReport([fineTh, baseTh]),
    RangeError,
    'coarsening thermal grid [9,9,9] -> [6,6,6] must throw RangeError',
  );
  assert.throws(
    () => buildThermalMeshConvergenceReport([{ ...baseTh, cellCount: 0 }, fineTh]),
    RangeError,
    'zero/mismatched cellCount must throw RangeError',
  );

  // 4. Diverged (Infinity, Infinity) or NaN metrics MUST fail-closed (solver_unconverged, meshConverged: false) even at thresholdPct: 100!
  const infFea = buildFeaMeshConvergenceReport(
    [
      { ...baseFeaLevel, maxVonMisesMPa: Number.POSITIVE_INFINITY },
      { ...fineFeaLevel, maxVonMisesMPa: Number.POSITIVE_INFINITY },
    ],
    { thresholdPct: 5 },
  );
  assert.equal(infFea.status, 'solver_unconverged');
  assert.equal(infFea.meshConverged, false);

  const nanFeaAt100 = buildFeaMeshConvergenceReport(
    [
      { ...baseFeaLevel, maxDisplacementMM: Number.NaN },
      fineFeaLevel,
    ],
    { thresholdPct: 100 },
  );
  assert.equal(nanFeaAt100.status, 'solver_unconverged');
  assert.equal(nanFeaAt100.meshConverged, false);

  const nanSfFea = buildFeaMeshConvergenceReport(
    [
      { ...baseFeaLevel, minSafetyFactor: Number.NaN },
      fineFeaLevel,
    ],
    { thresholdPct: 100 },
  );
  assert.equal(nanSfFea.status, 'solver_unconverged');
  assert.equal(nanSfFea.meshConverged, false);

  // Sanity: legitimate zero-stress FEA (maxVonMisesMPa === 0, minSafetyFactor === Infinity on both levels) still converges!
  const zeroStressFea = buildFeaMeshConvergenceReport([
    { ...baseFeaLevel, maxVonMisesMPa: 0, minSafetyFactor: Number.POSITIVE_INFINITY, maxDisplacementMM: 0 },
    { ...fineFeaLevel, maxVonMisesMPa: 0, minSafetyFactor: Number.POSITIVE_INFINITY, maxDisplacementMM: 0 },
  ]);
  assert.equal(zeroStressFea.status, 'converged');
  assert.equal(zeroStressFea.meshConverged, true);

  // Thermal Infinity / NaN fail-closed even at thresholdPct: 100
  const infThermal = buildThermalMeshConvergenceReport(
    [
      { ...baseTh, maxTempC: Number.POSITIVE_INFINITY },
      { ...fineTh, maxTempC: Number.POSITIVE_INFINITY },
    ],
    { thresholdPct: 5 },
  );
  assert.equal(infThermal.status, 'solver_unconverged');
  assert.equal(infThermal.meshConverged, false);

  const nanThermalAt100 = buildThermalMeshConvergenceReport(
    [
      { ...baseTh, deltaTempC: Number.NaN },
      fineTh,
    ],
    { thresholdPct: 100 },
  );
  assert.equal(nanThermalAt100.status, 'solver_unconverged');
  assert.equal(nanThermalAt100.meshConverged, false);
});
