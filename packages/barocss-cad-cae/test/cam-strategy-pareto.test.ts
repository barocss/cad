import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BUILTIN_CAM_TOOL_ENTRIES,
  CAM_STRATEGY_PARETO_SCHEMA,
  CamStrategyParetoError,
  analyzeMillingCuttingPhysics,
  evaluateCamStrategyCandidates,
  extractLoadSegmentsFromToolpath,
  generatePocketToolpath2D,
  isCamStrategyParetoError,
  runCamStrategySelectionAndFeedShaping,
  shapeFeedByCuttingLoad,
  type CamStrategyParetoRequest,
  type CamToolpathLoadSegment,
} from '../src/index.js';

const ENDMILL_6MM = BUILTIN_CAM_TOOL_ENTRIES[0]; // 6mm 3-flute carbide, fluteLength=16mm, overhang=24mm

test('evaluateCamStrategyCandidates: deterministic grid & LHS, exact physics cross-check, Pareto non-dominance & knee rationale', () => {
  const request: CamStrategyParetoRequest = {
    material: 'aluminum-6061',
    tool: ENDMILL_6MM,
    operationGeometry: {
      removalVolumeCm3: 24,
      nonCuttingOverheadSec: 5,
    },
    searchSpace: {
      feedPerToothMM: { min: 0.02, max: 0.08, steps: 3 },
      axialDepthMM: { min: 1.0, max: 4.0, steps: 3 },
      radialEngagementMM: [1.5, 3.0],
      spindleRpm: [10000, 14000],
      strategy: 'grid',
    },
    constraints: {
      maxSpindlePowerKW: 1.2,
      maxAllowedDeflectionMM: 0.015,
      maxCuttingForceN: 180,
      minChatterMargin: 1.0,
      minToolLifeMin: 15,
    },
  };

  const r1 = evaluateCamStrategyCandidates(request);
  const r2 = evaluateCamStrategyCandidates(request);
  assert.deepEqual(r1, r2, 'Cartesian grid evaluation must be 100% deterministic');
  assert.equal(r1.schema, CAM_STRATEGY_PARETO_SCHEMA);
  assert.equal(r1.totalCandidates, 3 * 3 * 2 * 2); // 36
  assert.equal(r1.feasibleCount + r1.rejectedCount, r1.totalCandidates);
  assert.ok(r1.feasibleCount > 0, 'Expected feasible candidates');
  assert.ok(r1.rejectedCount > 0, 'Expected aggressive candidates to be rejected by physical limits');
  assert.ok(r1.paretoFrontier.length >= 2, `Expected multi-candidate Pareto tradeoff frontier, got ${r1.paretoFrontier.length}`);
  assert.ok(r1.recommended !== null);
  assert.equal(r1.recommended.feasible, true);
  assert.equal(r1.recommended.paretoOptimal, true);
  assert.equal(r1.recommended.paretoRank, 0);

  // Cross-check exact physics against analyzeMillingCuttingPhysics for recommended candidate.
  const rec = r1.recommended!;
  const directPhys = analyzeMillingCuttingPhysics({
    material: 'aluminum-6061',
    toolDiameterMM: ENDMILL_6MM.diameterMM,
    fluteCount: ENDMILL_6MM.flutes,
    toolOverhangMM: ENDMILL_6MM.overhangMM,
    axialDepthMM: rec.params.axialDepthMM,
    radialEngagementMM: rec.params.radialEngagementMM,
    spindleRpm: rec.params.spindleRpm,
    feedPerToothMM: rec.params.feedPerToothMM,
    toolElasticModulusMPa: 580_000,
    spindleEfficiency: 0.85,
  });
  const expectedTimeSec = (24 / directPhys.materialRemovalRateCm3PerMin) * 60 + 5;
  assert.ok(Math.abs(rec.metrics!.maxCuttingForceN - directPhys.peakResultantLateralForceN) < 1e-4);
  assert.ok(Math.abs(rec.metrics!.toolDeflectionMm - directPhys.toolDeflectionMM) < 1e-5);
  assert.ok(Math.abs(rec.metrics!.spindlePowerKw - directPhys.motorSpindlePowerKW) < 1e-5);
  assert.ok(Math.abs(rec.metrics!.toolLifeMin - directPhys.taylorToolLifeMin) < 1e-3);
  assert.ok(Math.abs(rec.metrics!.estimatedTimeSec - expectedTimeSec) < 1e-4);

  // Verify Pareto non-dominance: no feasible candidate dominates any frontier candidate.
  const feasible = r1.candidates.filter(c => c.feasible);
  for (const front of r1.paretoFrontier) {
    assert.equal(front.paretoOptimal, true);
    assert.equal(front.paretoRank, 0);
    assert.equal(front.rejectionCodes.length, 0);
    for (const other of feasible) {
      if (other.candidateId === front.candidateId) continue;
      const a = other.metrics!;
      const b = front.metrics!;
      const noWorse =
        a.estimatedTimeSec <= b.estimatedTimeSec + 1e-12
        && a.maxCuttingForceN <= b.maxCuttingForceN + 1e-12
        && a.toolDeflectionMm <= b.toolDeflectionMm + 1e-12
        && a.chatterMargin >= b.chatterMargin - 1e-12;
      const strictlyBetter =
        a.estimatedTimeSec < b.estimatedTimeSec - 1e-12
        || a.maxCuttingForceN < b.maxCuttingForceN - 1e-12
        || a.toolDeflectionMm < b.toolDeflectionMm - 1e-12
        || a.chatterMargin > b.chatterMargin + 1e-12;
      assert.ok(!(noWorse && strictlyBetter), `Frontier ${front.candidateId} was dominated by ${other.candidateId}`);
    }
  }

  // Verify recommended candidate achieves minimum utopiaDistance on frontier.
  const minUtopia = Math.min(...r1.paretoFrontier.map(c => c.utopiaDistance!));
  assert.ok(Math.abs(rec.utopiaDistance! - minUtopia) < 1e-6);

  // Verify rejected candidates never enter frontier and carry explicit violation codes.
  for (const rej of r1.rejected) {
    assert.equal(rej.feasible, false);
    assert.equal(rej.paretoRank, -1);
    assert.equal(rej.paretoOptimal, false);
    assert.ok(rej.rejectionCodes.length > 0);
    assert.ok(rej.violations.length > 0);
  }

  // Verify quantitative rationale structure.
  const rat = r1.selectionRationale;
  assert.equal(rat.selectedCandidateId, rec.candidateId);
  assert.equal(rat.paretoFrontierSize, r1.paretoFrontier.length);
  assert.equal(rat.feasibleCount, r1.feasibleCount);
  assert.equal(rat.rejectedCount, r1.rejectedCount);
  assert.ok(rat.tradeoffVsFastest !== null);
  assert.ok(rat.tradeoffVsGentlest !== null);
  assert.ok(rat.margins !== null && rat.margins.chatterMargin >= 1.0);
  assert.ok(rat.margins.powerHeadroomPct !== null && rat.margins.powerHeadroomPct >= 0);
  assert.ok(rat.margins.deflectionHeadroomPct !== null && rat.margins.deflectionHeadroomPct >= 0);
  assert.ok(rat.margins.forceHeadroomPct !== null && rat.margins.forceHeadroomPct >= 0);
  assert.match(rat.summary, new RegExp(rec.candidateId));

  // Verify seeded LHS determinism + feedRateMmMin + path-based timing.
  const lhsReq: CamStrategyParetoRequest = {
    material: 'steel-1045',
    tool: ENDMILL_6MM,
    operationGeometry: {
      cuttingPathLengthMM: 320,
      totalDepthMM: 6,
      stepoverWidthMM: 10,
    },
    searchSpace: {
      feedRateMmMin: { min: 400, max: 1200 },
      axialDepthMM: { min: 0.5, max: 2.0 },
      radialEngagementMM: { min: 1.0, max: 3.0 },
      spindleRpm: { min: 4000, max: 8000 },
      strategy: 'lhs',
      sampleCount: 16,
      seed: 42,
    },
    constraints: {
      maxSpindlePowerKW: 3.0,
      maxAllowedDeflectionMM: 0.03,
      minChatterMargin: 1.0,
    },
    objectiveWeights: {
      estimatedTimeSec: 1.5,
      maxCuttingForceN: 1,
      toolDeflectionMm: 1,
      chatterMargin: 1,
      spindlePowerKw: 0.5,
      toolLifeMin: 0.5,
    },
  };
  const lhs1 = evaluateCamStrategyCandidates(lhsReq);
  const lhs2 = evaluateCamStrategyCandidates(lhsReq);
  assert.deepEqual(lhs1, lhs2, 'Seeded LHS evaluation must be deterministic');
  assert.equal(lhs1.totalCandidates, 16);
  assert.equal(lhs1.objectives.length, 6);
});

