import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyDoc } from '../src/engine/doc';
import {
  COOPERATIVE_SEQUENCE_REFUSAL_CODES,
  COOPERATIVE_SEQUENCE_REPORT_SCHEMA,
  declareCooperativeSequence,
  readRobot,
  validateCooperativeSequence,
  verifyCooperativeSequence,
  type CooperativeTaskSequence,
  type CooperativeWorkcellSpec,
  type JointTree,
} from '../src/robot';

function makeTwoRobotWorkcell(): CooperativeWorkcellSpec {
  return {
    robots: [
      {
        id: 'robot_a',
        tool: 'gripper_a',
        initialPose: { position: [0, 0, 110] },
        box: { size: [16, 16, 16] },
      },
      {
        id: 'robot_b',
        tool: 'clamp_b',
        initialPose: { position: [220, 20, 75] },
        box: { size: [16, 16, 16] },
      },
    ],
    parts: [
      {
        id: 'bracket',
        initialPose: { position: [0, 0, 20] },
        massKg: 0.5,
        box: { size: [30, 20, 20] }, // occupies z in [10, 30] when centered at z=20
      },
    ],
    obstacles: [
      {
        id: 'divider_wall',
        pose: { position: [60, 0, 20] },
        box: { size: [12, 120, 40] }, // z in [0, 40]
      },
      {
        id: 'fixture_table',
        pose: { position: [180, 0, 5] },
        box: { size: [60, 60, 10] }, // top surface at z = 10 -> flush with bracket bottom at z = 10 when placed!
      },
    ],
  };
}

function makePickHandoffFixSequence(): CooperativeTaskSequence {
  return {
    version: 1,
    id: 'pick-move-handoff-fix',
    name: 'Dual-robot pick, lift over wall, handoff, and flush fixture placement',
    robots: ['robot_a', 'robot_b'],
    steps: [
      {
        id: 'a_approach_pick',
        robot: 'robot_a',
        tool: 'gripper_a',
        // Gripper sits cleanly above bracket top face (bracket z=[10,30], gripper center z=40 -> z=[32,48])
        targetPose: { position: [0, 0, 40] },
        graspEvents: [
          {
            action: 'attach',
            part: 'bracket',
            gripForceN: 40,
            frictionCoeff: 0.35,
            minSafetyMargin: 2.0,
          },
        ],
        criteria: { maxPositionErrorMm: 0.5, zeroInterference: true, maintainGrasp: true },
      },
      {
        id: 'a_lift',
        robot: 'robot_a',
        tool: 'gripper_a',
        dependsOn: ['a_approach_pick'],
        targetPose: { position: [0, 0, 95] }, // bracket now at z=75 (bottom z=65 > wall top z=40)
        criteria: { maxPositionErrorMm: 0.5, zeroInterference: true, maintainGrasp: true },
      },
      {
        id: 'a_carry_to_handoff',
        robot: 'robot_a',
        tool: 'gripper_a',
        dependsOn: ['a_lift'],
        targetPose: { position: [120, 0, 95] }, // carries bracket cleanly over divider_wall at x=60
        sync: { emitSignals: ['part_at_handoff'] },
        criteria: { maxPositionErrorMm: 0.5, zeroInterference: true, maintainGrasp: true },
      },
      {
        id: 'b_engage_handoff',
        robot: 'robot_b',
        tool: 'clamp_b',
        dependsOn: ['a_carry_to_handoff'],
        sync: { waitForSignals: ['part_at_handoff'] },
        // Clamp approaches cleanly along +Y side (bracket y=[-10,10], clamp center y=20 -> y=[12,28])
        targetPose: { position: [120, 20, 75] },
        graspEvents: [
          {
            action: 'attach',
            part: 'bracket',
            gripForceN: 50,
            frictionCoeff: 0.35,
            minSafetyMargin: 2.0,
          },
        ],
        criteria: { maxPositionErrorMm: 0.5, zeroInterference: true, maintainGrasp: true },
      },
      {
        id: 'a_release_and_retract',
        robot: 'robot_a',
        tool: 'gripper_a',
        dependsOn: ['b_engage_handoff'],
        targetPose: { position: [120, 0, 95] },
        graspEvents: [{ action: 'detach', part: 'bracket' }],
        sync: { emitSignals: ['a_released'] },
        criteria: { maxPositionErrorMm: 0.5, zeroInterference: true, maintainGrasp: true },
      },
      {
        id: 'a_clear_zone',
        robot: 'robot_a',
        tool: 'gripper_a',
        dependsOn: ['a_release_and_retract'],
        targetPose: { position: [0, 0, 110] },
        criteria: { maxPositionErrorMm: 0.5, zeroInterference: true },
      },
      {
        id: 'b_place_on_fixture',
        robot: 'robot_b',
        tool: 'clamp_b',
        dependsOn: ['a_release_and_retract'],
        sync: { waitForSignals: ['a_released'] },
        // Moves bracket to [180, 0, 20] resting exact flush on fixture_table top z=10 (0.000 mm gap, zero false positive!)
        targetPose: { position: [180, 20, 20] },
        criteria: { maxPositionErrorMm: 0.5, zeroInterference: true, maintainGrasp: true },
      },
      {
        id: 'b_release_fixed',
        robot: 'robot_b',
        tool: 'clamp_b',
        dependsOn: ['b_place_on_fixture'],
        targetPose: { position: [180, 20, 20] },
        graspEvents: [{ action: 'detach', part: 'bracket' }],
        criteria: { maxPositionErrorMm: 0.5, zeroInterference: true },
      },
    ],
  };
}

