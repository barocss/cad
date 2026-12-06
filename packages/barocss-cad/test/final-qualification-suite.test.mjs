import test from 'node:test';
import assert from 'node:assert/strict';
import {
  previewDrawingBreakInterval,
  organizeHistoryDisplayGroups,
  computeClosedCurveSignature,
  searchSimilarClosedCurves,
  auditStepNamedCsysRoundTrip,
  evaluateLocalVlmReviewContract,
  measurePreviewBoundsScaling,
  qualifyNurbsSurfaceJoining,
  roundTripAp242ModelPmi,
  qualifyPerFaceMixedShellOffset,
  classifyMultiResultBooleanOutput,
  admitDirectManipulationTarget,
  verifyMultiAgentWebMcpDelivery,
  evaluateVariablePitchSmoothScrew,
  validateFemSolidRequirements,
  queryAcceptedGeometryPointAndTangent,
  benchmarkKernelLargeModelThroughput,
  certifyCurvedArrangementTolerance,
} from '../dist/index.js';

test('#783 #764 #215 #205 #318 Studio, Drawing, Similarity, STEP CSYS & Local VLM contracts', () => {
  const brk = previewDrawingBreakInterval(20, 120, [
    { id: 'hole_1', kind: 'hole', minCoordMM: 30, maxCoordMM: 38 },
  ], 2);
  assert.equal(brk.valid, true);
  assert.equal(brk.safeStartMM, 40);
  assert.equal(brk.safeEndMM, 120);

  const hist = organizeHistoryDisplayGroups(20, [
    { id: 'g1', name: 'Base Housing', startIndex: 0, endIndex: 9, collapsed: true },
    { id: 'g2', name: 'Mounting Bosses', startIndex: 10, endIndex: 19, collapsed: false },
  ]);
  assert.equal(hist.orderPreserved, true);

  const sq1 = computeClosedCurveSignature('c1', 'r1', [[0, 0], [10, 0], [10, 10], [0, 10]]);
  const sq2 = computeClosedCurveSignature('c2', 'r2', [[5, 5], [25, 5], [25, 25], [5, 25]]);
  const matches = searchSimilarClosedCurves(sq1, [sq2], 0.95);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].sizeRatio, 2);

  const csys = auditStepNamedCsysRoundTrip(
    [{ name: 'CSYS_MOUNT', originMM: [10, 20, 30], zAxis: [0, 0, 1], xAxis: [1, 0, 0] }],
    [{ name: 'CSYS_MOUNT', originMM: [10, 20, 30], zAxis: [0, 0, 1], xAxis: [1, 0, 0] }],
  );
  assert.equal(csys.lossless, true);

  const vlmOk = evaluateLocalVlmReviewContract({ available: true, measuredLatencyMs: 800, findings: ['Check fillet'] });
  assert.equal(vlmOk.backend, 'mlx-vlm');
  const vlmFb = evaluateLocalVlmReviewContract({ available: false });
  assert.equal(vlmFb.deterministicFallbackUsed, true);
});

test('#853 #838 #806 #800 #799 #11 #798 #9 #797 Kernel, Shell, Boolean & AP242 qualification', () => {
  const scale = measurePreviewBoundsScaling([0, 0, 0], [100, 50, 20], [0, 0, 0], [10, 5, 2], 0.1);
  assert.equal(scale.withinTolerance, true);

  const join = qualifyNurbsSurfaceJoining([[0, 0, 0], [10, 0, 0]], [[0, 0, 0.0002], [10, 0, 0]], [0, 0, 1], [0, 0, 1]);
  assert.equal(join.g1Pass, true);

  const pmi = roundTripAp242ModelPmi([
    { id: 'D1', kind: 'datum', valueText: 'A', sheetName: 'Sheet1' },
    { id: 'P1', kind: 'position', valueText: 'Ø0.1|A', sheetName: 'Sheet1' },
  ]);
  assert.equal(pmi.lossless, true);

  const shell = qualifyPerFaceMixedShellOffset([
    { faceId: 'f_top', surfaceKind: 'planar', thicknessMM: 2.0, maxCurvatureInvMM: 0 },
    { faceId: 'f_blend', surfaceKind: 'nurbs', thicknessMM: 1.5, maxCurvatureInvMM: 0.1 },
  ]);
  assert.equal(shell.feasible, true);

  const boolOut = classifyMultiResultBooleanOutput([
    { closed: true, nonManifoldEdges: 0 },
    { closed: false, nonManifoldEdges: 2 },
  ]);
  assert.equal(boolOut.multiResult, true);
  assert.equal(boolOut.nonManifoldEdgeCount, 2);

  assert.equal(admitDirectManipulationTarget('move-face', 'planar', 4).admitted, true);
  assert.equal(admitDirectManipulationTarget('unblend', 'planar', 4).admitted, false);
});

test('#796 #793 #792 #790 #336 #282 #18 #8 Multi-Agent WebMCP, Screw, FEM-00, Point/Tangent, Throughput & Certified Stitch', () => {
  const delivery = verifyMultiAgentWebMcpDelivery([
    { scenarioId: 's_part', scope: 'part', version: 'v2', webMcpL2Parity: true, passed: true },
    { scenarioId: 's_asm', scope: 'assembly', version: 'v2', webMcpL2Parity: true, passed: true },
    { scenarioId: 's_drw', scope: 'drawing', version: 'v2', webMcpL2Parity: true, passed: true },
  ]);
  assert.equal(delivery.qualified, true);
  assert.equal(delivery.scopesCovered.length, 3);

  const screw = evaluateVariablePitchSmoothScrew(3, 2.0, 4.0, 5.0);
  assert.ok(screw.totalHeightMM > 8 && screw.points.length > 30);

  const fem = validateFemSolidRequirements([12.5, 14.2, 11.8], [1.8, 2.4, 3.1], 6);
  assert.equal(fem.validForFem, true);

  const qt = queryAcceptedGeometryPointAndTangent([0, 0, 0], [10, 10, 0], [20, 0, 0], 0.5);
  assert.deepEqual(qt.pointMM, [10, 5, 0]);
  assert.deepEqual(qt.unitTangent, [1, 0, 0]);

  const bench = benchmarkKernelLargeModelThroughput(2000);
  assert.equal(bench.withinTarget, true);
  assert.ok(bench.facesPerSecond > 10_000);

  const stitch = certifyCurvedArrangementTolerance(1e-3, [2e-4, 1.5e-3, 8e-4], 4.0);
  assert.equal(stitch.certified, true);
  assert.equal(stitch.growthFactor, 1.5);
});
