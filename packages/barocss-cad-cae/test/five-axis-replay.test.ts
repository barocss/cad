import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FIVE_AXIS_REPLAY_SCHEMA,
  FiveAxisReplayError,
  createFiveAxisReplay,
  createFiveAxisSwarfPresetReplay,
  createMultiDexelStock,
  inspectMultiDexelStock,
  isFiveAxisReplayError,
  runImpeller12Blade5AxisBenchmark,
  sampleFiveAxisReplayAtProgress,
  sampleFiveAxisReplayAtTime,
  subtractTiltedToolFromStock,
  type Cam5Vec3,
  type FiveAxisReplayWaypointInput,
} from '../src/index.js';

test('createFiveAxisSwarfPresetReplay: deterministic A/C & B/C rotary replay with smooth SLERP timeline scrubbing', () => {
  const ac1 = createFiveAxisSwarfPresetReplay({ kinematics: 'trunnion-ac', dexelStepMM: 2.0 });
  const ac2 = createFiveAxisSwarfPresetReplay({ kinematics: 'trunnion-ac', dexelStepMM: 2.0 });
  assert.deepEqual(ac1, ac2, '5-axis replay must be 100% deterministic');
  assert.equal(ac1.schema, FIVE_AXIS_REPLAY_SCHEMA);
  assert.equal(ac1.kinematics, 'trunnion-ac');
  assert.equal(ac1.waypointCount, 13);
  assert.equal(ac1.interferenceFree, true);
  assert.ok(ac1.totalDurationSec > 0);
  assert.ok(ac1.totalPathLengthMM > 45);

  // Verify tool axis tilt & rotary A/C angles genuinely vary across waypoints.
  assert.ok(ac1.maxTiltAngleDeg - ac1.minTiltAngleDeg > 15, `Expected >15° tilt sweep, got ${ac1.minTiltAngleDeg}..${ac1.maxTiltAngleDeg}`);
  assert.ok(ac1.rotaryRangeDeg.primaryMaxDeg > ac1.rotaryRangeDeg.primaryMinDeg + 15);
  assert.ok(ac1.rotaryRangeDeg.cMaxDeg > ac1.rotaryRangeDeg.cMinDeg + 5);
  for (const f of ac1.frames) {
    assert.ok(f.rotary.aDeg !== null && f.rotary.bDeg === null);
    const axisLen = Math.hypot(f.toolAxis[0], f.toolAxis[1], f.toolAxis[2]);
    assert.ok(Math.abs(axisLen - 1) < 1e-4, `Frame ${f.waypointIndex} toolAxis must be unit length`);
  }

  // Head-head B/C kinematics populates bDeg (and null aDeg).
  const bc = createFiveAxisSwarfPresetReplay({ kinematics: 'head-head-bc', dexelStepMM: 2.0 });
  assert.equal(bc.kinematics, 'head-head-bc');
  for (const f of bc.frames) {
    assert.ok(f.rotary.bDeg !== null && f.rotary.aDeg === null);
  }

  // Smooth timeline scrubbing between waypoints (t = 50% progress).
  const mid = sampleFiveAxisReplayAtProgress(ac1, 0.5);
  const byTime = sampleFiveAxisReplayAtTime(ac1, ac1.totalDurationSec * 0.5);
  assert.deepEqual(mid, byTime);
  const midAxisLen = Math.hypot(mid.toolAxis[0], mid.toolAxis[1], mid.toolAxis[2]);
  assert.ok(Math.abs(midAxisLen - 1) < 1e-4);
  assert.ok(mid.tiltAngleDeg > 20, `Mid-span swarf tilt should be elevated (got ${mid.tiltAngleDeg}°)`);
  assert.ok(mid.stockState !== null && mid.stockState.removedVolumeMm3 > 0);
  assert.equal(mid.hasActiveInterference, false);

  // Stock removal progresses monotonically across feed frames.
  let prevRemoved = 0;
  for (const f of ac1.frames) {
    assert.ok(f.stockState !== null);
    assert.ok(f.stockState.removedVolumeMm3 >= prevRemoved - 1e-6);
    prevRemoved = f.stockState.removedVolumeMm3;
  }
  assert.ok(ac1.stockRemoval !== null);
  assert.equal(ac1.stockRemoval.modelKind, 'multi-dexel-3axis-tilted');
  assert.ok(ac1.stockRemoval.totalRemovedVolumeMm3 > 500);
  assert.equal(ac1.stockRemoval.resolution.downsampled, false);
});

