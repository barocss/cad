// #1566: Robotics URDF Parser/Exporter, Forward Kinematics, Geometric Jacobian & 6-DOF IK tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { extrudeProfileWithHoles } from '@barocss/cad';
import {
  solveForwardKinematics,
  computeGeometricJacobian,
  solveInverseKinematics,
  sampleWorkspaceEnvelope,
  exportUrdfXml,
  parseUrdfXml,
  computeUrdfInertialFromBrep,
  exportMjcfXml,
  parseMjcfInertials,
  analyzeRobotSelfCollisionAndTorque,
  sampleWorkspaceManipulability,
  renderWorkspaceManipulabilitySvg,
} from '../src/index.ts';

/** Builds a classic 6-DOF articulated industrial robot arm (base + 6 revolute joints + tcp). */
function make6DofArm() {
  return {
    name: 'barocss_6dof_arm',
    links: [
      { name: 'base_link', inertial: { massKg: 10 }, visual: { geometry: { kind: 'cylinder', radius: 0.12, length: 0.15 } } },
      { name: 'link1', inertial: { massKg: 3.5 } },
      { name: 'link2', inertial: { massKg: 3.0 } },
      { name: 'link3', inertial: { massKg: 2.2 } },
      { name: 'link4', inertial: { massKg: 1.4 } },
      { name: 'link5', inertial: { massKg: 1.0 } },
      { name: 'tcp', inertial: { massKg: 0.5 }, visual: { geometry: { kind: 'box', size: [0.06, 0.06, 0.08] } } },
    ],
    joints: [
      { name: 'j1', type: 'revolute', parent: 'base_link', child: 'link1', origin: { xyz: [0, 0, 0.2] }, axis: [0, 0, 1], limit: { lower: -3.14, upper: 3.14 } },
      { name: 'j2', type: 'revolute', parent: 'link1', child: 'link2', origin: { xyz: [0, 0, 0.15] }, axis: [0, 1, 0], limit: { lower: -2.0, upper: 2.0 } },
      { name: 'j3', type: 'revolute', parent: 'link2', child: 'link3', origin: { xyz: [0.4, 0, 0] }, axis: [0, 1, 0], limit: { lower: -2.4, upper: 2.4 } },
      { name: 'j4', type: 'revolute', parent: 'link3', child: 'link4', origin: { xyz: [0.35, 0, 0] }, axis: [1, 0, 0], limit: { lower: -3.14, upper: 3.14 } },
      { name: 'j5', type: 'revolute', parent: 'link4', child: 'link5', origin: { xyz: [0.1, 0, 0] }, axis: [0, 1, 0], limit: { lower: -2.2, upper: 2.2 } },
      { name: 'j6', type: 'revolute', parent: 'link5', child: 'tcp', origin: { xyz: [0.08, 0, 0] }, axis: [1, 0, 0], limit: { lower: -3.14, upper: 3.14 } },
    ],
  };
}

test('#1566 URDF XML export and parse round-trip preserves links, inertials, visuals, and joints', () => {
  const arm = make6DofArm();
  const xml = exportUrdfXml(arm);
  assert.ok(xml.includes('<robot name="barocss_6dof_arm">'));
  assert.ok(xml.includes('<joint name="j1" type="revolute">'));

  const parsed = parseUrdfXml(xml);
  assert.equal(parsed.name, arm.name);
  assert.equal(parsed.links.length, arm.links.length);
  assert.equal(parsed.joints.length, arm.joints.length);
  assert.equal(parsed.links[0].inertial?.massKg, 10);
  assert.equal(parsed.links[0].visual?.geometry.kind, 'cylinder');
  assert.equal(parsed.joints[2].origin.xyz[0], 0.4);
  assert.deepEqual(parsed.joints[1].axis, [0, 1, 0]);
});