test('2-robot pick -> move over wall -> handoff -> fix sequence passes all steps with rigid grasp tracking', () => {
  const workcell = makeTwoRobotWorkcell();
  const seq = makePickHandoffFixSequence();

  const report = verifyCooperativeSequence(seq, workcell);
  assert.equal(report.schema, COOPERATIVE_SEQUENCE_REPORT_SCHEMA);
  assert.equal(report.ok, true, JSON.stringify(report.stepVerdicts.filter(v => v.status === 'FAIL'), null, 2));
  assert.equal(report.status, 'PASS');
  assert.equal(report.passedSteps, seq.steps.length);
  assert.equal(report.failedSteps, 0);
  assert.equal(report.firstFailedStepId, null);
  assert.deepEqual(report.finalAttachedParts, {});
  assert.deepEqual(report.emittedSignals, ['a_released', 'part_at_handoff']);

  // Verify grasp handoff state transitions step-by-step
  assert.deepEqual(report.stepVerdicts[0].attachedParts, { bracket: ['gripper_a'] });
  assert.deepEqual(report.stepVerdicts[3].attachedParts, { bracket: ['clamp_b', 'gripper_a'] });
  assert.deepEqual(report.stepVerdicts[4].attachedParts, { bracket: ['clamp_b'] });
  assert.deepEqual(report.stepVerdicts[7].attachedParts, {});
  assert.ok(report.stepVerdicts[0].graspChecks[0].achievedMargin! > 2.8);
});

test('intentionally misaligned pose fails exact target step with POSITION_ERROR_EXCEEDED and ORIENTATION_ERROR_EXCEEDED', () => {
  const workcell = makeTwoRobotWorkcell();
  const base = makePickHandoffFixSequence();
  const mutated: CooperativeTaskSequence = {
    ...base,
    steps: base.steps.map(s =>
      s.id === 'b_place_on_fixture'
        ? {
            ...s,
            commandPose: { position: [186.5, 20, 20], rotationDeg: [0, 0, 12] },
            targetPose: { position: [180, 20, 20], rotationDeg: [0, 0, 0] },
            criteria: { maxPositionErrorMm: 1.0, maxOrientationErrorDeg: 2.0, zeroInterference: true },
          }
        : s,
    ),
  };

  const report = verifyCooperativeSequence(mutated, workcell);
  assert.equal(report.ok, false);
  assert.equal(report.status, 'FAIL');
  assert.equal(report.firstFailedStepId, 'b_place_on_fixture');

  const failedStep = report.stepVerdicts.find(v => v.stepId === 'b_place_on_fixture')!;
  assert.equal(failedStep.status, 'FAIL');
  assert.ok(Math.abs((failedStep.positionErrorMm ?? 0) - 6.5) < 1e-5);
  assert.ok(Math.abs((failedStep.orientationErrorDeg ?? 0) - 12) < 1e-5);
  assert.deepEqual(
    failedStep.failures.map(f => f.code).sort(),
    ['ORIENTATION_ERROR_EXCEEDED', 'POSITION_ERROR_EXCEEDED'],
  );
  // Prior steps still pass cleanly
  assert.equal(report.stepVerdicts[0].status, 'PASS');
  assert.equal(report.stepVerdicts[2].status, 'PASS');
});