test('hard constraint rejection codes: power, torque, RPM, deflection, force, chatter, flute length, tool life & all-rejected report', () => {
  // Trigger every specific rejection code deterministically.
  const report = evaluateCamStrategyCandidates({
    material: 'alloy-steel-4140',
    tool: { ...ENDMILL_6MM, fluteLengthMM: 10, overhangMM: 36 },
    operationGeometry: { removalVolumeCm3: 10 },
    searchSpace: {
      feedPerToothMM: [0.05],
      axialDepthMM: [12.0], // > fluteLengthMM (10mm) AND deep chatter/deflection/force/power
      radialEngagementMM: [5.0],
      spindleRpm: [15000], // > maxSpindleRpm AND tiny Taylor tool life in 4140
    },
    constraints: {
      minSpindleRpm: 1000,
      maxSpindleRpm: 12000,
      maxSpindlePowerKW: 0.5,
      maxSpindleTorqueNm: 0.2,
      maxAllowedDeflectionMM: 0.005,
      maxCuttingForceN: 100,
      minChatterMargin: 1.2,
      minToolLifeMin: 30,
    },
  });

  assert.equal(report.totalCandidates, 1);
  assert.equal(report.feasibleCount, 0);
  assert.equal(report.rejectedCount, 1);
  assert.equal(report.recommended, null);
  assert.equal(report.paretoFrontier.length, 0);

  const codes = new Set(report.rejected[0].rejectionCodes);
  for (const expectedCode of [
    'FLUTE_LENGTH_EXCEEDED',
    'SPINDLE_RPM_OUT_OF_RANGE',
    'SPINDLE_POWER_EXCEEDED',
    'SPINDLE_TORQUE_EXCEEDED',
    'DEFLECTION_LIMIT_EXCEEDED',
    'CUTTING_FORCE_EXCEEDED',
    'CHATTER_STABILITY_EXCEEDED',
    'TOOL_LIFE_BELOW_MINIMUM',
  ] as const) {
    assert.ok(codes.has(expectedCode), `Expected rejection code ${expectedCode}, got ${[...codes].join(', ')}`);
  }
  assert.equal(report.selectionRationale.selectedCandidateId, null);
  assert.match(report.selectionRationale.summary, /No feasible CAM strategy candidate/);
});

