import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyDoc, rectanglePart, type PartInstance, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, evaluatePart } from '../src/engine/evaluate';
import { BarocssError } from '../src/engine/refusal';
import type { Mate } from '../src/assembly/mates';
import { dispatchTool, type ChatState } from '../src/chat/tools';
import {
  Robot,
  TRAJECTORY_OPTIMIZATION_REPORT_SCHEMA,
  TRAJECTORY_OPTIMIZATION_TOOL_SCHEMA,
  optimizeRobotTrajectory,
  optimizeRobotTrajectoryAsync,
  recordTrajectoryOptimizationOutcome,
  runTrajectoryOptimizationTool,
  saveOptimizedTrajectoryMotion,
  trajectoryOptimizationOutcomeMetrics,
  verifyOutcomeLedgerRecord,
} from '../src/api';
import { linkBodies, moveTorques } from '../src/robot/dynamics';
import { checkPath, duration, poseAt, readMotions, timedPathOf } from '../src/robot/motion';
import { partsOf, treeOf } from '../src/robot/verbs';
import { viewOf } from '../src/api/robotCore';

const evaluate = async (doc: StudioDoc) => evaluatePart(doc, 1);

async function buildDoc(calls: [string, object][]): Promise<StudioDoc> {
  let state: ChatState = { doc: emptyDoc(), bodies: [] };
  for (const [tool, args] of calls) {
    const res = await dispatchTool(state, tool, args, evaluate);
    assert.ok(!res.isError, res.content);
    state = res.state;
  }
  return state.doc;
}

/** 30x30x200 mm steel link block with Y-axis pivot holes at z=20 and z=180 (~1.3 kg real mass). */
const makeLinkBlock = async () => {
  const raw = await buildDoc([
    ['run_command', { command: 'box', values: { w: 30, d: 30, h: 200, x: 0, y: 0, z: 0 } }],
    ['run_command', { command: 'hole', faces: ['n1.top'], values: { type: 'blind', d: 10, depth: 10, x: 15, y: 15 } }],
    ['run_command', { command: 'hole', faces: ['n1.bottom'], values: { type: 'blind', d: 10, depth: 10, x: 15, y: 15 } }],
    ['run_command', { command: 'hole', faces: ['n1.side2'], values: { d: 10, x: 15, y: 20 } }],
    ['run_command', { command: 'hole', faces: ['n1.side2'], values: { d: 10, x: 15, y: 180 } }],
  ]);
  return { ...raw, bodies: { b1: { material: 'steel' } } };
};

/** 2-link articulated planar steel arm in XZ plane (Y-axis revolute joints with real inertia & gravity coupling). */
async function makeTwoLinkArm(): Promise<{ doc: StudioDoc; bodies: ReturnType<typeof evaluateDoc> extends infer R ? R extends { ok: true; bodies: infer B } ? B : never : never; jointKeys: [string, string] }> {
  const block = await makeLinkBlock();
  const ids = ['l1', 'l2'];
  const mates: Mate[] = [];
  const instances: PartInstance[] = ids.map((id, k) => ({
    id,
    name: id,
    doc: block,
    position: [0, 30 * (k + 1), 160 * (k + 1)],
    rotation: [0, 0, 0],
  }));
  ids.forEach((id, k) => {
    const parent = k ? ids[k - 1] : 'base';
    mates.push(
      { id: `c${k + 1}`, kind: 'concentric', a: { part: parent, face: 'n5.side0' }, b: { part: id, face: 'n4.side0' } },
      { id: `f${k + 1}`, kind: 'coincident', a: { part: parent, face: 'n1.side2' }, b: { part: id, face: 'n1.side0' } },
    );
  });
  const doc: StudioDoc = { ...block, instances, mates };
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok && ev.bodies.length > 0);
  const tree = treeOf(viewOf(doc));
  const keys = tree.joints.filter(j => j.type !== 'fixed' && !j.mimic).map(j => j.key);
  assert.equal(keys.length, 2, `expected 2 revolute joints, got ${keys.join(', ')}`);
  return { doc, bodies: ev.bodies, jointKeys: [keys[0], keys[1]] };
}