test('#1566 forward kinematics and analytical geometric Jacobian match finite differences', () => {
  const arm = make6DofArm();
  const q0 = { j1: 0.4, j2: -0.3, j3: 0.7, j4: 0.2, j5: -0.5, j6: 0.1 };
  const fk0 = solveForwardKinematics(arm, q0);
  const jac = computeGeometricJacobian(arm, 'tcp', q0);

  assert.equal(jac.jointNames.length, 6);
  assert.ok(jac.positionManipulability > 0);
  assert.ok(jac.poseManipulability > 0);

  // Verify linear velocity Jacobian columns against central finite differences of FK position
  const eps = 1e-6;
  for (let col = 0; col < 6; col++) {
    const jn = jac.jointNames[col];
    const fkPlus = solveForwardKinematics(arm, { ...q0, [jn]: q0[jn] + eps });
    const fkMinus = solveForwardKinematics(arm, { ...q0, [jn]: q0[jn] - eps });
    for (let axis = 0; axis < 3; axis++) {
      const fd = (fkPlus.linkPoses.tcp.position[axis] - fkMinus.linkPoses.tcp.position[axis]) / (2 * eps);
      assert.ok(Math.abs(jac.rows[axis][col] - fd) < 1e-5, `J[${axis}][${col}]=${jac.rows[axis][col]} vs fd=${fd}`);
    }
  }
  assert.ok(fk0.linkPoses.tcp.position[0] > 0);
});

test('#1566 6-DOF Damped Least-Squares IK converges to target position and SO(3) orientation', () => {
  const arm = make6DofArm();
  // Generate a guaranteed reachable 6-DOF target pose from a known joint configuration
  const qTrue = { j1: 0.55, j2: -0.45, j3: 0.85, j4: -0.35, j5: 0.40, j6: 0.25 };
  const fkTrue = solveForwardKinematics(arm, qTrue);
  const targetPose = fkTrue.linkPoses.tcp;

  const ik = solveInverseKinematics(
    arm,
    {
      endEffectorLink: 'tcp',
      position: targetPose.position,
      rotationRpyRad: targetPose.rotationRpyRad,
    },
    {
      initialJointPositions: { j1: 0.1, j2: -0.1, j3: 0.2, j4: 0, j5: 0.1, j6: 0 },
      positionTol: 1e-4,
      orientationTolRad: 1e-3,
    },
  );

  assert.equal(ik.converged, true, `IK did not converge (posErr=${ik.positionError}, oriErr=${ik.orientationErrorRad})`);
  assert.ok(ik.positionError <= 1e-4);
  assert.ok(ik.orientationErrorRad <= 1e-3);
  assert.ok(ik.manipulability > 0);
});

test('#1566 prismatic + revolute SCARA arm IK and workspace envelope sampling', () => {
  const scara = {
    name: 'scara_4dof',
    links: [{ name: 'base' }, { name: 'l1' }, { name: 'l2' }, { name: 'quill' }],
    joints: [
      { name: 's1', type: 'revolute', parent: 'base', child: 'l1', origin: { xyz: [0, 0, 0.3] }, axis: [0, 0, 1], limit: { lower: -2.5, upper: 2.5 } },
      { name: 's2', type: 'revolute', parent: 'l1', child: 'l2', origin: { xyz: [0.3, 0, 0] }, axis: [0, 0, 1], limit: { lower: -2.5, upper: 2.5 } },
      { name: 'z_slide', type: 'prismatic', parent: 'l2', child: 'quill', origin: { xyz: [0.25, 0, 0] }, axis: [0, 0, -1], limit: { lower: 0, upper: 0.2 } },
    ],
  };

  const ik = solveInverseKinematics(scara, {
    endEffectorLink: 'quill',
    position: [0.35, 0.25, 0.18],
  }, { initialJointPositions: { s1: 0.2, s2: 0.4, z_slide: 0.05 } });

  assert.equal(ik.converged, true);
  assert.ok(ik.positionError < 1e-4);
  assert.ok(Math.abs(ik.jointPositions.z_slide - 0.12) < 1e-4);

  const env = sampleWorkspaceEnvelope(scara, 'quill', 300, 42);
  assert.equal(env.sampleCount, 300);
  assert.ok(env.maxReachRadius > 0.5 && env.maxReachRadius <= 0.7);
});