test('evaluation failures never degrade to 0-score feasible candidates', () => {
  // Custom material with tiny Taylor exponent causes taylorToolLifeMin = Infinity at low Vc -> caught as evaluation_failed!
  const extremeMaterial = {
    id: 'test-extreme-taylor',
    name: 'Test Extreme Taylor Alloy',
    kienzleKc11MPa: 1200,
    kienzleExponentMc: 0.24,
    radialForceRatioKr: 0.35,
    taylorC_MPerMin: 500,
    taylorExponentN: 0.001,
  };
  const report = evaluateCamStrategyCandidates({
    material: extremeMaterial,
    tool: ENDMILL_6MM,
    operationGeometry: { removalVolumeCm3: 5 },
    searchSpace: {
      feedPerToothMM: [0.03],
      axialDepthMM: [0.25],
      radialEngagementMM: [2.0],
      spindleRpm: [1000, 26000], // 1000 RPM -> Vc=18.85 -> (500/18.85)^1000 = Infinity! 26000 RPM -> Vc=490.1 -> finite & stable!
    },
    constraints: {
      minChatterMargin: 0.5,
    },
  });

  const failed = report.candidates.find(c => c.params.spindleRpm === 1000)!;
  const ok = report.candidates.find(c => c.params.spindleRpm === 26000)!;

  assert.equal(failed.status, 'evaluation_failed');
  assert.equal(failed.feasible, false);
  assert.equal(failed.metrics, null);
  assert.equal(failed.paretoRank, -1);
  assert.equal(failed.paretoOptimal, false);
  assert.deepEqual(failed.rejectionCodes, ['EVALUATION_FAILED']);
  assert.equal(report.evaluationFailedCount, 1);

  assert.equal(ok.status, 'feasible');
  assert.equal(ok.feasible, true);
  assert.equal(report.recommended?.candidateId, ok.candidateId);
});