test('tilted-axis multi-dexel removal: exact cylinder volume, oblique 45° cut diverges from 3-axis baseline, creates undercuts & discloses downsampling', () => {
  // 1. Exact closed-form volume check for vertical flat cylinder (R=5, L=20 -> pi*25*20 = 1570.80 mm^3).
  const stockVert = createMultiDexelStock({ min: [-20, -20, 0], max: [20, 20, 20], step: 0.5 });
  const vInit = inspectMultiDexelStock(stockVert).remainingVolumeMm3;
  assert.ok(Math.abs(vInit - 32_000) < 1e-6);
  subtractTiltedToolFromStock(stockVert, [0, 0, 0], [0, 0, 1], 20, 5, 'flat');
  const vertAfter = inspectMultiDexelStock(stockVert);
  const vertRemoved = vInit - vertAfter.remainingVolumeMm3;
  const exactCylVol = Math.PI * 25 * 20;
  assert.ok(Math.abs(vertRemoved - exactCylVol) / exactCylVol < 0.02, `Expected ~${exactCylVol.toFixed(1)} mm³, got ${vertRemoved.toFixed(1)} mm³`);
  assert.equal(vertAfter.undercutRayCount, 0);

  // 2. Compare 45°-tilted 5-axis cut vs 3-axis vertical baseline starting from the SAME tip path.
  const tiltAxis: Cam5Vec3 = [0, Math.SQRT1_2, Math.SQRT1_2]; // 45° toward +Y
  const tiltedWps: FiveAxisReplayWaypointInput[] = [
    { tipMM: [-8, -6, 2], toolAxis: tiltAxis },
    { tipMM: [8, -6, 2], toolAxis: tiltAxis },
  ];
  const verticalWps: FiveAxisReplayWaypointInput[] = [
    { tipMM: [-8, -6, 2], toolAxis: [0, 0, 1] },
    { tipMM: [8, -6, 2], toolAxis: [0, 0, 1] },
  ];
  const commonStock = { bounds: { min: [-20, -20, 0] as const, max: [20, 20, 20] as const }, dexelStepMM: 1.0 };
  const commonTool = { radiusMM: 3.5, tipKind: 'flat' as const, fluteLengthMM: 22 };

  const tiltedReplay = createFiveAxisReplay({ waypoints: tiltedWps, tool: commonTool, stock: commonStock });
  const verticalReplay = createFiveAxisReplay({ waypoints: verticalWps, tool: commonTool, stock: commonStock });

  assert.ok(tiltedReplay.stockRemoval !== null && verticalReplay.stockRemoval !== null);
  assert.ok(tiltedReplay.stockRemoval.removedRegionBoundsMM !== null);
  assert.ok(verticalReplay.stockRemoval.removedRegionBoundsMM !== null);

  // Tilted 45° cut sweeps diagonally into +Y > +8 mm, whereas 3-axis vertical cut stays below y <= -2 mm!
  const tiltedMaxY = tiltedReplay.stockRemoval.removedRegionBoundsMM.max[1];
  const verticalMaxY = verticalReplay.stockRemoval.removedRegionBoundsMM.max[1];
  assert.ok(tiltedMaxY > 8, `Expected tilted cut to reach y > 8 mm, got ${tiltedMaxY}`);
  assert.ok(verticalMaxY < -2, `Expected 3-axis vertical cut to stay at y < -2 mm, got ${verticalMaxY}`);
  assert.ok(tiltedReplay.stockRemoval.undercutRayCount > 0, '45° tilted cut must create multi-span undercut rays impossible in 2.5D heightfield');
  assert.equal(verticalReplay.stockRemoval.undercutRayCount, 0);

  // 3. Performance budget downsampling disclosure: request tiny 0.2 mm step under tight maxTotalRays = 1200.
  const downsampledReplay = createFiveAxisReplay({
    waypoints: tiltedWps,
    tool: commonTool,
    stock: {
      bounds: { min: [-20, -20, 0], max: [20, 20, 20] },
      dexelStepMM: 0.2,
      maxTotalRays: 1200,
    },
  });
  const res = downsampledReplay.stockRemoval!.resolution;
  assert.equal(res.downsampled, true);
  assert.equal(res.requestedStepMM, 0.2);
  assert.ok(res.effectiveStepMM > res.requestedStepMM);
  assert.ok(res.totalRays <= 1200, `Expected totalRays (${res.totalRays}) <= maxTotalRays (1200)`);
  assert.match(res.disclosure, /downsampled/i);
  assert.match(res.disclosure, /bounds/i);
});