test('rigidly attached grasped part interference is caught during transport (even when gripper clears obstacle)', () => {
  // Gripper moves at z=75 (far above obstacle top z=55), but carries a tall/wide bar hanging down at z=35!
  const workcell: CooperativeWorkcellSpec = {
    robots: [
      { id: 'robot_a', tool: 'gripper_a', initialPose: { position: [0, 0, 75] }, box: { size: [12, 12, 12] } },
    ],
    parts: [
      // Wide along Y (100 mm), thin along X (16 mm), sitting at z=35 (occupies z=[25,45])
      { id: 'long_bar', initialPose: { position: [0, 0, 35] }, massKg: 0.4, box: { size: [16, 100, 20] } },
    ],
    obstacles: [
      // Two narrow gate posts at x=80, y=±45 (80 mm gap along Y -> 100 mm bar hits posts unless rotated 90°!)
      { id: 'post_pos', pose: { position: [80, 45, 35] }, box: { size: [20, 10, 40] } },
      { id: 'post_neg', pose: { position: [80, -45, 35] }, box: { size: [20, 10, 40] } },
    ],
  };

  const collidingSeq: CooperativeTaskSequence = {
    version: 1,
    id: 'carry-through-gate-fail',
    steps: [
      {
        id: 'pick_bar',
        robot: 'robot_a',
        targetPose: { position: [0, 0, 75] },
        graspEvents: [{ action: 'attach', part: 'long_bar' }],
      },
      {
        id: 'carry_straight',
        robot: 'robot_a',
        dependsOn: ['pick_bar'],
        targetPose: { position: [160, 0, 75] },
        criteria: { zeroInterference: true },
      },
    ],
  };

  const failReport = verifyCooperativeSequence(collidingSeq, workcell, { samplesPerStep: 17 });
  assert.equal(failReport.ok, false);
  assert.equal(failReport.status, 'FAIL');
  assert.equal(failReport.firstFailedStepId, 'carry_straight');
  const carryVerdict = failReport.stepVerdicts[1];
  assert.equal(carryVerdict.failures[0].code, 'INTERFERENCE');
  assert.ok(
    carryVerdict.interferences.some(f => f.pair.includes('part:long_bar') && (f.pair.includes('obstacle:post_pos') || f.pair.includes('obstacle:post_neg'))),
    `expected attached part:long_bar vs gate post interference, got ${JSON.stringify(carryVerdict.interferences)}`,
  );

  // Rotating gripper 90° around Z rotates the rigidly attached bar so its 16 mm width fits cleanly through the 80 mm gate!
  const rotatedClearSeq: CooperativeTaskSequence = {
    version: 1,
    id: 'carry-through-gate-rotated-pass',
    steps: [
      {
        id: 'pick_bar',
        robot: 'robot_a',
        targetPose: { position: [0, 0, 75], rotationDeg: [0, 0, 0] },
        graspEvents: [{ action: 'attach', part: 'long_bar' }],
      },
      {
        id: 'rotate_90',
        robot: 'robot_a',
        dependsOn: ['pick_bar'],
        targetPose: { position: [0, 0, 75], rotationDeg: [0, 0, 90] },
        criteria: { zeroInterference: true },
      },
      {
        id: 'carry_rotated',
        robot: 'robot_a',
        dependsOn: ['rotate_90'],
        targetPose: { position: [160, 0, 75], rotationDeg: [0, 0, 90] },
        criteria: { zeroInterference: true },
      },
    ],
  };
  const passReport = verifyCooperativeSequence(rotatedClearSeq, workcell, { samplesPerStep: 17 });
  assert.equal(passReport.ok, true, JSON.stringify(passReport.stepVerdicts, null, 2));
  assert.equal(passReport.status, 'PASS');
});