test('#1566 inverse kinematics preserves mixed axis signs at an exact or near half-turn', () => {
  const robot = {
    name: 'mixed_axis_wrist', links: [{ name: 'base' }, { name: 'tip' }],
    joints: [{ name: 'turn', type: 'continuous', parent: 'base', child: 'tip',
      origin: { xyz: [0, 0, 0] }, axis: [1, -1, 0] }],
  };
  for (const angle of [Math.PI, Math.PI - 2e-7, -Math.PI + 2e-7, 2.7]) {
    const pose = solveForwardKinematics(robot, { turn: angle }).linkPoses.tip;
    const solved = solveInverseKinematics(robot, {
      endEffectorLink: 'tip', position: pose.position, rotationRpyRad: pose.rotationRpyRad,
    }, { orientationTolRad: 1e-6 });
    assert.ok(solved.converged, `A reachable target at ${angle} rad failed: ${solved.orientationErrorRad}`);
    // Independent orientation check: rotations on this axis are equal iff
    // their joint angles differ by an integer multiple of 2π.
    const delta = solved.jointPositions.turn - angle;
    assert.ok(Math.abs(Math.atan2(Math.sin(delta), Math.cos(delta))) <= 1e-6);
  }
});

test('#1566 exact half-turn tries the equivalent direction when the joint limit blocks the first', () => {
  const robot = {
    name: 'limited_wrist', links: [{ name: 'base' }, { name: 'tip' }],
    joints: [{ name: 'turn', type: 'revolute', parent: 'base', child: 'tip',
      origin: { xyz: [0, 0, 0] }, axis: [1, -1, 0], limit: { lower: -Math.PI, upper: 0 } }],
  };
  const pose = solveForwardKinematics(robot, { turn: -Math.PI }).linkPoses.tip;
  const solved = solveInverseKinematics(robot, {
    endEffectorLink: 'tip', position: pose.position, rotationRpyRad: pose.rotationRpyRad,
  }, { orientationTolRad: 1e-6 });
  assert.ok(solved.converged);
  assert.ok(Math.abs(solved.jointPositions.turn + Math.PI) <= 1e-6);
});

test('#1566 B-Rep native SI inertia -> URDF & MuJoCo MJCF round-trip preserves mass & inertia tensor (< 1e-6)', () => {
  const linkBox = extrudeProfileWithHoles({
    id: 'upper_arm',
    outer: [
      { kind: 'line', start: [0, -35] },
      { kind: 'line', start: [400, -35] },
      { kind: 'line', start: [400, 35] },
      { kind: 'line', start: [0, 35] },
    ],
    from: -30,
    height: 60,
  });
  const inr = computeUrdfInertialFromBrep(linkBox, 2.7);
  assert.equal(inr.siProvenance, 'native-si');
  // Analytical box mass: 0.4 * 0.07 * 0.06 m^3 * 2700 kg/m^3 = 4.536 kg
  assert.ok(Math.abs(inr.massKg - 4.536) < 1e-6, `massKg=${inr.massKg}`);
  assert.ok(Math.abs((inr.origin?.xyz[0] ?? 0) - 0.2) < 1e-6);

  const arm = make6DofArm();
  const brepArm = {
    ...arm,
    links: arm.links.map((l, idx) => (idx === 2 ? { ...l, inertial: inr } : l)),
  };
  const urdfXml = exportUrdfXml(brepArm);
  const parsedUrdf = parseUrdfXml(urdfXml);
  const uInr = parsedUrdf.links[2].inertial;
  assert.ok(uInr);
  assert.ok(Math.abs(uInr.massKg - inr.massKg) < 1e-9);
  assert.ok(Math.abs((uInr.ixx ?? 0) - (inr.ixx ?? 0)) < 1e-9);
  assert.ok(Math.abs((uInr.iyy ?? 0) - (inr.iyy ?? 0)) < 1e-9);
  assert.ok(Math.abs((uInr.izz ?? 0) - (inr.izz ?? 0)) < 1e-9);

  const mjcfXml = exportMjcfXml(brepArm);
  assert.ok(mjcfXml.includes('<mujoco model="barocss_6dof_arm">'));
  assert.ok(mjcfXml.includes('<actuator>'));
  const mjInertials = parseMjcfInertials(mjcfXml);
  const mInr = mjInertials.link2;
  assert.ok(mInr);
  assert.ok(Math.abs(mInr.massKg - inr.massKg) < 1e-9);
  assert.ok(Math.abs((mInr.ixx ?? 0) - (inr.ixx ?? 0)) < 1e-9);
  assert.ok(Math.abs((mInr.iyy ?? 0) - (inr.iyy ?? 0)) < 1e-9);
  assert.ok(Math.abs((mInr.izz ?? 0) - (inr.izz ?? 0)) < 1e-9);
});

