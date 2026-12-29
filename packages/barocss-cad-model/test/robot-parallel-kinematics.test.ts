// Spatial closed-loop parallel mechanism kinematics tests (#4912):
// 6-DOF Stewart/Gough platform, 3-DOF Delta robot, and 2-DOF 5-bar parallel linkage.
// Verifies exact IK -> FK round-trip (< 1e-6), branch preservation & branch-flip refusal,
// unreachable / limit / non-finite fail-closed guards, Jacobian singularity metrics,
// WorkspaceMap schema compatibility, and leg-to-leg / leg-to-environment interference checks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { evaluatePart } from '../src/engine/evaluate';
import { emptyDoc, type ModelNode, type StudioDoc } from '../src/doc/types';
import { readStudioDoc } from '../src/engine/migrate';
import { isRefusal } from '../src/engine/refusal';
import { Robot } from '../src/api/robot';
import {
  analyzeParallelSingularity,
  checkParallelInterference,
  createDeltaRobotSampleDoc,
  createDeltaRobotSpec,
  createFiveBarParallelSampleDoc,
  createFiveBarParallelSpec,
  createStewartPlatformSampleDoc,
  createStewartPlatformSpec,
  obstaclesFromBodies,
  parallelRotationErrorRad,
  parallelRotationMatrix,
  parallelWorkspaceMap,
  poseParallelDoc,
  readRobot,
  solveParallelFk,
  solveParallelIk,
  validateParallelMechanism,
  type ParallelMechanismSpec,
  type ParallelObstacle,
  type ParallelPose,
} from '../src/robot';

const SAMPLES_DIR = resolve(resolve(import.meta.dirname, '..'), 'samples/robots');
const DEG = Math.PI / 180;

function openSampleDoc(id: string): StudioDoc {
  const raw = readFileSync(join(SAMPLES_DIR, `${id}.bcad`), 'utf8');
  const read = readStudioDoc(raw);
  assert.ok('doc' in read, `${id}: readStudioDoc succeeded`);
  return read.doc;
}

function assertPoseClose(
  actual: { position: readonly number[]; rotation: readonly number[] },
  expected: { position: readonly number[]; rotation?: readonly number[] },
  posTolMm = 1e-6,
  rotTolRad = 1e-6,
  label = 'pose',
): void {
  const posErr = Math.hypot(
    actual.position[0] - expected.position[0],
    actual.position[1] - expected.position[1],
    actual.position[2] - expected.position[2],
  );
  assert.ok(posErr <= posTolMm, `${label}: position error ${posErr} mm > ${posTolMm} mm`);
  const Ra = parallelRotationMatrix([actual.rotation[0], actual.rotation[1], actual.rotation[2]]);
  const expRot = expected.rotation ?? [0, 0, 0];
  const Rb = parallelRotationMatrix([expRot[0], expRot[1], expRot[2]]);
  const rotErr = parallelRotationErrorRad(Ra, Rb);
  assert.ok(rotErr <= rotTolRad, `${label}: rotation error ${rotErr} rad > ${rotTolRad} rad`);
}