test('min_time reduces duration over conservative baseline across multi-segment trapezoid and s-curve paths while strictly honoring live moveTorques limits', async () => {
  const { doc, bodies, jointKeys: [j1, j2] } = await makeTwoLinkArm();
  // Conservative baseline motion (slow deg/s & deg/s^2) over 3 waypoints (2 distinct gravity regimes):
  // Seg 0 swings horizontally through peak gravity; Seg 1 returns toward upright lower-gravity zone.
  const baselineMotion = {
    waypoints: [
      { [j1]: 0, [j2]: 0 },
      { [j1]: 90, [j2]: 45 },
      { [j1]: 160, [j2]: 15 },
    ],
    profile: 'trapezoid' as const,
    limits: {
      [j1]: { velocity: 25, acceleration: 40 },
      [j2]: { velocity: 30, acceleration: 50 },
    },
  };

  const maxTorqueJ1 = 7.0; // N·m — dynamically active above ~4.5 N·m static gravity peak
  const maxTorqueJ2 = 3.0;
  const maxVel = 4.0; // rad/s (~229 deg/s)
  const maxAcc = 12.0; // rad/s^2

  const report = optimizeRobotTrajectory(doc, bodies, {
    motion: baselineMotion,
    objective: 'min_time',
    jointLimits: {
      [j1]: { maxTorqueNm: maxTorqueJ1, maxVelocityRadPerSec: maxVel, maxAccelRadPerSec2: maxAcc },
      [j2]: { maxTorqueNm: maxTorqueJ2, maxVelocityRadPerSec: maxVel, maxAccelRadPerSec2: maxAcc },
    },
  });

  assert.equal(report.schema, TRAJECTORY_OPTIMIZATION_REPORT_SCHEMA);
  assert.equal(report.objective, 'min_time');
  assert.equal(report.comparison.baselineFeasible, true);
  assert.equal(report.comparison.feasible, true);
  assert.equal(report.comparison.improved, true);
  assert.ok(
    report.comparison.optimizedDurationSec < report.comparison.baselineDurationSec * 0.5,
    `expected >50% duration reduction, got ${report.comparison.baselineDurationSec}s -> ${report.comparison.optimizedDurationSec}s`,
  );
  assert.ok(report.comparison.durationDeltaPct < -50);
  assert.ok(report.comparison.toppLowerBoundSec > 0);
  assert.ok(report.comparison.toppLowerBoundSec <= report.comparison.optimizedDurationSec + 1e-3);

  // Independently verify every segment of optimizedTimedPath directly with live moveTorques!
  const view = viewOf(doc);
  const tree = treeOf(view);
  const lb = linkBodies(tree, partsOf(view));
  for (let k = 0; k < report.segmentCount; k++) {
    const segLim = report.optimizedTimedPath.segmentLimits?.[k] ?? report.optimizedTimedPath.limits;
    const mt = moveTorques(
      tree,
      lb,
      report.optimizedTimedPath.waypoints[k],
      report.optimizedTimedPath.waypoints[k + 1],
      'trapezoid',
      key => {
        const l = segLim[key] ?? report.optimizedTimedPath.limits[key];
        return { velocity: l.v, acceleration: l.a };
      },
    );
    assert.ok(mt.joints[j1].peak <= maxTorqueJ1 + 1e-5, `seg ${k} j1 peak ${mt.joints[j1].peak} > ${maxTorqueJ1}`);
    assert.ok(mt.joints[j2].peak <= maxTorqueJ2 + 1e-5, `seg ${k} j2 peak ${mt.joints[j2].peak} > ${maxTorqueJ2}`);
    assert.ok(mt.joints[j1].vPeak <= maxVel + 1e-5);
    assert.ok(mt.joints[j1].aPeak <= maxAcc + 1e-5);
  }

  // Also verify S-curve jerk-limited profile optimization.
  const sCurveReport = optimizeRobotTrajectory(doc, bodies, {
    motion: {
      waypoints: baselineMotion.waypoints,
      profile: 's-curve',
      limits: {
        [j1]: { velocity: 25, acceleration: 40, jerk: 120 },
        [j2]: { velocity: 30, acceleration: 50, jerk: 150 },
      },
    },
    objective: 'min_time',
    jointLimits: {
      [j1]: { maxTorqueNm: maxTorqueJ1, maxVelocityRadPerSec: maxVel, maxAccelRadPerSec2: maxAcc, maxJerkRadPerSec3: 40 },
      [j2]: { maxTorqueNm: maxTorqueJ2, maxVelocityRadPerSec: maxVel, maxAccelRadPerSec2: maxAcc, maxJerkRadPerSec3: 40 },
    },
  });
  assert.equal(sCurveReport.profile, 's-curve');
  assert.equal(sCurveReport.comparison.feasible, true);
  assert.ok(sCurveReport.comparison.optimizedDurationSec < sCurveReport.comparison.baselineDurationSec * 0.6);
  for (const j of sCurveReport.optimized.joints) {
    assert.ok(!j.torqueLimitExceeded);
    assert.ok(j.peakJerk <= 40 + 1e-5);
  }
});