test('#1566 self-collision clearance, gravity joint torque, and workspace manipulability heatmap SVG', () => {
  const arm = make6DofArm();
  const clearPose = { j1: 0.3, j2: -0.4, j3: 0.6, j4: 0.1, j5: -0.3, j6: 0 };
  const clearAudit = analyzeRobotSelfCollisionAndTorque(arm, clearPose, { payloadKg: 2.0 });
  assert.equal(clearAudit.selfCollisionClear, true);
  assert.ok(clearAudit.minClearanceM > 0.005, `minClearanceM=${clearAudit.minClearanceM}`);
  assert.equal(clearAudit.withinEffortLimits, true);
  const j2Torque = Math.abs(clearAudit.jointTorques.find(t => t.jointName === 'j2')?.gravityTorqueNm ?? 0);
  const j5Torque = Math.abs(clearAudit.jointTorques.find(t => t.jointName === 'j5')?.gravityTorqueNm ?? 0);
  assert.ok(j2Torque > j5Torque && j2Torque > 5, `expected shoulder torque (${j2Torque}) > wrist (${j5Torque})`);

  // Negative control: arm folded back onto itself -> self-collision detected
  const foldedAudit = analyzeRobotSelfCollisionAndTorque(
    arm,
    { j1: 0, j2: 0.0, j3: 3.12, j4: 0, j5: 0, j6: 0 },
    { linkRadiusM: 0.045 },
  );
  assert.equal(foldedAudit.selfCollisionClear, false);
  assert.ok(foldedAudit.minClearanceM < 0);

  const ws = sampleWorkspaceManipulability(arm, 'tcp', 120, 1566);
  assert.equal(ws.sampleCount, 120);
  assert.ok(ws.maxManipulability > 0);
  const svg = renderWorkspaceManipulabilitySvg(arm, 'tcp', clearPose, ws, [0.55, 0.2, 0.45]);
  assert.ok(svg.includes('<svg') && svg.includes('WORKSPACE &amp; MANIPULABILITY'));
});