test('shapeFeedByCuttingLoad & end-to-end flow: throttles high-engagement corners, boosts light cuts, reports exact time & max-load deltas', () => {
  // 1. Evaluate strategy candidates and pick balanced knee.
  const paretoReq: CamStrategyParetoRequest = {
    material: 'aluminum-6061',
    tool: ENDMILL_6MM,
    operationGeometry: { removalVolumeCm3: 18 },
    searchSpace: {
      feedPerToothMM: [0.03, 0.05, 0.07],
      axialDepthMM: [0.8, 1.5, 2.5],
      radialEngagementMM: [1.8, 2.4],
      spindleRpm: [10000, 14000],
    },
    constraints: {
      maxSpindlePowerKW: 1.5,
      maxAllowedDeflectionMM: 0.02,
      minChatterMargin: 1.0,
    },
  };

  // Explicit multi-engagement path: rapid -> plunge -> light entry -> nominal wall -> full-slot corner -> corner wrap!
  const segments: readonly CamToolpathLoadSegment[] = [
    { id: 'approach-rapid', kind: 'rapid', lengthMM: 50 },
    { id: 'entry-plunge', kind: 'plunge', lengthMM: 4 },
    { id: 'light-entry', kind: 'feed', lengthMM: 60, radialEngagementMM: 0.9 },
    { id: 'nominal-wall', kind: 'feed', lengthMM: 80, radialEngagementMM: 2.4 },
    { id: 'heavy-slot', kind: 'feed', lengthMM: 40, radialEngagementMM: 6.0 },
    { id: 'tight-corner', kind: 'feed', lengthMM: 15, radialEngagementMM: 3.0, cornerEngagementFactor: 1.8 },
  ];

  const workflow = runCamStrategySelectionAndFeedShaping(paretoReq, segments, {
    feedShaping: {
      minFeedScale: 0.25,
      maxFeedScale: 1.35,
    },
  });

  assert.ok(workflow.selectedCandidate !== null);
  assert.ok(workflow.feedShaping !== null);
  const shaped = workflow.feedShaping!;

  // Peak load must drop strictly after throttling heavy slot/corner segments!
  assert.ok(shaped.maxLoadAfterN < shaped.maxLoadBeforeN, `Expected maxLoadAfterN (${shaped.maxLoadAfterN}) < maxLoadBeforeN (${shaped.maxLoadBeforeN})`);
  assert.ok(shaped.maxLoadDeltaN < 0);
  assert.ok(shaped.maxLoadDeltaPct < 0);
  assert.ok(shaped.maxDeflectionAfterMm < shaped.maxDeflectionBeforeMm);
  assert.ok(shaped.throttledSegmentCount >= 1);
  assert.ok(shaped.boostedSegmentCount >= 1);
  assert.equal(shaped.nonCuttingSegmentCount, 2);

  const slotSeg = shaped.segments.find(s => s.id === 'heavy-slot')!;
  const lightSeg = shaped.segments.find(s => s.id === 'light-entry')!;
  assert.equal(slotSeg.action, 'throttled');
  assert.ok(slotSeg.feedAfterMmMin < slotSeg.feedBeforeMmMin);
  assert.ok(slotSeg.loadAfterN < slotSeg.loadBeforeN);
  assert.equal(lightSeg.action, 'boosted');
  assert.ok(lightSeg.feedAfterMmMin > lightSeg.feedBeforeMmMin);
  assert.ok(lightSeg.feedScale <= 1.35 + 1e-6);

  // Verify throttle-only mode (maxFeedScale = 1.0): zero boosted segments, strictly lower peak load, slightly higher time.
  const throttleOnly = shapeFeedByCuttingLoad({
    material: 'aluminum-6061',
    tool: ENDMILL_6MM,
    candidate: workflow.selectedCandidate!,
    segments,
    options: { minFeedScale: 0.25, maxFeedScale: 1.0 },
  });
  assert.equal(throttleOnly.boostedSegmentCount, 0);
  assert.ok(throttleOnly.throttledSegmentCount >= 1);
  assert.ok(throttleOnly.maxLoadAfterN < throttleOnly.maxLoadBeforeN);
  assert.ok(throttleOnly.estimatedTimeAfterSec > throttleOnly.estimatedTimeBeforeSec);
  assert.ok(throttleOnly.timeDeltaSec > 0);

  // Verify real 2D pocket toolpath -> extractLoadSegmentsFromToolpath -> shapeFeedByCuttingLoad end-to-end flow!
  const chosen = workflow.selectedCandidate!;
  const pocket = generatePocketToolpath2D(
    { kind: 'flat-endmill', diameterMM: ENDMILL_6MM.diameterMM, flutes: ENDMILL_6MM.flutes, fluteLengthMM: ENDMILL_6MM.fluteLengthMM },
    {
      spindleRpm: chosen.params.spindleRpm,
      feedRateMMPerMin: chosen.params.feedRateMmMin,
      safeZMM: 5,
      stepdownMM: chosen.params.axialDepthMM,
      stepoverRatio: chosen.params.radialEngagementMM / ENDMILL_6MM.diameterMM,
    },
    {
      boundary: [[0, 0], [50, 0], [50, 30], [0, 30]],
      topZMM: 0,
      bottomZMM: -chosen.params.axialDepthMM,
    },
  );
  const extracted = extractLoadSegmentsFromToolpath(pocket, {
    nominalAxialDepthMM: chosen.params.axialDepthMM,
    nominalRadialEngagementMM: chosen.params.radialEngagementMM,
  });
  assert.ok(extracted.length > 4);
  const pocketShaped = shapeFeedByCuttingLoad({
    material: 'aluminum-6061',
    tool: ENDMILL_6MM,
    candidate: chosen,
    segments: extracted,
    options: { maxFeedScale: 1.0 },
  });
  assert.ok(pocketShaped.throttledSegmentCount >= 1, 'Expected corner turns in 2D pocket to be throttled');
  assert.ok(pocketShaped.maxLoadAfterN < pocketShaped.maxLoadBeforeN);
  assert.ok(Number.isFinite(pocketShaped.timeDeltaSec) && pocketShaped.estimatedTimeAfterSec > 0);

  // Verify selecting an alternate Pareto candidate explicitly by candidateId.
  const alt = workflow.paretoReport.paretoFrontier.find(c => c.candidateId !== chosen.candidateId)!;
  const altFlow = runCamStrategySelectionAndFeedShaping(paretoReq, segments, {
    selectedCandidateId: alt.candidateId,
  });
  assert.equal(altFlow.selectedCandidate?.candidateId, alt.candidateId);
  assert.equal(altFlow.feedShaping?.candidateId, alt.candidateId);
});