function makeBoxDoc(min: [number, number, number], max: [number, number, number]): StudioDoc {
  const nodes: ModelNode[] = [
    {
      kind: 'sketch',
      profile: 'rectangle',
      min: [min[0], min[1]],
      max: [max[0], max[1]],
      plane: { origin: [0, 0, min[2]], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    } as ModelNode,
    { kind: 'extrude', sketch: 0, height: max[2] - min[2] } as ModelNode,
  ];
  return { ...emptyDoc(), nodes };
}

test('Stewart 6-DOF sample: IK -> FK exact round-trip across diverse 6-DOF poses (< 1e-6 mm / rad)', () => {
  const doc = openSampleDoc('stewart-6dof');
  const spec = readRobot(doc.robot).parallel;
  assert.ok(spec && spec.kind === 'stewart-6dof', 'stewart-6dof sample carries parallel spec');
  const robot = new Robot(doc);

  const poses: ParallelPose[] = [
    { position: [0, 0, 170], rotation: [0, 0, 0] },
    { position: [0, 0, 195], rotation: [0, 0, 0] },
    { position: [25, -18, 165], rotation: [0, 0, 0] },
    { position: [0, 0, 175], rotation: [12 * DEG, -10 * DEG, 15 * DEG] },
    { position: [-22, 16, 182], rotation: [-14 * DEG, 11 * DEG, -20 * DEG] },
    { position: [18, 22, 155], rotation: [8 * DEG, 13 * DEG, 18 * DEG] },
    { position: [-15, -20, 190], rotation: [-9 * DEG, -12 * DEG, 25 * DEG] },
    { position: [10, -10, 172], rotation: [0, 0, -28 * DEG] },
  ];

  for (let idx = 0; idx < poses.length; idx++) {
    const target = poses[idx];
    const ik = robot.parallelIk(target);
    assert.equal(ik.actuators.length, 6);
    assert.deepEqual(ik.limitViolations, []);

    // Round-trip via array actuator input.
    const fkArr = robot.parallelFk(ik.actuators);
    assert.ok(fkArr.residualMm < 1e-9, `pose ${idx}: residual ${fkArr.residualMm}`);
    assertPoseClose(fkArr.pose, target, 1e-6, 1e-6, `stewart pose ${idx} (array)`);

    // Round-trip via Record<legId, number> actuator input.
    const fkRec = solveParallelFk(spec, ik.legValues);
    assert.ok(fkRec.residualMm < 1e-9);
    assertPoseClose(fkRec.pose, target, 1e-6, 1e-6, `stewart pose ${idx} (record)`);
  }
});

test('Stewart 6-DOF: unreachable poses, stroke/passive-joint limits, and branch flips are refused cleanly', () => {
  const spec = createStewartPlatformSpec();

  // Stroke limit exceeded (way too tall).
  assert.throws(
    () => solveParallelIk(spec, { position: [0, 0, 320], rotation: [0, 0, 0] }),
    (e: unknown) => isRefusal(e, 'PARALLEL_LIMIT_EXCEEDED'),
  );

  // Passive universal/spherical joint tilt limit exceeded on extreme lateral shift with wide stroke limits.
  const wideStrokeSpec: ParallelMechanismSpec = {
    ...spec,
    legs: spec.legs.map((l) => ({ ...l, limit: { min: 20, max: 600 }, baseJointMaxTiltRad: 35 * DEG })),
  };
  assert.throws(
    () => solveParallelIk(wideStrokeSpec, { position: [200, 0, 90], rotation: [0, 0, 0] }),
    (e: unknown) => isRefusal(e, 'PARALLEL_LIMIT_EXCEEDED'),
  );

  // Geometrically impossible leg lengths (triangle inequality violated -> FK cannot close loop).
  const wideFkSpec: ParallelMechanismSpec = {
    ...spec,
    legs: spec.legs.map((l) => ({ ...l, limit: { min: 10, max: 800 }, baseJointMaxTiltRad: undefined, platformJointMaxTiltRad: undefined })),
  };
  assert.throws(
    () => solveParallelFk(wideFkSpec, [15, 500, 15, 500, 15, 500]),
    (e: unknown) => isRefusal(e, 'PARALLEL_UNREACHABLE'),
  );

  // Branch flip on IK: mirror below base (z = -170) and upside-down platform (rx = 180°).
  assert.throws(
    () => solveParallelIk(spec, { position: [0, 0, -170], rotation: [0, 0, 0] }),
    (e: unknown) => isRefusal(e, 'PARALLEL_BRANCH_FLIP'),
  );
  assert.throws(
    () => solveParallelIk(spec, { position: [0, 0, 170], rotation: [Math.PI, 0, 0] }),
    (e: unknown) => isRefusal(e, 'PARALLEL_BRANCH_FLIP'),
  );

  // Branch flip on FK: feeding valid lengths with a mirror-branch seed or inverted seed
  // MUST refuse PARALLEL_BRANCH_FLIP instead of silently returning the mirror/inverted platform!
  const ikNominal = solveParallelIk(spec, { position: [12, -8, 175], rotation: [5 * DEG, -4 * DEG, 8 * DEG] });
  assert.throws(
    () => solveParallelFk(spec, ikNominal.actuators, { seedPose: { position: [12, -8, -175], rotation: [-5 * DEG, 4 * DEG, 8 * DEG] } }),
    (e: unknown) => isRefusal(e, 'PARALLEL_BRANCH_FLIP'),
  );
  assert.throws(
    () => solveParallelFk(spec, ikNominal.actuators, { seedPose: { position: [0, 0, 175], rotation: [Math.PI, 0, 0] } }),
    (e: unknown) => isRefusal(e, 'PARALLEL_BRANCH_FLIP'),
  );

  // Adversarial mirror-convergence check on planar-anchor Stewart (baseZ=0, platLocalZ=0):
  // (x, y, -z, -rx, -ry, rz) is an exact zero-residual root of the same 6 leg lengths.
  // Verify solver finds it when enforceBranch=false (proving the alternate branch exists)
  // AND strictly refuses PARALLEL_BRANCH_FLIP under default enforceBranch=true!
  const planarStewart: ParallelMechanismSpec = {
    ...spec,
    legs: spec.legs.map((l) => ({
      ...l,
      baseAnchor: [l.baseAnchor[0], l.baseAnchor[1], 0],
      platformAnchor: [l.platformAnchor[0], l.platformAnchor[1], 0],
      baseJointMaxTiltRad: undefined,
      platformJointMaxTiltRad: undefined,
    })),
  };
  const upperPose: ParallelPose = { position: [10, -12, 160], rotation: [6 * DEG, -5 * DEG, 10 * DEG] };
  const mirrorSeed: ParallelPose = { position: [10, -12, -160], rotation: [-6 * DEG, 5 * DEG, 10 * DEG] };
  const upperIk = solveParallelIk(planarStewart, upperPose);
  const mirrorFkUnchecked = solveParallelFk(planarStewart, upperIk.actuators, { seedPose: mirrorSeed, enforceBranch: false });
  assert.ok(mirrorFkUnchecked.residualMm < 1e-9);
  assert.ok(mirrorFkUnchecked.pose.position[2] < -150, 'mirror root genuinely exists below base');
  assert.throws(
    () => solveParallelFk(planarStewart, upperIk.actuators, { seedPose: mirrorSeed }),
    (e: unknown) => isRefusal(e, 'PARALLEL_BRANCH_FLIP'),
  );
});

test('Stewart 6-DOF: Jacobian condition number & Type-2 singularity detection at 90-deg yaw', () => {
  const spec = createStewartPlatformSpec();
  const nominal = analyzeParallelSingularity(spec, spec.nominalPose);
  assert.equal(nominal.dof, 6);
  assert.equal(nominal.nearSingularity, false);
  assert.equal(nominal.singularityType, 'none');
  assert.ok(nominal.conditionNumber > 1 && nominal.conditionNumber < 10, `nominal cond=${nominal.conditionNumber}`);
  assert.ok(nominal.manipulability > 0.05, `nominal manipulability=${nominal.manipulability}`);

  // A symmetric Stewart platform hits a classic Type-2 parallel singularity at 90° yaw (rz = pi/2).
  const singular = analyzeParallelSingularity(spec, { position: [0, 0, 170], rotation: [0, 0, Math.PI / 2] });
  assert.equal(singular.nearSingularity, true);
  assert.equal(singular.singularityType, 'type2-parallel');
  assert.ok(singular.conditionNumber > 1e6 || !Number.isFinite(singular.conditionNumber), `90° yaw cond=${singular.conditionNumber}`);
  assert.ok(singular.singularityProximity > 0.999);
  assert.ok(singular.manipulability < 1e-6);
});

test('Delta 3-DOF sample: analytical IK -> FK round-trip, branch-flip refusal, pose change, and leg/environment interference', () => {
  const doc = openSampleDoc('delta-3dof');
  const spec = readRobot(doc.robot).parallel;
  assert.ok(spec && spec.kind === 'delta-3dof', 'delta-3dof sample carries parallel spec');
  const robot = new Robot(doc);

  const poses: ParallelPose[] = [
    { position: [0, 0, -240] },
    { position: [65, -45, -230] },
    { position: [-70, 55, -270] },
    { position: [0, 85, -250] },
    { position: [-40, -65, -210] },
  ];
  for (let i = 0; i < poses.length; i++) {
    const ik = robot.parallelIk(poses[i]);
    assert.equal(ik.actuators.length, 3);
    assert.equal(ik.singularity.nearSingularity, false);
    const fk = robot.parallelFk(ik.actuators);
    assert.equal(fk.iterations, 0, 'Delta FK is closed-form analytical');
    assert.ok(fk.residualMm < 1e-9, `Delta FK residual ${fk.residualMm}`);
    assertPoseClose(fk.pose, poses[i], 1e-6, 1e-6, `delta pose ${i}`);
  }

  // Non-zero platform rotation refused on 3-DOF translational Delta.
  assert.throws(
    () => robot.parallelIk({ position: [0, 0, -240], rotation: [0.1, 0, 0] }),
    (e: unknown) => isRefusal(e, 'PARALLEL_UNREACHABLE'),
  );

  // Far-out-of-reach position refused.
  assert.throws(
    () => robot.parallelIk({ position: [450, 0, -240] }),
    (e: unknown) => isRefusal(e, 'PARALLEL_UNREACHABLE'),
  );

  // Branch flip on IK: target above elbow plane violates declared 'platform-below' branch.
  assert.throws(
    () => solveParallelIk(spec, { position: [0, 0, 220] }, { enforceLimits: false }),
    (e: unknown) => isRefusal(e, 'PARALLEL_BRANCH_FLIP'),
  );

  // Branch flip on FK: seed on 'platform-above' branch refused.
  const ikNominal = robot.parallelIk(spec.nominalPose);
  assert.throws(
    () => solveParallelFk(spec, ikNominal.actuators, { seedPose: { position: [0, 0, 240] } }),
    (e: unknown) => isRefusal(e, 'PARALLEL_BRANCH_FLIP'),
  );

  // Branch flip on FK: angles from an 'elbow-in' solution fed into an 'elbow-out' Delta refused!
  const elbowInSpec: ParallelMechanismSpec = {
    ...spec,
    elbowBranch: 'elbow-in',
    legs: spec.legs.map((l) => ({ ...l, limit: { min: -Math.PI, max: Math.PI } })),
  };
  const elbowOutWideLimit: ParallelMechanismSpec = {
    ...spec,
    elbowBranch: 'elbow-out',
    legs: spec.legs.map((l) => ({ ...l, limit: { min: -Math.PI, max: Math.PI } })),
  };
  const elbowInIk = solveParallelIk(elbowInSpec, { position: [0, 0, -240] });
  assert.throws(
    () => solveParallelFk(elbowOutWideLimit, elbowInIk.actuators),
    (e: unknown) => isRefusal(e, 'PARALLEL_BRANCH_FLIP'),
  );

  // Pose change + leg & environment interference scenario on Delta sample:
  // 1) Move platform to [65, 0, -240] via withParallelPose / poseParallelDoc.
  const targetPose: ParallelPose = { position: [65, 0, -240] };
  const movedRobot = robot.withParallelPose(targetPose);
  const movedInst = movedRobot.doc.instances!.find((inst) => inst.id === 'platform')!;
  assert.deepEqual(movedInst.position, [65, 0, -240]);
  const evalMoved = evaluatePart(movedRobot.doc, 1);
  assert.ok(evalMoved.ok);

  // 2) Compute a point 75% along arm1 forearm at moved pose (near wrist) and place a CAD box obstacle there.
  const ikMoved = movedRobot.parallelIk(targetPose);
  const arm1 = ikMoved.legs[0];
  assert.ok(arm1.elbowPoint);
  const midX = 0.25 * arm1.elbowPoint[0] + 0.75 * arm1.platformPoint[0];
  const midY = 0.25 * arm1.elbowPoint[1] + 0.75 * arm1.platformPoint[1];
  const midZ = 0.25 * arm1.elbowPoint[2] + 0.75 * arm1.platformPoint[2];

  // Obstacle built as real evaluated CAD body mesh via obstaclesFromBodies().
  const boxDoc = makeBoxDoc([midX - 10, midY - 10, midZ - 10], [midX + 10, midY + 10, midZ + 10]);
  const boxEval = evaluatePart(boxDoc, 1);
  assert.ok(boxEval.ok);
  const bodyObstacles = obstaclesFromBodies(boxEval.bodies, 'fixture');
  assert.equal(bodyObstacles.length, 1);

  // At moved pose, arm1:forearm hits the fixture obstacle!
  const hitAtMoved = movedRobot.parallelInterference(targetPose, { obstacles: bodyObstacles });
  assert.equal(hitAtMoved.clear, false);
  assert.ok(
    hitAtMoved.interferences.some((p) => p.a === 'arm1:forearm' && p.b.startsWith('fixture:') && p.category === 'leg-environment'),
    `expected arm1:forearm vs fixture interference, got ${JSON.stringify(hitAtMoved.interferences)}`,
  );

  // Moving platform laterally out of arm1's plane to [-50, 80, -255] clears the obstacle!
  const awayPose: ParallelPose = { position: [-50, 80, -255] };
  const clearAway = movedRobot.parallelInterference(awayPose, { obstacles: bodyObstacles });
  assert.equal(clearAway.clear, true, `unexpected interference at awayPose: ${JSON.stringify(clearAway.interferences)}`);
  assert.ok(clearAway.minClearance && clearAway.minClearance.mm > 5, `minClearance=${JSON.stringify(clearAway.minClearance)}`);

  // poseParallelDoc also returns valid updated doc + ik result.
  const posed = poseParallelDoc(doc, awayPose);
  assert.deepEqual(posed.ik.pose.position, [-50, 80, -255]);
});

test('5-bar 2-DOF parallel linkage: IK -> FK round-trip, branch-flip refusal, and collinear singularity detection', () => {
  const doc = createFiveBarParallelSampleDoc();
  const spec = createFiveBarParallelSpec();
  const robot = new Robot(doc);

  const poses: ParallelPose[] = [
    { position: [0, 140, 0] },
    { position: [40, 130, 0] },
    { position: [-45, 115, 0] },
    { position: [25, 95, 0] },
  ];
  for (const p of poses) {
    const ik = robot.parallelIk(p);
    assert.equal(ik.actuators.length, 2);
    const fk = robot.parallelFk(ik.actuators);
    assert.equal(fk.iterations, 0);
    assert.ok(fk.residualMm < 1e-9);
    assertPoseClose(fk.pose, p, 1e-6, 1e-6, 'five-bar pose');
  }

  // Out-of-plane target refused.
  assert.throws(
    () => solveParallelIk(spec, { position: [0, 140, 5] }),
    (e: unknown) => isRefusal(e, 'PARALLEL_UNREACHABLE'),
  );

  // Out-of-reach target refused (dist > L1 + L2 = 200).
  assert.throws(
    () => solveParallelIk(spec, { position: [0, 260, 0] }),
    (e: unknown) => isRefusal(e, 'PARALLEL_UNREACHABLE'),
  );

  // Branch flip on FK: seed on negative side of elbow chord refused.
  const ikNom = solveParallelIk(spec, { position: [0, 140, 0] });
  assert.throws(
    () => solveParallelFk(spec, ikNom.actuators, { seedPose: { position: [0, -140, 0] } }),
    (e: unknown) => isRefusal(e, 'PARALLEL_BRANCH_FLIP'),
  );

  // Branch flip on FK: elbow-in angles fed to elbow-out mechanism refused.
  const elbowInSpec: ParallelMechanismSpec = { ...spec, elbowBranch: 'elbow-in' };
  const ikIn = solveParallelIk(elbowInSpec, { position: [0, 140, 0] });
  assert.throws(
    () => solveParallelFk(spec, ikIn.actuators),
    (e: unknown) => isRefusal(e, 'PARALLEL_BRANCH_FLIP'),
  );

  // Near Type-2 singularity: forearms nearly collinear (elbows separated by ~2 * L2 = 220 mm).
  // Place elbows at [-110, 0] and [+110, 0] -> distance 220 = 2 * L2 -> exact collinear singularity!
  // Base anchors are at [-60, 0] and [+60, 0] with L1 = 90. For elbow x = -110: cos(theta0) = -50/90.
  const th0 = Math.acos(-50 / 90);
  const th1 = Math.acos(50 / 90);
  assert.throws(
    () => solveParallelFk(spec, [th0, th1]),
    (e: unknown) => isRefusal(e, 'PARALLEL_SINGULAR'),
  );
  // Slightly inside singularity (2e-5 rad off collinearity -> cond > 150): nearSingularity === true.
  const nearCollinear = solveParallelFk(spec, [th0 - 2e-5, th1 + 2e-5]);
  assert.equal(nearCollinear.singularity.nearSingularity, true, `cond=${nearCollinear.singularity.conditionNumber}`);
  assert.equal(nearCollinear.singularity.singularityType, 'type2-parallel');
  assert.ok(nearCollinear.singularity.conditionNumber > 100);
});

test('Parallel WorkspaceMap: matches WorkspaceMap schema, is deterministic, and excludes interfering poses', () => {
  const stewart = createStewartPlatformSpec();
  const map1 = parallelWorkspaceMap(stewart, {
    samples: 120,
    h: 25,
    mode: 'pose',
    poseBounds: { min: [-60, -60, 130], max: [60, 60, 210] },
  });
  const map2 = parallelWorkspaceMap(stewart, {
    samples: 120,
    h: 25,
    mode: 'pose',
    poseBounds: { min: [-60, -60, 130], max: [60, 60, 210] },
  });
  // Byte-for-byte deterministic WorkspaceMap output.
  assert.deepEqual(map1, map2);
  assert.equal(map1.h, 25);
  assert.equal(map1.samples, 120);
  assert.ok(map1.voxels.length > 0);
  assert.ok(map1.bounds !== null);
  assert.ok(map1.reach > 150);
  assert.ok(map1.voxels.every((v) => v.c.length === 3 && v.count >= 1 && v.w > 0));
  // Voxels sorted by z, y, x matching robot/workspace.ts.
  for (let i = 1; i < map1.voxels.length; i++) {
    const a = map1.voxels[i - 1].c, b = map1.voxels[i].c;
    const cmp = a[2] - b[2] || a[1] - b[1] || a[0] - b[0];
    assert.ok(cmp <= 0, 'voxels sorted by z, y, x');
  }

  // Adding a large obstacle through the workspace increases excluded count.
  const blocker: ParallelObstacle = { id: 'wall', kind: 'box', min: [-120, -120, 140], max: [120, 0, 200] };
  const mapBlocked = parallelWorkspaceMap(stewart, {
    samples: 120,
    h: 25,
    mode: 'pose',
    poseBounds: { min: [-60, -60, 130], max: [60, 60, 210] },
    obstacles: [blocker],
  });
  assert.ok(mapBlocked.excluded > map1.excluded, `expected blocked excluded (${mapBlocked.excluded}) > free (${map1.excluded})`);

  // Delta actuator-space workspace map via Robot facade.
  const deltaRobot = new Robot(createDeltaRobotSampleDoc());
  const deltaWs = deltaRobot.parallelWorkspace({ samples: 120, h: 30, mode: 'actuator' });
  assert.equal(deltaWs.samples, 120);
  assert.deepEqual(Object.keys(deltaWs.ranges), ['arm1', 'arm2', 'arm3']);
  assert.ok(deltaWs.voxels.length > 0 && deltaWs.bounds !== null && deltaWs.reach > 150);

  // Stewart actuator-space workspace map works too.
  const stewartActWs = parallelWorkspaceMap(stewart, { samples: 40, h: 30, mode: 'actuator' });
  assert.equal(stewartActWs.samples, 40);
  assert.deepEqual(Object.keys(stewartActWs.ranges), ['leg1', 'leg2', 'leg3', 'leg4', 'leg5', 'leg6']);
  assert.ok(stewartActWs.voxels.length > 0);
});

test('Leg-to-leg and leg-to-environment interference: detects clear vs colliding Stewart legs', () => {
  const spec = createStewartPlatformSpec();
  const clearCheck = checkParallelInterference(spec, spec.nominalPose);
  assert.equal(clearCheck.clear, true);
  assert.equal(clearCheck.interferences.length, 0);
  assert.equal(clearCheck.checkedPairs.length, 15, '6 choose 2 = 15 leg-leg pairs');
  assert.ok(clearCheck.minClearance && clearCheck.minClearance.mm > 15, `nominal clearance=${clearCheck.minClearance?.mm}`);

  // Thick legs colliding near paired base anchors must trigger leg-leg interference.
  const fatLegSpec: ParallelMechanismSpec = {
    ...spec,
    legs: spec.legs.map((l) => ({ ...l, radiusMm: 35 })),
  };
  const legHit = checkParallelInterference(fatLegSpec, fatLegSpec.nominalPose, { jointTrimMm: 2 });
  assert.equal(legHit.clear, false);
  assert.ok(legHit.interferences.some((p) => p.category === 'leg-leg' && p.clearanceMm === 0));

  // Cylinder obstacle intersecting leg1 triggers leg-environment interference.
  const ik = solveParallelIk(spec, spec.nominalPose);
  const leg1 = ik.legs[0];
  const mid: [number, number, number] = [
    0.5 * (leg1.baseAnchor[0] + leg1.platformPoint[0]),
    0.5 * (leg1.baseAnchor[1] + leg1.platformPoint[1]),
    0.5 * (leg1.baseAnchor[2] + leg1.platformPoint[2]),
  ];
  const rodObs: ParallelObstacle = {
    id: 'cable-duct',
    kind: 'cylinder',
    start: [mid[0] - 40, mid[1], mid[2]],
    end: [mid[0] + 40, mid[1], mid[2]],
    radius: 8,
  };
  const envHit = checkParallelInterference(spec, ik, { obstacles: [rodObs] });
  assert.equal(envHit.clear, false);
  assert.ok(envHit.interferences.some((p) => p.a === 'leg1' && p.b === 'cable-duct' && p.category === 'leg-environment'));
});

test('Fail-closed input guards: NaN/Infinity, negative lengths, degenerate anchors, and invalid specs refused', () => {
  const stewart = createStewartPlatformSpec();
  const delta = createDeltaRobotSpec();

  // NaN / Infinity in pose.
  assert.throws(
    () => solveParallelIk(stewart, { position: [NaN, 0, 170] }),
    (e: unknown) => isRefusal(e, 'PARALLEL_NON_FINITE'),
  );
  assert.throws(
    () => solveParallelIk(stewart, { position: [0, 0, 170], rotation: [0, Infinity, 0] }),
    (e: unknown) => isRefusal(e, 'PARALLEL_NON_FINITE'),
  );

  // NaN / Infinity / negative prismatic actuator length in FK.
  assert.throws(
    () => solveParallelFk(stewart, [170, NaN, 170, 170, 170, 170]),
    (e: unknown) => isRefusal(e, 'PARALLEL_NON_FINITE'),
  );
  assert.throws(
    () => solveParallelFk(stewart, [170, -10, 170, 170, 170, 170]),
    (e: unknown) => isRefusal(e, 'PARALLEL_INVALID_SPEC'),
  );
  assert.throws(
    () => solveParallelFk(stewart, [170, 0, 170, 170, 170, 170]),
    (e: unknown) => isRefusal(e, 'PARALLEL_INVALID_SPEC'),
  );

  // Wrong leg count, duplicate IDs, inverted limits, non-positive Delta lengths.
  assert.throws(
    () => validateParallelMechanism({ ...stewart, legs: stewart.legs.slice(0, 5) }),
    (e: unknown) => isRefusal(e, 'PARALLEL_INVALID_SPEC'),
  );
  assert.throws(
    () => validateParallelMechanism({ ...stewart, legs: stewart.legs.map((l, i) => (i === 1 ? { ...l, id: 'leg1' } : l)) }),
    (e: unknown) => isRefusal(e, 'PARALLEL_INVALID_SPEC'),
  );
  assert.throws(
    () => validateParallelMechanism({ ...stewart, legs: stewart.legs.map((l, i) => (i === 0 ? { ...l, limit: { min: 250, max: 100 } } : l)) }),
    (e: unknown) => isRefusal(e, 'PARALLEL_INVALID_SPEC'),
  );
  assert.throws(
    () => validateParallelMechanism({ ...delta, legs: delta.legs.map((l, i) => (i === 0 ? { ...l, upperArmLengthMm: -50 } : l)) }),
    (e: unknown) => isRefusal(e, 'PARALLEL_INVALID_SPEC'),
  );
  assert.throws(
    () => validateParallelMechanism({ ...delta, legs: delta.legs.map((l, i) => (i === 0 ? { ...l, forearmLengthMm: 0 } : l)) }),
    (e: unknown) => isRefusal(e, 'PARALLEL_INVALID_SPEC'),
  );

  // Degenerate collinear base anchors and collinear platform anchors.
  assert.throws(
    () => validateParallelMechanism({
      ...stewart,
      legs: stewart.legs.map((l, i) => ({ ...l, baseAnchor: [i * 20, 0, 0] })),
    }),
    (e: unknown) => isRefusal(e, 'PARALLEL_INVALID_SPEC'),
  );
  assert.throws(
    () => validateParallelMechanism({
      ...stewart,
      legs: stewart.legs.map((l, i) => ({ ...l, platformAnchor: [i * 10, 0, 0] })),
    }),
    (e: unknown) => isRefusal(e, 'PARALLEL_INVALID_SPEC'),
  );

  // Zero baseNormal refused.
  assert.throws(
    () => validateParallelMechanism({ ...stewart, baseNormal: [0, 0, 0] }),
    (e: unknown) => isRefusal(e, 'PARALLEL_INVALID_SPEC'),
  );

  // Calling parallel methods on a non-parallel serial robot refuses cleanly.
  const serialRobot = new Robot(openSampleDoc('arm-2r'));
  assert.equal(serialRobot.parallel(), undefined);
  assert.throws(
    () => serialRobot.parallelIk({ position: [0, 0, 100] }),
    (e: unknown) => isRefusal(e, 'PARALLEL_INVALID_SPEC'),
  );

  // Out-of-bounds mesh obstacle triangle index & NaN obstacle in workspace map fail closed (never swallowed).
  assert.throws(
    () => checkParallelInterference(stewart, stewart.nominalPose, {
      obstacles: [{ id: 'bad-mesh', kind: 'mesh', positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 99] }],
    }),
    (e: unknown) => isRefusal(e, 'PARALLEL_INVALID_SPEC'),
  );
  assert.throws(
    () => parallelWorkspaceMap(stewart, {
      samples: 10,
      h: 25,
      obstacles: [{ id: 'nan-box', kind: 'box', min: [NaN, 0, 0], max: [10, 10, 10] }],
    }),
    (e: unknown) => isRefusal(e, 'PARALLEL_NON_FINITE'),
  );

  // Prototype-polluting IDs (__proto__, constructor, prototype) refused across spec, legs, obstacles, and actuator records.
  for (const badId of ['__proto__', 'constructor', 'prototype'] as const) {
    assert.throws(
      () => validateParallelMechanism({ ...stewart, id: badId }),
      (e: unknown) => isRefusal(e, 'PARALLEL_INVALID_SPEC'),
    );
    assert.throws(
      () => validateParallelMechanism({
        ...stewart,
        legs: stewart.legs.map((l, i) => (i === 0 ? { ...l, id: badId } : l)),
      }),
      (e: unknown) => isRefusal(e, 'PARALLEL_INVALID_SPEC'),
    );
    assert.throws(
      () => checkParallelInterference(stewart, stewart.nominalPose, {
        obstacles: [{ id: badId, kind: 'box', min: [0, 0, 0], max: [10, 10, 10] }],
      }),
      (e: unknown) => isRefusal(e, 'PARALLEL_INVALID_SPEC'),
    );
  }
  // Missing actuator key on a Record uses own-property lookup (never walks Object.prototype).
  const missingRec = Object.fromEntries(stewart.legs.slice(1).map((l) => [l.id, 170]));
  assert.throws(
    () => solveParallelFk(stewart, missingRec),
    (e: unknown) => isRefusal(e, 'PARALLEL_INVALID_SPEC'),
  );
  // Explicit forbidden prototype key on actuator record refused.
  const protoRec = Object.fromEntries(stewart.legs.map((l) => [l.id, 170]));
  Object.defineProperty(protoRec, 'constructor', { value: 170, enumerable: true });
  assert.throws(
    () => solveParallelFk(stewart, protoRec),
    (e: unknown) => isRefusal(e, 'PARALLEL_INVALID_SPEC'),
  );

  // Unvalidated jointTrimMm (NaN, Infinity, negative, or oversized trimming away a full leg) refused fail-closed.
  assert.throws(
    () => checkParallelInterference(delta, delta.nominalPose, { jointTrimMm: Number.NaN }),
    (e: unknown) => isRefusal(e, 'PARALLEL_NON_FINITE'),
  );
  assert.throws(
    () => checkParallelInterference(delta, delta.nominalPose, { jointTrimMm: Number.POSITIVE_INFINITY }),
    (e: unknown) => isRefusal(e, 'PARALLEL_NON_FINITE'),
  );
  assert.throws(
    () => checkParallelInterference(delta, delta.nominalPose, { jointTrimMm: -20 }),
    (e: unknown) => isRefusal(e, 'PARALLEL_INVALID_SPEC'),
  );
  assert.throws(
    () => checkParallelInterference(delta, delta.nominalPose, { jointTrimMm: 200 }),
    (e: unknown) => isRefusal(e, 'PARALLEL_INVALID_SPEC'),
  );

  // Invalid workspace mode refused instead of silently falling through to 'pose'.
  assert.throws(
    () => parallelWorkspaceMap(stewart, { samples: 8, h: 20, mode: 'bogus' as 'pose' }),
    (e: unknown) => isRefusal(e, 'PARALLEL_INVALID_SPEC'),
  );

  // Wall-mounted (non-Z-up, baseNormal=[1, 0, 0]) Delta robot preserves exact IK -> FK frame invariance.
  const wallDelta: ParallelMechanismSpec = {
    id: 'wall-delta',
    kind: 'delta-3dof',
    branch: 'platform-below',
    elbowBranch: 'elbow-out',
    baseNormal: [1, 0, 0],
    nominalPose: { position: [-240, 0, 0] },
    legs: [0, 120, 240].map((deg, idx) => {
      const r = deg * DEG;
      const cy = Math.cos(r), cz = Math.sin(r);
      return {
        id: `w${idx + 1}`,
        baseAnchor: [0, 110 * cy, 110 * cz],
        platformAnchor: [0, 45 * cy, 45 * cz],
        actuatorKind: 'revolute' as const,
        baseJoint: 'revolute' as const,
        platformJoint: 'universal' as const,
        limit: { min: -0.65, max: 1.35 },
        upperArmLengthMm: 130,
        forearmLengthMm: 300,
      };
    }),
  };
  const wallPose: ParallelPose = { position: [-230, 45, -55] };
  const wallIk = solveParallelIk(wallDelta, wallPose);
  const wallFk = solveParallelFk(wallDelta, wallIk.actuators);
  assertPoseClose(wallFk.pose, wallPose, 1e-6, 1e-6, 'wall-mounted Delta');
});

test('Sample catalog round-trip: createStewartPlatformSampleDoc and createDeltaRobotSampleDoc match .bcad files', () => {
  const sRaw = readFileSync(join(SAMPLES_DIR, 'stewart-6dof.bcad'), 'utf8');
  const dRaw = readFileSync(join(SAMPLES_DIR, 'delta-3dof.bcad'), 'utf8');
  assert.equal(sRaw, JSON.stringify(createStewartPlatformSampleDoc()) + '\n');
  assert.equal(dRaw, JSON.stringify(createDeltaRobotSampleDoc()) + '\n');
  const sRead = readStudioDoc(JSON.stringify(createStewartPlatformSampleDoc()));
  const dRead = readStudioDoc(JSON.stringify(createDeltaRobotSampleDoc()));
  assert.ok('doc' in sRead && 'doc' in dRead);
  assert.deepEqual(openSampleDoc('stewart-6dof'), sRead.doc);
  assert.deepEqual(openSampleDoc('delta-3dof'), dRead.doc);
});