test('#4038 [P2]: parseUrdfXml round-trips mesh scale & guards non-finite cylinder/sphere dims; computeUrdfInertialFromBrep validates provenance & rejects zero-mass B-Rep mass-only override', () => {
  // 1. exportUrdfXml <-> parseUrdfXml preserves mesh scale on both visual and collision
  const meshRobot = {
    name: 'scale_bot',
    links: [{
      name: 'l1',
      visual: { geometry: { kind: 'mesh', filename: 'vis.stl', scale: [0.001, 0.001, 0.001] } },
      collision: { geometry: { kind: 'mesh', filename: 'col.stl', scale: [0.002, 0.003, 0.004] } },
    }],
    joints: [],
  };
  const parsedMesh = parseUrdfXml(exportUrdfXml(meshRobot));
  assert.deepEqual(parsedMesh.links[0].visual?.geometry, {
    kind: 'mesh',
    filename: 'vis.stl',
    scale: [0.001, 0.001, 0.001],
  });
  assert.deepEqual(parsedMesh.links[0].collision?.geometry, {
    kind: 'mesh',
    filename: 'col.stl',
    scale: [0.002, 0.003, 0.004],
  });

  // 2. Non-finite / non-positive sphere & cylinder dimensions never propagate NaN
  const badDimXml = [
    '<robot name="r">',
    '  <link name="l1">',
    '    <visual><geometry><cylinder radius="bad" length="-5"/></geometry></visual>',
    '    <collision><geometry><sphere radius="bad"/></geometry></collision>',
    '  </link>',
    '</robot>',
  ].join('\n');
  const parsedBad = parseUrdfXml(badDimXml);
  assert.equal(parsedBad.links[0].visual?.geometry.kind, 'cylinder');
  assert.ok(Number.isFinite(parsedBad.links[0].visual.geometry.radius) && parsedBad.links[0].visual.geometry.radius > 0);
  assert.ok(Number.isFinite(parsedBad.links[0].visual.geometry.length) && parsedBad.links[0].visual.geometry.length > 0);
  assert.equal(parsedBad.links[0].collision?.geometry.kind, 'sphere');
  assert.ok(Number.isFinite(parsedBad.links[0].collision.geometry.radius) && parsedBad.links[0].collision.geometry.radius > 0);

  // 3. computeUrdfInertialFromBrep rejects invalid provenance and zero-mass/degenerate B-Rep mass-only override
  const validBox = extrudeProfileWithHoles({
    id: 'valid_box_4038',
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [20, 0] },
      { kind: 'line', start: [20, 20] },
      { kind: 'line', start: [0, 20] },
    ],
    from: 0,
    height: 20,
  });
  assert.throws(
    () => computeUrdfInertialFromBrep(validBox, 2.7, { massKg: 0.5, provenance: 'invalid' }),
    /provenance/i,
    'computeUrdfInertialFromBrep must reject unknown physicalOverride.provenance',
  );
  const emptyBrep = { ...validBox, id: 'empty_4038', faces: [], shells: [] };
  assert.throws(
    () => computeUrdfInertialFromBrep(emptyBrep, 2.7, { massKg: 0.5, provenance: 'vendor_datasheet' }),
    /inertia|mass|volume/i,
    'computeUrdfInertialFromBrep must reject zero-mass/empty B-Rep in mass-only physicalOverride',
  );
});