test('refuses prerequisite order violations, dependency cycles, signal errors, and timing races', () => {
  const workcell = makeTwoRobotWorkcell();

  // 1. Prerequisite appears later in declared step list
  const outOfOrder: CooperativeTaskSequence = {
    version: 1,
    id: 'out-of-order',
    steps: [
      { id: 'step_place', robot: 'robot_b', dependsOn: ['step_pick'], targetPose: { position: [180, 0, 110] } },
      { id: 'step_pick', robot: 'robot_a', targetPose: { position: [0, 0, 110] } },
    ],
  };
  const rOrder = verifyCooperativeSequence(outOfOrder, workcell);
  assert.equal(rOrder.status, 'REFUSED');
  assert.equal(rOrder.refusal?.code, COOPERATIVE_SEQUENCE_REFUSAL_CODES.PREREQUISITE_ORDER_VIOLATION);
  assert.equal(rOrder.refusal?.stepId, 'step_place');

  // 2. Dependency cycle
  const cyclic: CooperativeTaskSequence = {
    version: 1,
    id: 'cyclic',
    steps: [
      { id: 's1', robot: 'robot_a', dependsOn: ['s2'], targetPose: { position: [0, 0, 110] } },
      { id: 's2', robot: 'robot_b', dependsOn: ['s1'], targetPose: { position: [220, 0, 110] } },
    ],
  };
  const rCycle = validateCooperativeSequence(cyclic);
  assert.equal(rCycle.ok, false);
  assert.equal(rCycle.refusal?.code, COOPERATIVE_SEQUENCE_REFUSAL_CODES.DEPENDENCY_CYCLE);

  // 3. Unsatisfied signal & out-of-order signal
  const missingSig: CooperativeTaskSequence = {
    version: 1,
    id: 'missing-sig',
    steps: [
      { id: 's1', robot: 'robot_a', sync: { waitForSignals: ['never_emitted'] }, targetPose: { position: [0, 0, 110] } },
    ],
  };
  assert.equal(validateCooperativeSequence(missingSig).refusal?.code, COOPERATIVE_SEQUENCE_REFUSAL_CODES.UNSATISFIED_SIGNAL);

  const lateSig: CooperativeTaskSequence = {
    version: 1,
    id: 'late-sig',
    steps: [
      { id: 's1', robot: 'robot_b', sync: { waitForSignals: ['go'] }, targetPose: { position: [220, 0, 110] } },
      { id: 's2', robot: 'robot_a', sync: { emitSignals: ['go'] }, targetPose: { position: [0, 0, 110] } },
    ],
  };
  assert.equal(validateCooperativeSequence(lateSig).refusal?.code, COOPERATIVE_SEQUENCE_REFUSAL_CODES.SIGNAL_ORDER_VIOLATION);

  // 4. Explicit startTimeSec violates prerequisite completion time
  const raceTiming: CooperativeTaskSequence = {
    version: 1,
    id: 'race-timing',
    steps: [
      { id: 's1', robot: 'robot_a', startTimeSec: 0, durationSec: 2, targetPose: { position: [50, 0, 110] } },
      { id: 's2', robot: 'robot_b', dependsOn: ['s1'], startTimeSec: 1, durationSec: 1, targetPose: { position: [150, 0, 110] } },
    ],
  };
  assert.equal(validateCooperativeSequence(raceTiming).refusal?.code, COOPERATIVE_SEQUENCE_REFUSAL_CODES.SYNC_RACE_VIOLATION);
});