test('strict input guards: refuse missing material/tool, NaN/negative values, impossible ranges, and rejected candidate shaping', () => {
  const validReq: CamStrategyParetoRequest = {
    material: 'aluminum-6061',
    tool: ENDMILL_6MM,
    operationGeometry: { removalVolumeCm3: 10 },
    searchSpace: {
      feedPerToothMM: [0.04],
      axialDepthMM: [1.5],
      radialEngagementMM: [2.4],
      spindleRpm: [12000],
    },
  };

  // Missing / unknown material
  for (const badMat of [undefined, null, '', 'unobtainium-999', { id: '', name: 'x', kienzleKc11MPa: 700, kienzleExponentMc: 0.25, radialForceRatioKr: 0.3, taylorC_MPerMin: 900, taylorExponentN: 0.35 }]) {
    assert.throws(
      () => evaluateCamStrategyCandidates({ ...validReq, material: badMat as never }),
      err => isCamStrategyParetoError(err, 'CAM_STRATEGY_MISSING_MATERIAL'),
    );
  }

  // Missing / invalid tool
  for (const badTool of [
    undefined,
    null,
    { ...ENDMILL_6MM, diameterMM: 0 },
    { ...ENDMILL_6MM, diameterMM: Number.NaN },
    { ...ENDMILL_6MM, flutes: 0 },
    { ...ENDMILL_6MM, overhangMM: -10 },
  ]) {
    assert.throws(
      () => evaluateCamStrategyCandidates({ ...validReq, tool: badTool as never }),
      err => isCamStrategyParetoError(err, 'CAM_STRATEGY_MISSING_TOOL'),
    );
  }

  // Invalid / impossible search ranges
  for (const badSpace of [
    { ...validReq.searchSpace, feedPerToothMM: undefined }, // neither feed axis
    { ...validReq.searchSpace, feedRateMmMin: [1000] }, // both feed axes
    { ...validReq.searchSpace, feedPerToothMM: { min: 0.08, max: 0.02 } }, // min > max
    { ...validReq.searchSpace, axialDepthMM: { min: -1, max: 2 } }, // negative
    { ...validReq.searchSpace, axialDepthMM: [Number.NaN] }, // NaN
    { ...validReq.searchSpace, spindleRpm: [Number.POSITIVE_INFINITY] }, // Infinity
    { ...validReq.searchSpace, radialEngagementMM: [ENDMILL_6MM.diameterMM + 1] }, // ae > D
    { ...validReq.searchSpace, radialEngagementMM: [] }, // empty discrete
    { ...validReq.searchSpace, maxCandidates: 1, spindleRpm: [8000, 12000] }, // exceeds maxCandidates
  ]) {
    assert.throws(
      () => evaluateCamStrategyCandidates({ ...validReq, searchSpace: badSpace as never }),
      err => isCamStrategyParetoError(err, 'CAM_STRATEGY_INVALID_RANGE'),
    );
  }

  // Invalid geometry & constraints
  for (const badReq of [
    { ...validReq, operationGeometry: {} },
    { ...validReq, operationGeometry: { removalVolumeCm3: -5 } },
    { ...validReq, operationGeometry: { removalVolumeCm3: Number.NaN } },
    { ...validReq, constraints: { maxSpindlePowerKW: -2 } },
    { ...validReq, constraints: { spindleEfficiency: 1.5 } },
    { ...validReq, objectiveWeights: { estimatedTimeSec: 0, maxCuttingForceN: 0, toolDeflectionMm: 0, chatterMargin: 0 } },
  ]) {
    assert.throws(
      () => evaluateCamStrategyCandidates(badReq as never),
      err => err instanceof CamStrategyParetoError && isCamStrategyParetoError(err, 'CAM_STRATEGY_INVALID_INPUT', 'CAM_STRATEGY_INVALID_RANGE'),
    );
  }

  // Feed shaping refuses rejected candidate & invalid segments
  const allRejected = evaluateCamStrategyCandidates({
    ...validReq,
    constraints: { maxSpindlePowerKW: 0.001 },
  });
  assert.throws(
    () => shapeFeedByCuttingLoad({
      material: 'aluminum-6061',
      tool: ENDMILL_6MM,
      candidate: allRejected.rejected[0],
      segments: [{ lengthMM: 20 }],
    }),
    err => isCamStrategyParetoError(err, 'CAM_STRATEGY_INVALID_INPUT'),
  );
  assert.throws(
    () => shapeFeedByCuttingLoad({
      material: 'aluminum-6061',
      tool: ENDMILL_6MM,
      candidate: { spindleRpm: 12000, feedPerToothMM: 0.04, feedRateMmMin: 1440, axialDepthMM: 1.5, radialEngagementMM: 2.4 },
      segments: [],
    }),
    err => isCamStrategyParetoError(err, 'CAM_STRATEGY_INVALID_INPUT'),
  );
  assert.throws(
    () => runCamStrategySelectionAndFeedShaping(
      { ...validReq, constraints: { maxSpindlePowerKW: 0.001 } },
      [{ lengthMM: 20 }],
      { selectedCandidateId: 'cand-1' },
    ),
    err => isCamStrategyParetoError(err, 'CAM_STRATEGY_INVALID_INPUT'),
  );

  // extractLoadSegmentsFromToolpath refuses NaN/Infinity move coords, non-positive feed, and all-degenerate zero-length toolpaths.
  const baseToolpath = {
    operation: 'profile-2d' as const,
    tool: { kind: 'flat-endmill' as const, diameterMM: 6, flutes: 3, fluteLengthMM: 16 },
    params: { spindleRpm: 14000, feedRateMMPerMin: 1200, safeZMM: 5, stepdownMM: 1.5, stepoverRatio: 0.4 },
    stats: { moveCount: 2, cuttingLengthMM: 10, rapidLengthMM: 0, estimatedTimeSec: 1, minZMM: 0, maxZMM: 5 },
  };
  for (const badMoves of [
    [
      { kind: 'rapid' as const, x: 0, y: 0, z: 5 },
      { kind: 'feed' as const, x: Number.NaN, y: 10, z: 0 },
    ],
    [
      { kind: 'rapid' as const, x: Number.POSITIVE_INFINITY, y: 0, z: 5 },
      { kind: 'feed' as const, x: 10, y: 0, z: 0 },
    ],
    [
      { kind: 'rapid' as const, x: 0, y: 0, z: 5 },
      { kind: 'feed' as const, x: 10, y: 0, z: 0, feedMMPerMin: 0 },
    ],
    [
      { kind: 'rapid' as const, x: 0, y: 0, z: 5 },
      { kind: 'feed' as const, x: 10, y: 0, z: 0, feedMMPerMin: -500 },
    ],
    [
      { kind: 'rapid' as const, x: 0, y: 0, z: 5 },
      { kind: 'feed' as const, x: 10, y: 0, z: 0, feedMMPerMin: Number.NaN },
    ],
    [
      { kind: 'rapid' as const, x: 5, y: 5, z: 5 },
      { kind: 'feed' as const, x: 5, y: 5, z: 5 }, // all-degenerate zero-length toolpath
    ],
  ]) {
    assert.throws(
      () => extractLoadSegmentsFromToolpath({ ...baseToolpath, moves: badMoves }),
      err => isCamStrategyParetoError(err, 'CAM_STRATEGY_INVALID_INPUT'),
    );
  }
});