test('#5171 analyzeRobotSelfCollisionAndTorque detects adjacent-index sibling collisions and uses leaf <collision> geometry', () => {
  // 1) Bimanual sibling links at adjacent indices (i=1, j=2) crossing at (0.1, 0, 0.5)
  const bimanual = {
    name: 'dual_arm',
    links: [
      { name: 'torso' },
      { name: 'left_arm' },
      { name: 'right_arm' },
      { name: 'left_tip' },
      { name: 'right_tip' },
    ],
    joints: [
      { name: 'jL', type: 'revolute', parent: 'torso', child: 'left_arm', origin: { xyz: [0, 0.1, 0.5], rpy: [0, 0, 0] }, axis: [0, 0, 1] },
      { name: 'jR', type: 'revolute', parent: 'torso', child: 'right_arm', origin: { xyz: [0, -0.1, 0.5], rpy: [0, 0, 0] }, axis: [0, 0, 1] },
      { name: 'jLt', type: 'fixed', parent: 'left_arm', child: 'left_tip', origin: { xyz: [0.2, -0.2, 0], rpy: [0, 0, 0] } },
      { name: 'jRt', type: 'fixed', parent: 'right_arm', child: 'right_tip', origin: { xyz: [0.2, 0.2, 0], rpy: [0, 0, 0] } },
    ],
  };
  const biAudit = analyzeRobotSelfCollisionAndTorque(bimanual, {});
  assert.equal(biAudit.selfCollisionClear, false);
  assert.ok(Math.abs(biAudit.minClearanceM - (-0.07)) < 1e-4, `expected -0.07 m overlap, got ${biAudit.minClearanceM}`);
  assert.deepEqual(biAudit.closestPair, ['left_arm', 'right_arm']);

  // 2) 0.80 m leaf forearm <collision> box folded 135 deg directly through base link at [0, 0, 0]
  const longForearm = {
    name: 'long_forearm',
    links: [
      { name: 'base', collision: { geometry: { kind: 'box', size: [0.3, 0.3, 0.3] } } },
      { name: 'upper' },
      { name: 'forearm', collision: { origin: { xyz: [0.4, 0, 0], rpy: [0, 0, 0] }, geometry: { kind: 'box', size: [0.8, 0.08, 0.08] } } },
    ],
    joints: [
      { name: 'j1', type: 'revolute', parent: 'base', child: 'upper', origin: { xyz: [0, 0, 0.4], rpy: [0, 0, 0] }, axis: [0, 1, 0] },
      { name: 'j2', type: 'revolute', parent: 'upper', child: 'forearm', origin: { xyz: [0.4, 0, 0], rpy: [0, 0, 0] }, axis: [0, 1, 0] },
    ],
  };
  const foldedAudit = analyzeRobotSelfCollisionAndTorque(longForearm, { j1: 0, j2: 2.35619 });
  assert.equal(foldedAudit.selfCollisionClear, false);
  assert.ok(foldedAudit.minClearanceM < -0.2, `expected deep collision overlap, got ${foldedAudit.minClearanceM}`);
  assert.deepEqual(foldedAudit.closestPair, ['base', 'forearm']);

  // 3) Cylinder and sphere <collision> leaf geometry check + clear pose
  const cylSphereBot = {
    name: 'cyl_sphere',
    links: [
      { name: 'base', collision: { geometry: { kind: 'sphere', radius: 0.15 } } },
      { name: 'mid' },
      { name: 'probe', collision: { origin: { xyz: [0, 0, 0.35], rpy: [0, 0, 0] }, geometry: { kind: 'cylinder', radius: 0.04, length: 0.7 } } },
    ],
    joints: [
      { name: 'j1', type: 'revolute', parent: 'base', child: 'mid', origin: { xyz: [0, 0, 0.4], rpy: [0, 0, 0] }, axis: [0, 1, 0] },
      { name: 'j2', type: 'revolute', parent: 'mid', child: 'probe', origin: { xyz: [0, 0, 0.3], rpy: [0, 0, 0] }, axis: [0, 1, 0] },
    ],
  };
  const upright = analyzeRobotSelfCollisionAndTorque(cylSphereBot, { j1: 0, j2: 0 });
  assert.equal(upright.selfCollisionClear, true);
  const inverted = analyzeRobotSelfCollisionAndTorque(cylSphereBot, { j1: 0, j2: Math.PI });
  assert.equal(inverted.selfCollisionClear, false);

  // 4) Zero-length 2-DOF and 3-DOF industrial spherical wrist clusters do not report false self-collisions
  const sphericalWrist2 = {
    name: 'wrist_cluster_2dof',
    links: [{ name: 'arm' }, { name: 'wrist_mid' }, { name: 'flange' }],
    joints: [
      { name: 'w1', type: 'revolute', parent: 'arm', child: 'wrist_mid', origin: { xyz: [0.3, 0, 0] }, axis: [1, 0, 0] },
      { name: 'w2', type: 'revolute', parent: 'wrist_mid', child: 'flange', origin: { xyz: [0, 0, 0] }, axis: [0, 1, 0] },
    ],
  };
  const wristAudit2 = analyzeRobotSelfCollisionAndTorque(sphericalWrist2, { w1: 0.5, w2: 0.5 });
  assert.equal(wristAudit2.selfCollisionClear, true);

  const sphericalWrist3 = {
    name: 'wrist_cluster_3dof',
    links: [{ name: 'arm' }, { name: 'w1' }, { name: 'w2' }, { name: 'flange' }],
    joints: [
      { name: 'j4', type: 'revolute', parent: 'arm', child: 'w1', origin: { xyz: [0.3, 0, 0] }, axis: [1, 0, 0] },
      { name: 'j5', type: 'revolute', parent: 'w1', child: 'w2', origin: { xyz: [0, 0, 0] }, axis: [0, 1, 0] },
      { name: 'j6', type: 'revolute', parent: 'w2', child: 'flange', origin: { xyz: [0, 0, 0] }, axis: [1, 0, 0] },
    ],
  };
  const wristAudit3 = analyzeRobotSelfCollisionAndTorque(sphericalWrist3, { j4: 0.4, j5: -0.6, j6: 0.8 });
  assert.equal(wristAudit3.selfCollisionClear, true);
});