test('infeasible aggressive baseline is repaired to a strictly torque-feasible trajectory without ever violating limits', async () => {
  const { doc, bodies, jointKeys: [j1, j2] } = await makeTwoLinkArm();
  const tightTorqueJ1 = 6.2; // Above static gravity peak (~4.7 N·m), violated by aggressive acceleration
  const tightTorqueJ2 = 2.5;

  const report = optimizeRobotTrajectory(doc, bodies, {
    motion: {
      waypoints: [
        { [j1]: 0, [j2]: 0 },
        { [j1]: 90, [j2]: 30 },
      ],
      profile: 'trapezoid',
      limits: {
        [j1]: { velocity: 300, acceleration: 1800 },
        [j2]: { velocity: 300, acceleration: 1800 },
      },
    },
    objective: 'min_time',
    jointLimits: {
      [j1]: { maxTorqueNm: tightTorqueJ1, maxVelocityRadPerSec: 6.0, maxAccelRadPerSec2: 35.0 },
      [j2]: { maxTorqueNm: tightTorqueJ2, maxVelocityRadPerSec: 6.0, maxAccelRadPerSec2: 35.0 },
    },
  });

  assert.equal(report.comparison.baselineFeasible, false, 'aggressive baseline must violate tight torque limit');
  assert.equal(report.comparison.feasible, true, 'optimized trajectory must be strictly torque-feasible');
  assert.equal(report.comparison.improved, true);
  assert.ok(report.comparison.optimizedPeakTorqueNm <= tightTorqueJ1 + 1e-5);
  assert.ok(report.comparison.optimizedPeakTorqueNm < report.comparison.baselinePeakTorqueNm);
  for (const j of report.optimized.joints) {
    assert.equal(j.torqueLimitExceeded, false);
    assert.ok((j.torqueUtilization ?? 0) <= 1 + 1e-5);
  }
});

test('min_energy, min_peak_torque, and weighted multi-objective measurably reduce energy and peak torque within constraints', async () => {
  const { doc, bodies, jointKeys: [j1, j2] } = await makeTwoLinkArm();
  // Fast feasible baseline with high acceleration (high inertial peak torque & kinetic energy waste).
  const fastBaseline = {
    waypoints: [
      { [j1]: -45, [j2]: -20 },
      { [j1]: 45, [j2]: 40 },
    ],
    profile: 'trapezoid' as const,
    limits: {
      [j1]: { velocity: 220, acceleration: 1400 },
      [j2]: { velocity: 220, acceleration: 1400 },
    },
  };
  const jointLimits = {
    [j1]: { maxTorqueNm: 25.0, maxVelocityRadPerSec: 5.0, maxAccelRadPerSec2: 30.0 },
    [j2]: { maxTorqueNm: 12.0, maxVelocityRadPerSec: 5.0, maxAccelRadPerSec2: 30.0 },
  };

  const minPeak = optimizeRobotTrajectory(doc, bodies, {
    motion: fastBaseline,
    objective: 'min_peak_torque',
    jointLimits,
    maxDurationSec: 2.5,
  });
  assert.equal(minPeak.comparison.feasible, true);
  assert.equal(minPeak.comparison.improved, true);
  assert.ok(
    minPeak.comparison.optimizedPeakTorqueNm < minPeak.comparison.baselinePeakTorqueNm * 0.75,
    `expected >25% peak torque reduction, got ${minPeak.comparison.baselinePeakTorqueNm} -> ${minPeak.comparison.optimizedPeakTorqueNm}`,
  );
  assert.ok(minPeak.comparison.optimizedDurationSec <= 2.5 + 1e-5);

  const minEnergy = optimizeRobotTrajectory(doc, bodies, {
    motion: fastBaseline,
    objective: 'min_energy',
    jointLimits,
    copperLossWeight: 0.05,
    maxDurationSec: 2.5,
  });
  assert.equal(minEnergy.comparison.feasible, true);
  assert.equal(minEnergy.comparison.improved, true);
  assert.ok(
    minEnergy.comparison.optimizedEnergyJ < minEnergy.comparison.baselineEnergyJ * 0.85,
    `expected >15% energy reduction, got ${minEnergy.comparison.baselineEnergyJ} J -> ${minEnergy.comparison.optimizedEnergyJ} J`,
  );
  assert.ok(minEnergy.comparison.optimizedDurationSec <= 2.5 + 1e-5);

  const weighted = optimizeRobotTrajectory(doc, bodies, {
    motion: fastBaseline,
    objective: 'weighted',
    weights: { time: 0.4, energy: 0.3, peakTorque: 0.3 },
    jointLimits,
    copperLossWeight: 0.05,
    maxDurationSec: 2.5,
  });
  assert.equal(weighted.comparison.feasible, true);
  assert.ok(weighted.weights.time > 0 && weighted.weights.energy > 0 && weighted.weights.peakTorque > 0);
  assert.ok(weighted.comparison.optimizedPeakTorqueNm < weighted.comparison.baselinePeakTorqueNm);
});