test('unsynchronized concurrent robot movement catches SYNC_COLLISION; adding signal synchronization resolves it', () => {
  const workcell: CooperativeWorkcellSpec = {
    robots: [
      { id: 'robot_a', tool: 'tool_a', initialPose: { position: [0, 0, 50] }, box: { size: [24, 24, 24] } },
      { id: 'robot_b', tool: 'tool_b', initialPose: { position: [100, 0, 50] }, box: { size: [24, 24, 24] } },
    ],
  };

  // Both robots cross [50, 0, 50] during [0s, 2s] without waiting for each other!
  const unsynced: CooperativeTaskSequence = {
    version: 1,
    id: 'unsynced-cross',
    steps: [
      { id: 'a_enter_and_leave', robot: 'robot_a', startTimeSec: 0, durationSec: 2, targetPose: { position: [100, 0, 50] } },
      { id: 'b_enter_early', robot: 'robot_b', startTimeSec: 0, durationSec: 2, targetPose: { position: [0, 0, 50] } },
    ],
  };
  const crash = verifyCooperativeSequence(unsynced, workcell, { samplesPerStep: 17 });
  assert.equal(crash.ok, false);
  assert.equal(crash.status, 'FAIL');
  assert.ok(
    crash.stepVerdicts.some(v => v.failures.some(f => f.code === 'SYNC_COLLISION')),
    `expected SYNC_COLLISION, got ${JSON.stringify(crash.stepVerdicts)}`,
  );

  // Synchronized via signal: Robot A clears to [0, 60, 50] and emits 'shared_clear', then Robot B enters!
  const synced: CooperativeTaskSequence = {
    version: 1,
    id: 'synced-cross',
    steps: [
      { id: 'a_move_aside', robot: 'robot_a', durationSec: 1, targetPose: { position: [0, 60, 50] }, sync: { emitSignals: ['shared_clear'] } },
      { id: 'b_enter_after_signal', robot: 'robot_b', durationSec: 1, sync: { waitForSignals: ['shared_clear'] }, targetPose: { position: [0, 0, 50] } },
    ],
  };
  const clean = verifyCooperativeSequence(synced, workcell, { samplesPerStep: 17 });
  assert.equal(clean.ok, true, JSON.stringify(clean.stepVerdicts));
  assert.equal(clean.status, 'PASS');
});

test('diagnoses insufficient grasp force safety margin, invalid detach, and torn dual-grasp handoff', () => {
  const workcell: CooperativeWorkcellSpec = {
    robots: [
      { id: 'robot_a', tool: 'gripper_a', initialPose: { position: [0, 0, 40] }, box: { size: [12, 12, 12] } },
      { id: 'robot_b', tool: 'gripper_b', initialPose: { position: [40, 0, 40] }, box: { size: [12, 12, 12] } },
    ],
    parts: [
      { id: 'heavy_block', initialPose: { position: [0, 0, 15] }, massKg: 2.0, box: { size: [20, 20, 20] } },
    ],
  };

  // 1. Insufficient grasp force margin (40 N * 0.3 = 12 N capacity vs 2.0 * 9.80665 = 19.613 N load -> margin 0.6118 < 2.0)
  const weakGrasp: CooperativeTaskSequence = {
    version: 1,
    id: 'weak-grasp',
    steps: [
      {
        id: 'grasp_heavy',
        robot: 'robot_a',
        targetPose: { position: [0, 0, 40] },
        graspEvents: [{ action: 'attach', part: 'heavy_block', gripForceN: 40, frictionCoeff: 0.3, minSafetyMargin: 2.0 }],
      },
    ],
  };
  const weakReport = verifyCooperativeSequence(weakGrasp, workcell);
  assert.equal(weakReport.ok, false);
  assert.equal(weakReport.stepVerdicts[0].failures[0].code, 'GRASP_MARGIN_INSUFFICIENT');
  const diag = weakReport.stepVerdicts[0].graspChecks[0];
  assert.equal(diag.ok, false);
  assert.ok(diag.achievedMargin! < 0.65 && diag.achievedMargin! > 0.58);

  // 2. Detaching unheld part
  const badDetach: CooperativeTaskSequence = {
    version: 1,
    id: 'bad-detach',
    steps: [
      { id: 'drop_unheld', robot: 'robot_b', targetPose: { position: [40, 0, 40] }, graspEvents: [{ action: 'detach', part: 'heavy_block' }] },
    ],
  };
  const detachReport = verifyCooperativeSequence(badDetach, workcell);
  assert.equal(detachReport.ok, false);
  assert.equal(detachReport.stepVerdicts[0].failures[0].code, 'GRASP_NOT_HELD');

  // 3. Torn dual-grasp handoff (both A and B attach, then A pulls away without detaching)
  const tornHandoff: CooperativeTaskSequence = {
    version: 1,
    id: 'torn-handoff',
    steps: [
      {
        id: 'a_grab',
        robot: 'robot_a',
        targetPose: { position: [0, 0, 40] },
        graspEvents: [{ action: 'attach', part: 'heavy_block', gripForceN: 200, frictionCoeff: 0.3, minSafetyMargin: 2.0 }],
      },
      {
        id: 'b_grab',
        robot: 'robot_b',
        dependsOn: ['a_grab'],
        targetPose: { position: [20, 0, 40] },
        graspEvents: [{ action: 'attach', part: 'heavy_block', gripForceN: 200, frictionCoeff: 0.3, minSafetyMargin: 2.0 }],
      },
      {
        id: 'a_yank_without_release',
        robot: 'robot_a',
        dependsOn: ['b_grab'],
        targetPose: { position: [-30, 0, 40] },
        criteria: { maintainGrasp: true },
      },
    ],
  };
  const tornReport = verifyCooperativeSequence(tornHandoff, workcell);
  assert.equal(tornReport.ok, false);
  assert.equal(tornReport.firstFailedStepId, 'a_yank_without_release');
  assert.ok(tornReport.stepVerdicts[2].failures.some(f => f.code === 'GRASP_HANDOFF_TORN'));
});

