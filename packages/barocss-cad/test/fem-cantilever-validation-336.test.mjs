import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FEM_CANTILEVER_BENCHMARK_SPEC,
  FEM_CANTILEVER_GRIDS,
  buildCantileverReferenceMesh,
  computeCantileverAnalyticSummary,
  runFemCantileverValidationSuite,
  solveCantileverFem,
  verifyCantileverReferenceBySimpson,
} from '../dist/index.js';

test('#336 FEM-00: independent Euler-Bernoulli reference, Simpson quadrature & 3 frozen refinement meshes', () => {
  const analytic = computeCantileverAnalyticSummary(FEM_CANTILEVER_BENCHMARK_SPEC);
  assert.ok(Math.abs(analytic.secondMomentIzM4 - 1.6666666666666667e-9) < 1e-22);
  assert.ok(Math.abs(analytic.tipDisplacementEB_M - (-0.0016)) < 1e-15);
  assert.ok(Math.abs(analytic.tipRotationEB_Rad - (-0.012)) < 1e-15);
  assert.ok(Math.abs(analytic.rootTopFibreStress_Pa - 600) < 1e-10);
  assert.ok(Math.abs(analytic.midspanTopFibreStress_Pa - 300) < 1e-10);
  assert.ok(Math.abs(analytic.bendingEnergyEB_J - 8e-7) < 1e-20);
  assert.ok(Math.abs(analytic.clampReactionFy_N - 0.001) < 1e-15);
  assert.ok(Math.abs(analytic.clampReactionMz_Nm - 0.0002) < 1e-15);
  assert.ok(Math.abs(analytic.timoshenkoShearDelta_M - (-3.12e-6)) < 1e-12);
  assert.equal(analytic.smallDeflectionWithinBounds, true);

  for (const key of ['8x1x2', '16x2x4', '32x4x8']) {
    const spec = FEM_CANTILEVER_GRIDS[key];
    const mesh = buildCantileverReferenceMesh(key);
    assert.equal(mesh.vertexCount, spec.expectedVertices);
    assert.equal(mesh.hexCount, spec.expectedHexes);
    assert.equal(mesh.tetCount, spec.expectedTets);
    assert.equal(mesh.boundaryTriangleCount, spec.expectedBoundaryTriangles);
    assert.ok(mesh.minTetVolumeM3 > 0);
    assert.ok(Math.abs(mesh.totalTetVolumeM3 - 4e-5) / 4e-5 <= 1e-10);
    assert.ok(Math.abs(mesh.boundaryAreaM2 - 0.0124) / 0.0124 <= 1e-10);
    assert.equal(mesh.internalFacesPaired, true);
    assert.equal(mesh.outwardBoundaryVerified, true);

    // Deterministic repeat bytes / fingerprint check
    const meshRepeat = buildCantileverReferenceMesh(key);
    assert.equal(mesh.rowFingerprint, meshRepeat.rowFingerprint);
  }

  const fineMesh = buildCantileverReferenceMesh('32x4x8');
  const quad = verifyCantileverReferenceBySimpson(fineMesh);
  assert.equal(quad.passed, true, `Simpson quadrature audit failed: ${JSON.stringify(quad)}`);
});

test('#336 FEM-00: 3D solid solver refinement, shear-locking comparison (Tet4 vs H8-Q1 vs H8-QM6), patch tests & GO/NO-GO decision', () => {
  const report = runFemCantileverValidationSuite();

  // Print concise physics table for audit trail
  for (const r of report.runs) {
    console.log(
      `[FEM-00] ${r.formulation.padEnd(8)} ${r.grid.padEnd(6)} | tip=${r.tipDisplacementY_MM.toFixed(4)} mm (err=${(r.tipErrorVsEBRatio * 100).toFixed(2)}%, timo=${(r.tipErrorVsTimoshenkoRatio * 100).toFixed(2)}%) | res=${r.equilibriumResidual.toExponential(1)} | midSig=${r.midspanTopFibreStressPa.toFixed(1)} Pa | midMzErr=${(r.midspanMomentRelError * 100).toFixed(2)}% | ${r.solveTimeMs} ms | ${r.qualified ? 'PASS' : 'FAIL'}`,
    );
  }

  // Exact double-precision global equilibrium across ALL 9 runs (all formulations & refinements)
  for (const r of report.runs) {
    assert.ok(r.equilibriumResidual <= 1e-7, `${r.formulation}/${r.grid} equilibrium residual ${r.equilibriumResidual}`);
    assert.ok(r.forceBalanceRelError <= 1e-7, `${r.formulation}/${r.grid} force balance ${r.forceBalanceRelError}`);
    assert.ok(r.momentBalanceRelError <= 1e-7, `${r.formulation}/${r.grid} moment balance ${r.momentBalanceRelError}`);
    assert.ok(r.solveTimeMs <= 250, `${r.formulation}/${r.grid} exceeded 250 ms budget: ${r.solveTimeMs} ms`);
  }

  // Locking-free H8-QM6 achieves <=5% tip error across all 3 grids and accurate midspan section bending stress/moment
  const qm6Runs = report.runs.filter(r => r.formulation === 'hex8-qm6');
  assert.equal(qm6Runs.length, 3);
  for (const r of qm6Runs) {
    assert.equal(r.qualified, true, `H8-QM6 ${r.grid} failed: tipErr=${r.tipErrorVsEBRatio}`);
    assert.ok(r.tipErrorVsEBRatio <= 0.05);
    assert.ok(r.midspanMomentRelError <= 0.05, `H8-QM6 ${r.grid} midspan moment err=${r.midspanMomentRelError}`);
    assert.ok(r.midspanStressRelErrorVsEB <= 0.08, `H8-QM6 ${r.grid} midspan stress err=${r.midspanStressRelErrorVsEB}`);
  }

  // Shear locking proof: Tet4 fails <=5% tip gate on all 3 grids (NO-GO); H8-Q1 locks on coarse 8x1x2
  const tet4Decision = report.decisions.find(d => d.formulation === 'tet4');
  const q1Decision = report.decisions.find(d => d.formulation === 'hex8-q1');
  const qm6Decision = report.decisions.find(d => d.formulation === 'hex8-qm6');
  assert.equal(tet4Decision?.decision, 'NO-GO');
  assert.ok((tet4Decision?.fineTipErrPct ?? 0) > 5);
  assert.ok((q1Decision?.coarseTipErrPct ?? 0) > 20, `Expected H8-Q1 coarse locking >20%, got ${q1Decision?.coarseTipErrPct}%`);
  assert.equal(qm6Decision?.decision, 'GO');

  // 3D patch tests (rigid-body, constant axial strain, pure bending) & 6 refusal controls
  assert.equal(report.patchTests.allPassed, true, `Patch tests failed: ${JSON.stringify(report.patchTests)}`);
  assert.equal(report.negativeControls.length, 6);
  assert.equal(report.negativeControls.every(c => c.rejected), true);
  assert.equal(report.recommendedProfile, 'hex8-qm6');
  assert.equal(report.qualified, true);

  // Verify scaling linearity: doubling E halves tip deflection to machine precision
  const halfStiff = solveCantileverFem('hex8-qm6', '8x1x2', {
    customMaterial: { youngsModulusMPa: 2.0, poissonsRatio: 0.3 },
  });
  const base = qm6Runs.find(r => r.grid === '8x1x2');
  assert.ok(Math.abs(halfStiff.tipDisplacementY_M * 2 - base.tipDisplacementY_M) / Math.abs(base.tipDisplacementY_M) < 1e-9);
});