test('saving optimized profile into robot motion replays exact duration and poses via Robot facade, agent tool runner, and outcome ledger', async () => {
  const { doc, bodies, jointKeys: [j1, j2] } = await makeTwoLinkArm();
  const robot0 = new Robot(doc);
  const basePath = robot0.path(
    [
      { [j1]: 0, [j2]: 0 },
      { [j1]: 75, [j2]: 30 },
      { [j1]: 135, [j2]: 10 },
    ],
    {
      profile: 'trapezoid',
      limits: {
        [j1]: { velocity: 20, acceleration: 35 },
        [j2]: { velocity: 20, acceleration: 35 },
      },
    },
  );
  const robotWithMotion = robot0.withMotion('pick-move', basePath);

  // Optimize saved motion directly through the Robot facade!
  const report = robotWithMotion.optimizeTrajectory({
    motionName: 'pick-move',
    objective: 'min_time',
    jointLimits: {
      [j1]: { maxTorqueNm: 8.0, maxVelocityRadPerSec: 3.5, maxAccelRadPerSec2: 10.0 },
      [j2]: { maxTorqueNm: 3.5, maxVelocityRadPerSec: 3.5, maxAccelRadPerSec2: 10.0 },
    },
  });
  assert.equal(report.comparison.feasible, true);
  assert.ok(report.comparison.optimizedDurationSec < basePath.duration() * 0.5);

  // Persist into robot motion and replay end-to-end!
  const robotOpt = robotWithMotion.withOptimizedMotion('pick-move-opt', report);
  const replayed = robotOpt.motion('pick-move-opt');
  const T = replayed.duration();
  assert.ok(Math.abs(T - report.optimized.durationSec) < 1e-4, `replayed duration ${T} vs report ${report.optimized.durationSec}`);

  const pStart = replayed.poseAt(0);
  const pMid = replayed.poseAt(T * 0.5);
  const pEnd = replayed.poseAt(T);
  assert.ok(Math.abs(pStart[j1] - 0) < 1e-6 && Math.abs(pStart[j2] - 0) < 1e-6);
  assert.ok(Number.isFinite(pMid[j1]) && Number.isFinite(pMid[j2]));
  assert.ok(Math.abs(pEnd[j1] - 135) < 1e-6 && Math.abs(pEnd[j2] - 10) < 1e-6);

  // Verify saved document round-trips through readMotions + timedPathOf + core poseAt/duration!
  const savedDoc = saveOptimizedTrajectoryMotion(robotWithMotion.doc, 'pick-move-opt', report);
  const parsed = readMotions(savedDoc.robot?.motions);
  const savedEntry = parsed?.find(m => m.name === 'pick-move-opt');
  assert.ok(savedEntry && savedEntry.path.segmentLimits && savedEntry.path.segmentLimits.length === 2);
  const tree = treeOf(viewOf(savedDoc));
  const timed = timedPathOf(tree, savedEntry.path);
  assert.ok(Math.abs(duration(timed) - report.optimized.durationSec) < 1e-4);
  const coreMid = poseAt(tree, timed, T * 0.5);
  assert.ok(Number.isFinite(coreMid[j1]) && Number.isFinite(coreMid[j2]));

  // Agent tool runner (#4789-parity surface) + async evaluator + outcome ledger.
  assert.equal(TRAJECTORY_OPTIMIZATION_TOOL_SCHEMA.name, 'optimize_robot_trajectory');
  const toolRes = await runTrajectoryOptimizationTool({
    doc: robotWithMotion.doc,
    bodies,
    evaluate,
    args: {
      motionName: 'pick-move',
      objective: 'min_time',
      jointLimits: {
        [j1]: { maxTorqueNm: 8.0, maxVelocityRadPerSec: 3.5, maxAccelRadPerSec2: 10.0 },
        [j2]: { maxTorqueNm: 3.5, maxVelocityRadPerSec: 3.5, maxAccelRadPerSec2: 10.0 },
      },
      saveAsMotion: 'pick-move-tool',
    },
  });
  assert.equal(toolRes.ok, true);
  if (toolRes.ok) {
    assert.ok(toolRes.updatedDoc);
    assert.equal(toolRes.report.evidenceHash, report.evidenceHash);
    const asyncDirect = await optimizeRobotTrajectoryAsync(robotWithMotion.doc, bodies, evaluate, {
      motionName: 'pick-move',
      objective: 'min_time',
      jointLimits: {
        [j1]: { maxTorqueNm: 8.0, maxVelocityRadPerSec: 3.5, maxAccelRadPerSec2: 10.0 },
        [j2]: { maxTorqueNm: 3.5, maxVelocityRadPerSec: 3.5, maxAccelRadPerSec2: 10.0 },
      },
    });
    assert.deepStrictEqual(asyncDirect, toolRes.report);

    const metrics = trajectoryOptimizationOutcomeMetrics(toolRes.report);
    assert.equal(metrics.feasible, 1);
    const outcome = recordTrajectoryOptimizationOutcome({
      actor: { kind: 'agent', id: 'trajectory-opt-agent' },
      baselineRevision: 'rev-base',
      resultRevision: 'rev-opt',
      report: toolRes.report,
    });
    assert.equal(outcome.verification.valid, true);
    assert.equal(verifyOutcomeLedgerRecord(outcome.record).valid, true);
  }
});