test('supports real JointTree FK evaluation, rejects NaN/prototype keys, and round-trips through StudioDoc', () => {
  // Simple 1-DOF revolute arm rotating about Z at origin, with TCP frame at [100, 0, 0] at q=0
  const armTree: JointTree = {
    version: 1,
    base: 'base',
    links: [
      { id: 'base', part: 'base', name: 'Base' },
      { id: 'link1', part: 'link1', name: 'Link1' },
    ],
    joints: [
      {
        key: 'j1',
        type: 'revolute',
        parent: 'base',
        child: 'link1',
        origin: [0, 0, 0],
        axis: [0, 0, 1],
        limit: { lower: -Math.PI, upper: Math.PI },
        mates: [],
      },
    ],
    loops: [],
    couplings: [],
    problems: [],
    notes: [],
    frames: [
      {
        name: 'tcp',
        link: 'link1',
        kind: 'tool',
        position: [100, 0, 0],
        rotation: [0, 0, 0],
        R: [1, 0, 0, 0, 1, 0, 0, 0, 1],
        o: [100, 0, 0],
      },
    ],
  };

  const workcell: CooperativeWorkcellSpec = {
    robots: [{ id: 'arm', tool: 'tcp', tree: armTree, initialJoints: { j1: 0 } }],
  };

  // At j1 = 90°, TCP moves from [100, 0, 0] to [0, 100, 0]
  const fkSeq: CooperativeTaskSequence = {
    version: 1,
    id: 'fk-verify',
    steps: [
      {
        id: 'rotate_90_ok',
        robot: 'arm',
        tool: 'tcp',
        joints: { j1: 90 },
        targetPose: { position: [0, 100, 0] },
        criteria: { maxPositionErrorMm: 1e-3 },
      },
      {
        id: 'rotate_90_misaligned',
        robot: 'arm',
        tool: 'tcp',
        dependsOn: ['rotate_90_ok'],
        joints: { j1: 80 },
        targetPose: { position: [0, 100, 0] },
        criteria: { maxPositionErrorMm: 1.0 },
      },
    ],
  };
  const fkReport = verifyCooperativeSequence(fkSeq, workcell);
  assert.equal(fkReport.stepVerdicts[0].status, 'PASS');
  assert.ok((fkReport.stepVerdicts[0].positionErrorMm ?? 1) < 1e-5);
  assert.equal(fkReport.stepVerdicts[1].status, 'FAIL');
  assert.equal(fkReport.firstFailedStepId, 'rotate_90_misaligned');
  assert.equal(fkReport.stepVerdicts[1].failures[0].code, 'POSITION_ERROR_EXCEEDED');

  // Adversarial NaN & prototype-key guards
  const nanSeq: CooperativeTaskSequence = {
    version: 1,
    id: 'nan-seq',
    steps: [{ id: 's1', robot: 'arm', targetPose: { position: [Number.NaN, 0, 0] } }],
  };
  assert.equal(validateCooperativeSequence(nanSeq).refusal?.code, COOPERATIVE_SEQUENCE_REFUSAL_CODES.NON_FINITE_VALUE);

  const protoSeq: CooperativeTaskSequence = {
    version: 1,
    id: '__proto__',
    steps: [{ id: 's1', robot: 'arm', targetPose: { position: [0, 0, 0] } }],
  };
  assert.equal(validateCooperativeSequence(protoSeq).refusal?.code, COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE);

  // StudioDoc persistence & readRobot roundtrip
  const doc0 = emptyDoc();
  const declared = declareCooperativeSequence(doc0, fkSeq);
  assert.equal(declared.ok, true);
  if (declared.ok) {
    assert.equal(doc0.robot, undefined, 'declareCooperativeSequence must not mutate input doc');
    const roundTripped = readRobot(declared.doc.robot);
    assert.equal(roundTripped.cooperativeSequences?.length, 1);
    assert.equal(roundTripped.cooperativeSequences?.[0].id, 'fk-verify');
  }
});