test('interference intervals linked to exact replay timeline positions: holder-fixture, impeller blade, head clearance & rotary limits', () => {
  // 1. Swarf preset with midspan fixture obstacle -> HOLDER_FIXTURE_COLLISION interval at midspan only!
  const withClamp = createFiveAxisSwarfPresetReplay({
    includeFixtureObstacle: true,
    dexelStepMM: 2.5,
  });
  assert.equal(withClamp.interferenceFree, false);
  const clampInterval = withClamp.interferenceIntervals.find(iv => iv.code === 'HOLDER_FIXTURE_COLLISION');
  assert.ok(clampInterval, 'Expected HOLDER_FIXTURE_COLLISION interval on midspan clamp');
  assert.ok(clampInterval.startWaypointIndex > 0 && clampInterval.endWaypointIndex < withClamp.waypointCount - 1);
  assert.ok(clampInterval.obstacleIds.includes('clamp-midspan'));
  assert.ok(clampInterval.minClearanceMM !== null && clampInterval.minClearanceMM < 0.5);

  // Sampling inside interval reports active interference; start/end of replay remain interference-free!
  const atStart = sampleFiveAxisReplayAtTime(withClamp, 0);
  const atHit = sampleFiveAxisReplayAtTime(withClamp, 0.5 * (clampInterval.startTimeSec + clampInterval.endTimeSec));
  const atEnd = sampleFiveAxisReplayAtTime(withClamp, withClamp.totalDurationSec);
  assert.equal(atStart.hasActiveInterference, false);
  assert.equal(atHit.hasActiveInterference, true);
  assert.equal(atHit.activeInterferenceIntervals[0].code, 'HOLDER_FIXTURE_COLLISION');
  assert.equal(atEnd.hasActiveInterference, false);

  // 2. Impeller 5-axis benchmark integration: raw waypoints flag HOLDER_BLADE_COLLISION; smoothed waypoints are interference-free!
  const bench = runImpeller12Blade5AxisBenchmark();
  const impellerTool = {
    radiusMM: bench.tool.ballRadiusMM,
    tipKind: 'ball' as const,
    fluteLengthMM: bench.tool.fluteLengthMM,
    shankLengthMM: bench.tool.shankLengthMM,
    shankRadiusMM: bench.tool.shankRadiusMM,
    holderLengthMM: bench.tool.holderLengthMM,
    holderBaseRadiusMM: bench.tool.holderBaseRadiusMM,
    holderTopRadiusMM: bench.tool.holderTopRadiusMM,
    minClearanceMM: 0,
  };
  const neighborBlades = [bench.blades[0], bench.blades[1], bench.blades[11], bench.blades[2]];
  const rawReplay = createFiveAxisReplay({
    waypoints: bench.rawWaypoints,
    tool: impellerTool,
    obstacles: { impellerBlades: neighborBlades, bladeHalfThicknessMM: bench.impeller.bladeThicknessMM * 0.5 },
  });
  const smoothedReplay = createFiveAxisReplay({
    waypoints: bench.smoothedWaypoints,
    tool: impellerTool,
    obstacles: { impellerBlades: neighborBlades, bladeHalfThicknessMM: bench.impeller.bladeThicknessMM * 0.5 },
  });
  assert.equal(rawReplay.interferenceFree, false);
  assert.ok(rawReplay.interferenceIntervals.some(iv => iv.code === 'HOLDER_BLADE_COLLISION'));
  assert.equal(smoothedReplay.interferenceFree, true);

  // 3. Rotary travel limit & head/table clearance violations.
  const limitReplay = createFiveAxisReplay({
    waypoints: [
      { tipMM: [0, 0, 5], toolAxis: [0, 0, 1] }, // A=0°, headZ = 5 + 66 = 71 mm (safe)
      { tipMM: [10, 0, 5], toolAxis: [0, 0.9, 0.43589] }, // A=64.16° > 45°, headZ = 5 + 0.43589*66 = 33.77 < 50 mm
      { tipMM: [20, 0, 5], toolAxis: [0, 0, 1] }, // A=0°, safe again
    ],
    kinematics: 'trunnion-ac',
    rotaryConfig: {
      primaryLimitsDeg: { minDeg: -45, maxDeg: 45 },
      minHeadClearanceZMM: 50,
    },
    tool: { radiusMM: 3, fluteLengthMM: 20, shankLengthMM: 36, holderLengthMM: 30 },
  });
  const codes = new Set(limitReplay.interferenceIntervals.map(iv => iv.code));
  assert.ok(codes.has('ROTARY_LIMIT_EXCEEDED'));
  assert.ok(codes.has('HEAD_TABLE_CLEARANCE_VIOLATION'));
  for (const iv of limitReplay.interferenceIntervals) {
    assert.equal(iv.startWaypointIndex, 1);
    assert.equal(iv.endWaypointIndex, 1);
  }
});