test('strict determinism, input immutability, and fail-closed refusals for infeasible gravity, tight time budget, and malformed inputs', async () => {
  const { doc, bodies, jointKeys: [j1, j2] } = await makeTwoLinkArm();
  const docSnap = structuredClone(doc);
  const opts = {
    waypointsRad: [
      { [j1]: 0, [j2]: 0 },
      { [j1]: Math.PI / 2, [j2]: 0 },
    ],
    profile: 'trapezoid' as const,
    objective: 'min_time' as const,
    jointLimits: {
      [j1]: { maxTorqueNm: 8.0, maxVelocityRadPerSec: 3.0, maxAccelRadPerSec2: 8.0 },
      [j2]: { maxTorqueNm: 4.0, maxVelocityRadPerSec: 3.0, maxAccelRadPerSec2: 8.0 },
    },
  };
  const optsSnap = structuredClone(opts);

  const r1 = optimizeRobotTrajectory(doc, bodies, opts);
  const r2 = optimizeRobotTrajectory(doc, bodies, opts);
  assert.deepStrictEqual(r1, r2, 'optimizer must be strictly bit-exact deterministic');
  assert.deepStrictEqual(doc, docSnap, 'optimizer must not mutate StudioDoc');
  assert.deepStrictEqual(opts, optsSnap, 'optimizer must not mutate options');

  const expectCode = (fn: () => unknown, code: string) => {
    assert.throws(fn, (err: unknown) => {
      assert.ok(err instanceof BarocssError, `expected BarocssError(${code}), got ${String(err)}`);
      assert.equal(err.code, code, `expected ${code}, got ${err.code}: ${err.message}`);
      return true;
    });
  };

  // 1. Static gravity torque exceeds maxTorqueNm (both at waypoint and at interior peak of segment).
  expectCode(() => optimizeRobotTrajectory(doc, bodies, {
    ...opts,
    jointLimits: {
      [j1]: { maxTorqueNm: 0.5, maxVelocityRadPerSec: 3.0, maxAccelRadPerSec2: 8.0 },
      [j2]: { maxTorqueNm: 2.0, maxVelocityRadPerSec: 3.0, maxAccelRadPerSec2: 8.0 },
    },
  }), 'TRAJECTORY_OPT_INFEASIBLE_GRAVITY');

  // Segment from 0 to pi passes through pi/2 where static gravity peaks > 1.0 N·m even though endpoints have 0 gravity!
  expectCode(() => optimizeRobotTrajectory(doc, bodies, {
    waypointsRad: [{ [j1]: 0, [j2]: 0 }, { [j1]: Math.PI, [j2]: 0 }],
    objective: 'min_time',
    jointLimits: {
      [j1]: { maxTorqueNm: 1.0, maxVelocityRadPerSec: 3.0, maxAccelRadPerSec2: 8.0 },
      [j2]: { maxTorqueNm: 2.0, maxVelocityRadPerSec: 3.0, maxAccelRadPerSec2: 8.0 },
    },
  }), 'TRAJECTORY_OPT_INFEASIBLE_GRAVITY');

  // 2. Impossible maxDurationSec budget -> TRAJECTORY_OPT_INFEASIBLE.
  expectCode(() => optimizeRobotTrajectory(doc, bodies, {
    ...opts,
    maxDurationSec: 0.05,
  }), 'TRAJECTORY_OPT_INFEASIBLE');

  // 3. Invalid / non-finite / degenerate inputs -> TRAJECTORY_OPT_INVALID_INPUT.
  expectCode(() => optimizeRobotTrajectory(doc, bodies, { ...opts, waypointsRad: [{ [j1]: 0 }] }), 'TRAJECTORY_OPT_INVALID_INPUT');
  expectCode(() => optimizeRobotTrajectory(doc, bodies, { ...opts, waypointsRad: [{ [j1]: 0, [j2]: 0 }, { [j1]: 0, [j2]: 0 }] }), 'TRAJECTORY_OPT_INVALID_INPUT');
  expectCode(() => optimizeRobotTrajectory(doc, bodies, { ...opts, waypointsRad: [{ [j1]: Number.NaN, [j2]: 0 }, { [j1]: 1, [j2]: 0 }] }), 'TRAJECTORY_OPT_INVALID_INPUT');
  expectCode(() => optimizeRobotTrajectory(doc, bodies, { ...opts, jointLimits: { [j1]: { maxTorqueNm: -1, maxVelocityRadPerSec: 2, maxAccelRadPerSec2: 4 }, [j2]: { maxVelocityRadPerSec: 2, maxAccelRadPerSec2: 4 } } }), 'TRAJECTORY_OPT_INVALID_INPUT');
  expectCode(() => optimizeRobotTrajectory(doc, bodies, { ...opts, jointLimits: { [j1]: { maxTorqueNm: Number.POSITIVE_INFINITY, maxVelocityRadPerSec: 2, maxAccelRadPerSec2: 4 }, [j2]: { maxVelocityRadPerSec: 2, maxAccelRadPerSec2: 4 } } }), 'TRAJECTORY_OPT_INVALID_INPUT');
  expectCode(() => optimizeRobotTrajectory(doc, bodies, { ...opts, jointLimits: { nonexistent_joint: { maxTorqueNm: 5 } } }), 'TRAJECTORY_OPT_INVALID_INPUT');
  expectCode(() => optimizeRobotTrajectory(doc, bodies, { ...opts, objective: 'weighted', weights: { time: 0, energy: 0, peakTorque: 0 } }), 'TRAJECTORY_OPT_INVALID_INPUT');
  expectCode(() => optimizeRobotTrajectory(doc, bodies, { ...opts, torqueSafetyFactor: 1.5 }), 'TRAJECTORY_OPT_INVALID_INPUT');
  expectCode(() => optimizeRobotTrajectory(doc, bodies, { ...opts, profile: 's-curve' }), 'TRAJECTORY_OPT_INVALID_INPUT');

  // Robot with zero joints refuses cleanly.
  const singleBox = rectanglePart(20, 20, 20);
  const singleEv = evaluateDoc(singleBox, 1);
  assert.ok(singleEv.ok);
  expectCode(() => optimizeRobotTrajectory(singleBox, singleEv.bodies, opts), 'TRAJECTORY_OPT_INVALID_INPUT');

  // Agent tool runner returns structured { ok: false, code } without throwing.
  const failTool = await runTrajectoryOptimizationTool({
    doc,
    bodies,
    args: {
      ...opts,
      jointLimits: { [j1]: { maxTorqueNm: 0.2, maxVelocityRadPerSec: 3, maxAccelRadPerSec2: 8 }, [j2]: { maxTorqueNm: 2, maxVelocityRadPerSec: 3, maxAccelRadPerSec2: 8 } },
    },
  });
  assert.equal(failTool.ok, false);
  if (!failTool.ok) assert.equal(failTool.code, 'TRAJECTORY_OPT_INFEASIBLE_GRAVITY');

  // Malformed motion limits, prototype-pollution keys, and persistence guards fail closed with TRAJECTORY_OPT_INVALID_INPUT.
  expectCode(() => optimizeRobotTrajectory(doc, bodies, {
    motion: { waypoints: [{ [j1]: 0 }, { [j1]: 45 }], limits: { [j1]: { velocity: -10, acceleration: 20 } } },
    jointLimits: opts.jointLimits,
  }), 'TRAJECTORY_OPT_INVALID_INPUT');
  // Blocker #3 regression: null / non-object motion.limits entry must throw TRAJECTORY_OPT_INVALID_INPUT (never raw TypeError).
  expectCode(() => optimizeRobotTrajectory(doc, bodies, {
    motion: { waypoints: [{ [j1]: 0 }, { [j1]: 45 }], limits: { [j1]: null as unknown as { velocity: number; acceleration: number } } },
    jointLimits: opts.jointLimits,
  }), 'TRAJECTORY_OPT_INVALID_INPUT');
  expectCode(() => optimizeRobotTrajectory(doc, bodies, {
    motion: { waypoints: [{ [j1]: 0 }, { [j1]: 45 }], segmentLimits: [{ [j1]: 'bad' as unknown as { velocity: number; acceleration: number } }] },
    jointLimits: opts.jointLimits,
  }), 'TRAJECTORY_OPT_INVALID_INPUT');
  // Blocker #1 regression: JSON.parse('{"__proto__":0.5}') must NOT silently drop __proto__ in waypointsRad or motion.waypoints!
  expectCode(() => optimizeRobotTrajectory(doc, bodies, {
    waypointsRad: [JSON.parse('{"__proto__":0.5}') as Record<string, number>, { [j1]: 0.5 }],
    jointLimits: opts.jointLimits,
  }), 'TRAJECTORY_OPT_INVALID_INPUT');
  expectCode(() => optimizeRobotTrajectory(doc, bodies, {
    motion: { waypoints: [JSON.parse('{"__proto__":15}') as Record<string, number>, { [j1]: 45 }] },
    jointLimits: opts.jointLimits,
  }), 'TRAJECTORY_OPT_INVALID_INPUT');
  expectCode(() => optimizeRobotTrajectory(doc, bodies, {
    waypointsRad: [{ [j1]: 0 }, { [j1]: 0.5 }],
    jointLimits: JSON.parse('{"__proto__":{"maxTorqueNm":5}}'),
  }), 'TRAJECTORY_OPT_INVALID_INPUT');
  expectCode(() => saveOptimizedTrajectoryMotion(doc, '   ', r1), 'TRAJECTORY_OPT_INVALID_INPUT');
  expectCode(() => saveOptimizedTrajectoryMotion(null as unknown as StudioDoc, 'm', r1), 'TRAJECTORY_OPT_INVALID_INPUT');
});