test('R2 security & temporal causality: samplesPerStep NaN refusal, malformed inputs, __proto__ keys, and concurrent carry+detach', () => {
  const workcell: CooperativeWorkcellSpec = {
    robots: [
      { id: 'robot_a', tool: 'gripper_a', initialPose: { position: [0, 0, 40] }, box: { size: [16, 16, 16] } },
      { id: 'robot_b', tool: 'tool_b', initialPose: { position: [260, 0, 20] }, box: { size: [16, 16, 16] } },
    ],
    parts: [
      { id: 'p1', initialPose: { position: [0, 0, 20] }, massKg: 0.3, box: { size: [20, 20, 20] } },
    ],
  };

  // Blocker #1: samplesPerStep NaN / non-integer / < 2 and handoffConsistencyTolMm NaN / <= 0 must fail closed (REFUSED)
  const collidingSeq: CooperativeTaskSequence = {
    version: 1,
    id: 'collision-probe',
    steps: [
      { id: 's1', robot: 'robot_a', targetPose: { position: [260, 0, 20] } },
    ],
  };
  for (const badOpts of [
    { samplesPerStep: Number.NaN },
    { samplesPerStep: Number.POSITIVE_INFINITY },
    { samplesPerStep: 1 },
    { samplesPerStep: 3.5 },
    { handoffConsistencyTolMm: Number.NaN },
    { handoffConsistencyTolMm: 0 },
    { handoffConsistencyTolMm: -1 },
  ]) {
    const r = verifyCooperativeSequence(collidingSeq, workcell, badOpts);
    assert.equal(r.status, 'REFUSED', `expected REFUSED for ${JSON.stringify(badOpts)}`);
    assert.equal(r.refusal?.code, COOPERATIVE_SEQUENCE_REFUSAL_CODES.NON_FINITE_VALUE);
  }

  // Blocker #2: malformed null/non-object/string inputs never throw TypeError or iterate string characters
  assert.equal(
    verifyCooperativeSequence(collidingSeq, null as unknown as CooperativeWorkcellSpec).status,
    'REFUSED',
  );
  assert.equal(
    verifyCooperativeSequence(collidingSeq, { robots: 'bad' } as unknown as CooperativeWorkcellSpec).status,
    'REFUSED',
  );
  assert.equal(
    verifyCooperativeSequence(collidingSeq, { robots: [null] } as unknown as CooperativeWorkcellSpec).status,
    'REFUSED',
  );
  assert.equal(
    verifyCooperativeSequence(collidingSeq, { robots: workcell.robots, parts: 'bad' } as unknown as CooperativeWorkcellSpec).status,
    'REFUSED',
  );
  assert.equal(
    verifyCooperativeSequence(collidingSeq, { robots: workcell.robots, obstacles: [null] } as unknown as CooperativeWorkcellSpec).status,
    'REFUSED',
  );
  for (const malformedSeq of [
    { version: 1, id: 'm1', robots: 'robot_a', steps: [{ id: 's1', robot: 'robot_a' }] },
    { version: 1, id: 'm2', steps: [{ id: 's1', robot: 'robot_a', criteria: null }] },
    { version: 1, id: 'm3', steps: [{ id: 's1', robot: 'robot_a', graspEvents: 'bad' }] },
    { version: 1, id: 'm4', steps: [{ id: 's1', robot: 'robot_a', graspEvents: [null] }] },
    { version: 1, id: 'm5', steps: [{ id: 's1', robot: 'robot_a', sync: null }] },
    { version: 1, id: 'm6', steps: [{ id: 's1', robot: 'robot_a', sync: { emitSignals: 'sig' } }] },
    { version: 1, id: 'm7', steps: [{ id: 's1', robot: 'robot_a', sync: { waitForSignals: 'sig' } }] },
    { version: 1, id: 'm8', steps: [{ id: 's1', robot: 'robot_a', dependsOn: 's0' }] },
  ]) {
    const res = verifyCooperativeSequence(malformedSeq as unknown as CooperativeTaskSequence, workcell);
    assert.equal(res.status, 'REFUSED', `expected REFUSED for ${malformedSeq.id}`);
  }

  // Blocker #3: prototype-polluting keys in step.joints, rSpec.initialJoints, rSpec.linkMeshes
  const protoJointsSeq: CooperativeTaskSequence = {
    version: 1,
    id: 'proto-joints',
    steps: [
      { id: 's1', robot: 'robot_a', joints: JSON.parse('{"__proto__": 10}') as Record<string, number> },
    ],
  };
  assert.equal(validateCooperativeSequence(protoJointsSeq).refusal?.code, COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE);

  const protoInitJointsWc: CooperativeWorkcellSpec = {
    robots: [
      {
        id: 'robot_a',
        initialJoints: JSON.parse('{"__proto__": 5}') as Record<string, number>,
      },
    ],
  };
  assert.equal(verifyCooperativeSequence(collidingSeq, protoInitJointsWc).refusal?.code, COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE);

  const protoLinkMeshesWc: CooperativeWorkcellSpec = {
    robots: [
      {
        id: 'robot_a',
        linkMeshes: JSON.parse('{"constructor": {"box": {"size": [10, 10, 10]}}}') as CooperativeWorkcellSpec['robots'][number]['linkMeshes'],
      },
    ],
  };
  assert.equal(verifyCooperativeSequence(collidingSeq, protoLinkMeshesWc).refusal?.code, COOPERATIVE_SEQUENCE_REFUSAL_CODES.INVALID_SEQUENCE);

  // Blocker #4: Chronological temporal causality on concurrent carry+detach
  // s0 [0,1]: robot_a attaches p1 at x=0
  // s1 [1,3]: robot_a carries p1 from x=0 to x=200 and detaches p1 at t=3
  // s2 [1,2]: robot_b concurrently visits x=200 (from x=260 to x=200) and leaves to x=260 at [2,2.5] BEFORE p1 arrives at x=200 at t=3!
  // At t=1..2, p1 is still between x=0 and x=100 (nowhere near x=200) -> MUST PASS with ZERO false collision!
  const concurrentCarryDetach: CooperativeTaskSequence = {
    version: 1,
    id: 'concurrent-carry-detach-causal',
    steps: [
      {
        id: 's0_attach',
        robot: 'robot_a',
        startTimeSec: 0,
        durationSec: 1,
        targetPose: { position: [0, 0, 40] },
        graspEvents: [{ action: 'attach', part: 'p1' }],
      },
      {
        id: 's1_carry_detach',
        robot: 'robot_a',
        dependsOn: ['s0_attach'],
        startTimeSec: 1,
        durationSec: 2, // t=[1, 3]: at t=1.625 p1 is at x=62.5; arrives & detaches at x=200 only at t=3!
        targetPose: { position: [200, 0, 40] },
        graspEvents: [{ action: 'detach', part: 'p1' }],
      },
      {
        id: 's2_visit_dest_early',
        robot: 'robot_b',
        startTimeSec: 1,
        durationSec: 1, // t=[1, 2]: reaches x=200 while p1 is still at x=100 -> >= 70 mm clearance!
        targetPose: { position: [200, 0, 20] },
      },
      {
        id: 's3_retract_before_arrival',
        robot: 'robot_b',
        dependsOn: ['s2_visit_dest_early'],
        startTimeSec: 2,
        durationSec: 0.5, // t=[2, 2.5]: back at x=260 before p1 reaches x=200 at t=3!
        targetPose: { position: [260, 0, 20] },
      },
    ],
  };
  const causalReport = verifyCooperativeSequence(concurrentCarryDetach, workcell, { samplesPerStep: 17 });
  assert.equal(causalReport.ok, true, JSON.stringify(causalReport.stepVerdicts.filter(v => v.status === 'FAIL'), null, 2));
  assert.equal(causalReport.status, 'PASS');
  assert.deepEqual(causalReport.finalAttachedParts, {});
});