test('fail-closed guards: reject invalid waypoints, NaN/zero tool axes, bad kinematics/tool/stock/obstacles & out-of-range seek', () => {
  const validTool = { radiusMM: 3, fluteLengthMM: 20 };
  const validWps: FiveAxisReplayWaypointInput[] = [
    { tipMM: [0, 0, 0], toolAxis: [0, 0, 1] },
    { tipMM: [10, 0, 0], toolAxis: [0, 0.5, 0.866025] },
  ];

  // Waypoint guards
  for (const badWps of [
    [],
    [validWps[0]],
    [{ tipMM: [Number.NaN, 0, 0], toolAxis: [0, 0, 1] }, validWps[1]],
    [{ tipMM: [0, 0, 0], toolAxis: [0, 0, Number.POSITIVE_INFINITY] }, validWps[1]],
    [{ tipMM: [0, 0, 0], toolAxis: [0, 0, 0] }, validWps[1]], // zero-length axis
    [{ tipMM: [0, 0, 0], toolAxis: [0, 0, 1], feedMMPerMin: -100 }, validWps[1]],
  ]) {
    assert.throws(
      () => createFiveAxisReplay({ waypoints: badWps as never, tool: validTool }),
      err => err instanceof FiveAxisReplayError && isFiveAxisReplayError(err, 'FIVE_AXIS_REPLAY_INVALID_WAYPOINTS'),
    );
  }

  // Kinematics & rotary config guards
  assert.throws(
    () => createFiveAxisReplay({ waypoints: validWps, tool: validTool, kinematics: 'invalid-5x' as never }),
    err => isFiveAxisReplayError(err, 'FIVE_AXIS_REPLAY_INVALID_KINEMATICS'),
  );
  assert.throws(
    () => createFiveAxisReplay({
      waypoints: validWps,
      tool: validTool,
      rotaryConfig: { primaryLimitsDeg: { minDeg: 60, maxDeg: 20 } },
    }),
    err => isFiveAxisReplayError(err, 'FIVE_AXIS_REPLAY_INVALID_KINEMATICS'),
  );

  // Tool guards
  for (const badTool of [
    null,
    { radiusMM: 0, fluteLengthMM: 20 },
    { radiusMM: 3, fluteLengthMM: Number.NaN },
    { radiusMM: 3, fluteLengthMM: 20, tipKind: 'taper' },
  ]) {
    assert.throws(
      () => createFiveAxisReplay({ waypoints: validWps, tool: badTool as never }),
      err => isFiveAxisReplayError(err, 'FIVE_AXIS_REPLAY_INVALID_TOOL'),
    );
  }

  // Stock guards
  for (const badStock of [
    { bounds: { min: [10, 0, 0], max: [10, 20, 20] } },
    { bounds: { min: [0, 0, 0], max: [20, 20, 20] }, dexelStepMM: -1 },
    { bounds: { min: [0, 0, 0], max: [20, 20, 20] }, maxTotalRays: 2 },
  ]) {
    assert.throws(
      () => createFiveAxisReplay({ waypoints: validWps, tool: validTool, stock: badStock as never }),
      err => isFiveAxisReplayError(err, 'FIVE_AXIS_REPLAY_INVALID_STOCK'),
    );
  }

  // Obstacle guards
  assert.throws(
    () => createFiveAxisReplay({
      waypoints: validWps,
      tool: validTool,
      obstacles: { fixtureBoxes: [{ id: 'bad', min: [10, 0, 0], max: [5, 10, 10] }] },
    }),
    err => isFiveAxisReplayError(err, 'FIVE_AXIS_REPLAY_INVALID_OBSTACLE'),
  );

  // Out-of-range seek guards
  const replay = createFiveAxisReplay({ waypoints: validWps, tool: validTool });
  assert.throws(() => sampleFiveAxisReplayAtTime(replay, -0.1), err => isFiveAxisReplayError(err, 'FIVE_AXIS_REPLAY_INVALID_TIME'));
  assert.throws(() => sampleFiveAxisReplayAtTime(replay, Number.NaN), err => isFiveAxisReplayError(err, 'FIVE_AXIS_REPLAY_INVALID_TIME'));
  assert.throws(() => sampleFiveAxisReplayAtProgress(replay, 1.5), err => isFiveAxisReplayError(err, 'FIVE_AXIS_REPLAY_INVALID_TIME'));

  // Direct tilted dexel guard
  const stock = createMultiDexelStock({ min: [0, 0, 0], max: [10, 10, 10], step: 1 });
  assert.throws(() => subtractTiltedToolFromStock(stock, [5, 5, 5], [0, 0, 0], 10, 2), RangeError);
  assert.throws(() => subtractTiltedToolFromStock(stock, [Number.NaN, 5, 5], [0, 0, 1], 10, 2), RangeError);

  // shankLengthMM < fluteLengthMM rejected fail-closed
  assert.throws(
    () => createFiveAxisReplay({ waypoints: validWps, tool: { radiusMM: 3, fluteLengthMM: 20, shankLengthMM: 10 } }),
    err => isFiveAxisReplayError(err, 'FIVE_AXIS_REPLAY_INVALID_TOOL'),
  );
});