test('coupled non-moving joint torque limit, torqueSafetyFactor utilization, and stationary-plus-moving multi-segment paths', async () => {
  const { doc, bodies, jointKeys: [j1, j2] } = await makeTwoLinkArm();

  // 1. j1 stays stationary at 90 deg (horizontal) while j2 swings aggressively -> j1 dynamic coupling torque
  // MUST be respected even though dq[j1] === 0!
  const coupled = optimizeRobotTrajectory(doc, bodies, {
    waypointsRad: [
      { [j1]: Math.PI / 2, [j2]: 0 },
      { [j1]: Math.PI / 2, [j2]: Math.PI / 2 },
    ],
    objective: 'min_time',
    jointLimits: {
      [j1]: { maxTorqueNm: 5.5, maxVelocityRadPerSec: 4.0, maxAccelRadPerSec2: 20.0 },
      [j2]: { maxTorqueNm: 8.0, maxVelocityRadPerSec: 6.0, maxAccelRadPerSec2: 40.0 },
    },
  });
  assert.equal(coupled.comparison.feasible, true);
  const j1Res = coupled.optimized.joints.find(j => j.jointKey === j1)!;
  assert.ok(j1Res.peakTorqueNm <= 5.5 + 1e-5, `stationary coupled j1 peak ${j1Res.peakTorqueNm} > 5.5 Nm`);
  assert.equal(j1Res.torqueLimitExceeded, false);

  // 2. torqueSafetyFactor = 0.80 caps peak torque at 80% of rated maxTorqueNm and reports utilization = peak / maxTorqueNm <= 0.80.
  const safety = optimizeRobotTrajectory(doc, bodies, {
    waypointsRad: [
      { [j1]: 0, [j2]: 0 },
      { [j1]: Math.PI / 2, [j2]: Math.PI / 4 },
    ],
    objective: 'min_time',
    torqueSafetyFactor: 0.8,
    jointLimits: {
      [j1]: { maxTorqueNm: 7.5, maxVelocityRadPerSec: 4.0, maxAccelRadPerSec2: 20.0 },
      [j2]: { maxTorqueNm: 4.0, maxVelocityRadPerSec: 4.0, maxAccelRadPerSec2: 20.0 },
    },
  });
  assert.equal(safety.comparison.feasible, true);
  const sJ1 = safety.optimized.joints.find(j => j.jointKey === j1)!;
  assert.ok(sJ1.peakTorqueNm <= 7.5 * 0.8 + 1e-5, `expected peak <= 6.0 Nm, got ${sJ1.peakTorqueNm}`);
  assert.ok(Math.abs((sJ1.torqueUtilization ?? 0) - sJ1.peakTorqueNm / 7.5) < 1e-4);
  assert.ok((sJ1.torqueUtilization ?? 1) <= 0.8 + 1e-4);

  // 3. Path with an initial stationary dwell segment followed by a moving segment.
  const withStationary = optimizeRobotTrajectory(doc, bodies, {
    waypointsRad: [
      { [j1]: 0, [j2]: 0 },
      { [j1]: 0, [j2]: 0 },
      { [j1]: Math.PI / 3, [j2]: Math.PI / 6 },
    ],
    objective: 'min_time',
    jointLimits: {
      [j1]: { maxTorqueNm: 8.0, maxVelocityRadPerSec: 3.0, maxAccelRadPerSec2: 10.0 },
      [j2]: { maxTorqueNm: 4.0, maxVelocityRadPerSec: 3.0, maxAccelRadPerSec2: 10.0 },
    },
  });
  assert.equal(withStationary.comparison.feasible, true);
  assert.equal(withStationary.optimized.segments[0].stationary, true);
  assert.equal(withStationary.optimized.segments[0].durationSec, 0);
  assert.ok(withStationary.optimized.segments[1].durationSec > 0);
  const saved = saveOptimizedTrajectoryMotion(doc, 'dwell-move', withStationary);
  const rb = new Robot(saved);
  assert.ok(Math.abs(rb.motion('dwell-move').duration() - withStationary.optimized.durationSec) < 1e-4);

  // Blocker #2 regression: JSON round-trip of stationary+moving optimizedTimedPath and optimizedMotion
  // must preserve checkPath / duration / poseAt cleanly (and tolerate legacy null segmentLimits entries).
  const tree = treeOf(viewOf(doc));
  const rtTimed = JSON.parse(JSON.stringify(withStationary.optimizedTimedPath));
  assert.deepEqual(checkPath(tree, rtTimed), []);
  assert.ok(Math.abs(duration(rtTimed) - withStationary.optimized.durationSec) < 1e-4);
  const rtPose = poseAt(tree, rtTimed, withStationary.optimized.durationSec * 0.5);
  assert.ok(Number.isFinite(rtPose[j1]) && Number.isFinite(rtPose[j2]));

  const withNullSeg = { ...rtTimed, segmentLimits: [null, rtTimed.segmentLimits[1]] };
  assert.deepEqual(checkPath(tree, withNullSeg), []);
  assert.ok(Math.abs(duration(withNullSeg) - withStationary.optimized.durationSec) < 1e-4);
});