test('R2 regression: ball-nose hemisphere & stub cap clipping (zero overshoot / zero tip gouge) and zero-duration pure-rotary / trailing-dwell scrubbing', () => {
  // 1a. Ball-nose with fluteLength === radius (R=5): exact lower hemisphere volume = (2/3)*pi*R^3 = 261.80 mm^3, cut strictly within z in [10, 15].
  const hemiStock = createMultiDexelStock({ min: [-12, -12, 0], max: [12, 12, 24], step: 0.25 });
  const hemiInit = inspectMultiDexelStock(hemiStock).remainingVolumeMm3;
  const hemiRes = subtractTiltedToolFromStock(hemiStock, [0, 0, 10], [0, 0, 1], 5, 5, 'ball');
  const hemiRemoved = hemiInit - inspectMultiDexelStock(hemiStock).remainingVolumeMm3;
  const exactHemiVol = (2 / 3) * Math.PI * 125; // 261.799 mm^3
  assert.ok(Math.abs(hemiRemoved - exactHemiVol) / exactHemiVol < 0.015, `Expected hemisphere ~${exactHemiVol.toFixed(1)} mm³, got ${hemiRemoved.toFixed(1)} mm³`);
  assert.ok(hemiRes.cutBoundsMM !== null);
  assert.ok(hemiRes.cutBoundsMM.min[2] >= 10 - 1e-6, `Ball hemisphere must not gouge below tip Z=10 (got ${hemiRes.cutBoundsMM.min[2]})`);
  assert.ok(hemiRes.cutBoundsMM.max[2] <= 15 + 1e-6, `Ball hemisphere must not cut past fluteLength Z=15 (got ${hemiRes.cutBoundsMM.max[2]})`);

  // 1b. Stub ball-nose with fluteLength < radius (fluteLength=3, R=5): spherical cap volume = pi*h^2*(3R-h)/3 = 113.10 mm^3, ZERO gouge below tip Z=10!
  const capStock = createMultiDexelStock({ min: [-12, -12, 0], max: [12, 12, 24], step: 0.25 });
  const capInit = inspectMultiDexelStock(capStock).remainingVolumeMm3;
  const capRes = subtractTiltedToolFromStock(capStock, [0, 0, 10], [0, 0, 1], 3, 5, 'ball');
  const capRemoved = capInit - inspectMultiDexelStock(capStock).remainingVolumeMm3;
  const exactCapVol = (Math.PI * 9 * (15 - 3)) / 3; // 113.097 mm^3
  assert.ok(Math.abs(capRemoved - exactCapVol) / exactCapVol < 0.02, `Expected spherical cap ~${exactCapVol.toFixed(1)} mm³, got ${capRemoved.toFixed(1)} mm³`);
  assert.ok(capRes.cutBoundsMM !== null);
  assert.ok(capRes.cutBoundsMM.min[2] >= 10 - 1e-6, `Stub ball cap must NEVER gouge below programmed tip Z=10 (got ${capRes.cutBoundsMM.min[2]})`);
  assert.ok(capRes.cutBoundsMM.max[2] <= 13 + 1e-6, `Stub ball cap must not exceed fluteLength Z=13 (got ${capRes.cutBoundsMM.max[2]})`);

  // 2a. Zero-duration pure-rotary timeline (coincident tip, 0° -> 30° -> 60° tilt, no maxRotarySpeedDegPerSec):
  const pureRotary = createFiveAxisReplay({
    waypoints: [
      { tipMM: [0, 0, 10], toolAxis: [0, 0, 1] },
      { tipMM: [0, 0, 10], toolAxis: [0, Math.sin(Math.PI / 6), Math.cos(Math.PI / 6)] }, // 30°
      { tipMM: [0, 0, 10], toolAxis: [0, Math.sin(Math.PI / 3), Math.cos(Math.PI / 3)] }, // 60°
    ],
    kinematics: 'trunnion-ac',
    rotaryConfig: { primaryLimitsDeg: { minDeg: -45, maxDeg: 45 } }, // frame 2 exceeds 45°!
    tool: { radiusMM: 3, fluteLengthMM: 20 },
  });
  assert.equal(pureRotary.totalDurationSec, 0);
  const p0 = sampleFiveAxisReplayAtProgress(pureRotary, 0);
  const pMid = sampleFiveAxisReplayAtProgress(pureRotary, 0.5);
  const pEnd = sampleFiveAxisReplayAtProgress(pureRotary, 1.0);
  assert.ok(Math.abs(p0.rotary.primaryDeg - 0) < 0.05);
  assert.ok(Math.abs(pMid.rotary.primaryDeg - 30) < 0.05, `Expected 30° at progress=0.5, got ${pMid.rotary.primaryDeg}°`);
  assert.ok(Math.abs(pEnd.rotary.primaryDeg - 60) < 0.05, `Expected 60° at progress=1.0, got ${pEnd.rotary.primaryDeg}°`);
  assert.equal(p0.hasActiveInterference, false);
  assert.equal(pMid.hasActiveInterference, false);
  assert.equal(pEnd.hasActiveInterference, true);
  assert.equal(pEnd.activeInterferenceIntervals[0].code, 'ROTARY_LIMIT_EXCEEDED');

  // 2b. Linear move followed by trailing zero-duration pure-rotary reorientation at the end:
  const trailingRotary = createFiveAxisReplay({
    waypoints: [
      { tipMM: [0, 0, 10], toolAxis: [0, 0, 1] },
      { tipMM: [20, 0, 10], toolAxis: [0, 0, 1] },
      { tipMM: [20, 0, 10], toolAxis: [0, Math.SQRT1_2, Math.SQRT1_2] }, // 45° trailing rotary move at same tip
    ],
    kinematics: 'trunnion-ac',
    tool: { radiusMM: 3, fluteLengthMM: 20 },
  });
  assert.ok(trailingRotary.totalDurationSec > 0);
  const atEndTime = sampleFiveAxisReplayAtTime(trailingRotary, trailingRotary.totalDurationSec);
  const atEndProg = sampleFiveAxisReplayAtProgress(trailingRotary, 1.0);
  assert.ok(Math.abs(atEndTime.rotary.primaryDeg - 45) < 0.05, `Expected terminal 45° at totalDurationSec, got ${atEndTime.rotary.primaryDeg}°`);
  assert.ok(Math.abs(atEndProg.rotary.primaryDeg - 45) < 0.05, `Expected terminal 45° at progress=1.0, got ${atEndProg.rotary.primaryDeg}°`);
});
