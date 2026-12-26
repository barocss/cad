import test from 'node:test';
import assert from 'node:assert/strict';
import type { Brep } from '@barocss/cad';
import { emptyDoc, rectanglePart, withNode, type ModelNode, type StudioDoc } from '../src/engine/doc';
import { evaluatePart, partBreps } from '../src/engine/evaluate';
import { faceTableOf } from '../src/assembly/faces';
import { solveDoc } from '../src/assembly/edit';
import type { Mate } from '../src/assembly/mates';
import {
  buildMotionLoadCaseFromContactStudy,
  solveCamFollowerContactSweep,
} from '../src/assembly/contactSolver';
import type { MechanismBody, MechanismJoint } from '../src/assembly/mechanismSolver';
import { add, cross, len, sub, type Vec3 } from '../src/engine/vec3';
import { forwardKinematics } from '../src/robot/fk';
import { camFacesOf, camLiftOf, camRate, camValue } from '../src/robot/cam';
import { gravityRawOf, robotViewOf, sweepOf, treeOf } from '../src/robot/verbs';

const DEG = Math.PI / 180;
const evaluate = async (doc: StudioDoc) => evaluatePart(doc, 1);

async function buildView(doc: StudioDoc) {
  const b = evaluatePart(doc, 1);
  return robotViewOf(doc, b.ok ? b.bodies : [], evaluate);
}

function buildRectBrep(x0: number, x1: number, y0: number, y1: number, height: number): Brep {
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [x0, y0], max: [x1, y1] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height });
  const breps = partBreps(doc);
  assert.ok(breps.length >= 1, 'Expected rectangular B-Rep');
  return breps[0].brep;
}

function buildCylinderBrep(cx: number, cy: number, radius: number, height: number): Brep {
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [cx, cy], radius });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height });
  const breps = partBreps(doc);
  assert.ok(breps.length >= 1, 'Expected cylindrical B-Rep');
  return breps[0].brep;
}

function buildHarmonicNurbsCamBrep(baseRadius: number, lift: number, height: number): Brep {
  const nCtrl = 32;
  const pts: [number, number][] = [];
  for (let k = 0; k < nCtrl; k++) {
    const phi = (2 * Math.PI * k) / nCtrl;
    const r = baseRadius + 0.5 * lift * (1 - Math.cos(phi));
    pts.push([r * Math.cos(phi), r * Math.sin(phi)]);
  }
  let doc = emptyDoc();
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'polygon',
    points: pts,
    spline: true,
    closed: true,
  } as never);
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height });
  const breps = partBreps(doc);
  assert.ok(breps.length >= 1, 'Expected smooth NURBS cam B-Rep');
  return breps[0].brep;
}

function netMomentAboutOriginNMM(loads: readonly { readonly applicationPointMM: readonly number[]; readonly forceN: readonly number[]; readonly momentNMM?: readonly number[] }[]): Vec3 {
  let total: Vec3 = [0, 0, 0];
  for (const l of loads) {
    total = add(total, cross(l.applicationPointMM as Vec3, l.forceN as Vec3));
    if (l.momentNMM) total = add(total, l.momentNMM as Vec3);
  }
  return total;
}

test('Cam-Follower Torture 1: Wide-arc (>338.8 deg) single-face & 352-deg revolved eccentric cam + 2:1 gear drive + pushed valve train matches exact support lift & virtual-work gravity torque', async () => {
  // Part A: Direct single-face 354-deg cylindrical lobe (6-deg keyway flat at 180 deg, R = 25 mm, eccentric center [6, 0, 0]).
  // With old 17-point edge sampling (22.5-deg spacing > 6-deg missing flat), camLiftOf inverted arc.from and produced >3 mm lift errors!
  let singleArcDoc = withNode(emptyDoc(), {
    kind: 'sketch',
    profile: 'loop',
    segments: [
      { kind: 'line', start: [6 + 25 * Math.cos(177 * DEG), 25 * Math.sin(177 * DEG)] },
      { kind: 'arc', start: [6 + 25 * Math.cos(-177 * DEG), 25 * Math.sin(-177 * DEG)], center: [6, 0], direction: 'ccw' },
    ],
  } as never);
  singleArcDoc = withNode(singleArcDoc, { kind: 'extrude', sketch: 0, height: 10 } as never);
  const rawFaces = camFacesOf(singleArcDoc);
  // Also merge the outer cylindrical face boundary samples into a single 354-deg cylindrical CamFace to test single-face >338.8 deg directly:
  const cylSamples = rawFaces.filter(f => f.kind === 'cylinder' && f.outer);
  assert.ok(cylSamples.length >= 1);
  const merged354Face = {
    name: 'lobe354',
    kind: 'cylinder' as const,
    c: [6, 0, 0] as const,
    a: [0, 0, 1] as const,
    r: 25,
    outer: true,
    pts: cylSamples.flatMap(f => f.pts),
  };
  const lift354 = camLiftOf({
    mate: 'm_354',
    cam: 'cam',
    follower: 'fol',
    faces: [merged354Face],
    place: p => [p[0], p[1], p[2]],
    turn: p => [p[0], p[1], p[2]],
    o: [0, 0, 0],
    a: [0, 0, 1],
    u: [1, 0, 0],
    w: [1, 0, 0],
    lo: 1,
    hi: 9,
  });
  assert.equal(lift354.arcs.length, 1);
  assert.ok(
    Math.abs(lift354.arcs[0].width / DEG - 354) < 0.2,
    `Expected single-face wide-arc span ~354 deg without inversion, got ${(lift354.arcs[0].width / DEG).toFixed(3)} deg`,
  );
  for (const deg of [0, 30, 60, 90, 120, 150, 175, -60, -120, -175]) {
    const actualLift = camValue(lift354, deg * DEG);
    const expectedLift = 6 * (Math.cos(deg * DEG) - 1);
    assert.ok(
      Math.abs(actualLift - expectedLift) < 1e-9,
      `Single-face 354-deg lobe lift error at ${deg} deg: expected ${expectedLift}, got ${actualLift}`,
    );
  }

  // Part B: Full 3D assembly with 352-deg revolved eccentric cam + mate-connector offset + 2:1 gear drive + flat tappet + pushed valve!
  const revCam: StudioDoc = {
    ...emptyDoc(),
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [4, 0], max: [24, 8] } as ModelNode,
      { id: 'n1', kind: 'revolve', sketch: 0, axis: 'y', origin: [0, 0], angle: 352 } as ModelNode,
    ],
    outputs: { b1: { node: 1, side: 'solid' } },
    nextId: 2,
  };

  const evCam = evaluatePart(revCam, 1);
  assert.equal(evCam.ok, true, '352-deg revolved cam must build cleanly');
  const camFT = faceTableOf(revCam);
  const outerLobeEntry = Object.entries(camFT).find(([, f]) => f.kind === 'cylinder' && f.outer && Math.abs(f.radius - 24) < 0.5);
  const innerBoreEntry = Object.entries(camFT).find(([, f]) => f.kind === 'cylinder' && !f.outer && Math.abs(f.radius - 4) < 0.5);
  assert.ok(outerLobeEntry && innerBoreEntry, 'Expected 352-deg outer R=24 lobe and inner R=4 bore');

  const faceByNormal = (d: StudioDoc, n: Vec3) =>
    Object.entries(faceTableOf(d)).find(([k, f]) => !k.startsWith('origin:') && f.kind === 'plane' && len(sub(f.normal, n)) < 1e-6)![0];

  const camBotInRot90 = faceByNormal(revCam, [0, -1, 0]);

  let base = rectanglePart(220, 140, 10);
  base = withNode(base, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [30, 70], radius: 4 } as never);
  base = withNode(base, { kind: 'hole', parent: { node: 2, side: 'solid' }, center: [80, 70], radius: 4 } as never);

  let crankDisk = withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 12 } as never);
  crankDisk = withNode(crankDisk, { kind: 'extrude', sketch: 0, height: 8 } as never);
  crankDisk = withNode(crankDisk, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [0, 0], radius: 4 } as never);

  const guide = rectanglePart(90, 12, 10);
  const tappet = rectanglePart(24, 44, 8);
  const valve = rectanglePart(30, 16, 8);

  const tapLeft = faceByNormal(tappet, [-1, 0, 0]);
  const tapRight = faceByNormal(tappet, [1, 0, 0]);
  const tapFront = faceByNormal(tappet, [0, -1, 0]);
  const valLeft = faceByNormal(valve, [-1, 0, 0]);
  const valFront = faceByNormal(valve, [0, -1, 0]);
  const guideBack = faceByNormal(guide, [0, 1, 0]);

  const chainDoc = solveDoc({
    ...base,
    instances: [
      { id: 'crank', name: 'Crank', doc: crankDisk, position: [30, 70, 10], rotation: [0, 0, 0] },
      { id: 'cam', name: 'Cam', doc: revCam, position: [74, 70, 10], rotation: [90, 0, 0] },
      { id: 'guide', name: 'Guide', doc: guide, position: [95, 36, 19], rotation: [0, 0, 0], grounded: true },
      { id: 'tappet', name: 'Tappet', doc: tappet, position: [98, 48, 11], rotation: [0, 0, 0] },
      { id: 'valve', name: 'Valve', doc: valve, position: [122, 48, 11], rotation: [0, 0, 0] },
    ],
    mates: [
      { id: 'crank_c', kind: 'concentric', a: { part: 'base', face: 'n2.side0' }, b: { part: 'crank', face: 'n2.side0' } },
      { id: 'crank_z', kind: 'coincident', a: { part: 'base', face: 'n1.top' }, b: { part: 'crank', face: 'n1.bottom' } },
      { id: 'cam_c', kind: 'concentric', a: { part: 'base', face: 'n3.side0' }, b: { part: 'cam', face: innerBoreEntry[0], at: { offset: [6, 0, 0] } } },
      { id: 'cam_z', kind: 'coincident', a: { part: 'base', face: 'n1.top' }, b: { part: 'cam', face: camBotInRot90 } },
      { id: 'gear_2to1', kind: 'gear', a: { part: 'crank', face: 'n2.side0' }, b: { part: 'cam', face: innerBoreEntry[0], at: { offset: [6, 0, 0] } }, ratio: 0.5 },
      { id: 'tap_z', kind: 'coincident', a: { part: 'guide', face: 'n1.bottom' }, b: { part: 'tappet', face: 'n1.top' } },
      { id: 'tap_y', kind: 'coincident', a: { part: 'guide', face: guideBack }, b: { part: 'tappet', face: tapFront } },
      { id: 'cam_lobe', kind: 'cam', a: { part: 'cam', face: outerLobeEntry[0] }, b: { part: 'tappet', face: tapLeft } },
      { id: 'val_z', kind: 'coincident', a: { part: 'guide', face: 'n1.bottom' }, b: { part: 'valve', face: 'n1.top' } },
      { id: 'val_y', kind: 'coincident', a: { part: 'guide', face: guideBack }, b: { part: 'valve', face: valFront } },
      { id: 'val_push', kind: 'cam', a: { part: 'tappet', face: tapRight }, b: { part: 'valve', face: valLeft } },
    ] as Mate[],
  }).doc;

  const view = await buildView(chainDoc);
  const tree = treeOf(view);
  assert.deepEqual(tree.problems, [], `Unexpected jointTree problems: ${JSON.stringify(tree.problems)}`);

  const crankJ = tree.joints.find(j => j.child === 'crank')!;
  const camJ = tree.joints.find(j => j.child === 'cam')!;
  const tapJ = tree.joints.find(j => j.child === 'tappet')!;
  const valJ = tree.joints.find(j => j.child === 'valve')!;
  assert.ok(tapJ.cam, 'Expected cam coupling on tappet');

  const totalArcWidthDeg = tapJ.cam!.arcs.reduce((s, a) => s + a.width, 0) / DEG;
  assert.ok(
    Math.abs(totalArcWidthDeg - 352) < 0.5,
    `Expected total revolved outer arc width ~352 deg, got ${totalArcWidthDeg.toFixed(3)} deg`,
  );

  const tapSign = tapJ.axis[0] >= 0 ? 1 : -1;
  const valSign = valJ.axis[0] >= 0 ? 1 : -1;
  const camAxisSign = camJ.axis[2] >= 0 ? 1 : -1;

  for (let k = 2; k <= 34; k++) {
    const worldCamDeg = k * 10;
    const qCamTarget = camAxisSign * worldCamDeg * DEG;
    const crankRad = qCamTarget / camJ.mimic!.multiplier;
    const fk = forwardKinematics(tree, { [crankJ.key]: crankRad });
    const expectedWorldLift = 6 * (1 - Math.cos(worldCamDeg * DEG));
    const actualTapLift = tapSign * fk.values[tapJ.key];
    const actualValLift = valSign * fk.values[valJ.key];
    assert.ok(
      Math.abs(actualTapLift - expectedWorldLift) < 1e-5,
      `Wide-arc cam lift mismatch at worldCamDeg=${worldCamDeg}: expected ${expectedWorldLift.toFixed(6)}, got ${actualTapLift.toFixed(6)}`,
    );
    assert.ok(Math.abs(actualValLift - actualTapLift) < 1e-9);
  }

  // Gravity virtual-work oracle along -X gravity ([-9.80665, 0, 0] m/s^2):
  const tapMassKg = (24 * 44 * 8) * 2.7e-6;
  const valMassKg = (30 * 16 * 8) * 2.7e-6;
  const gX = -9.80665;
  for (const worldCamDeg of [45, 90, 135, 225]) {
    const qCamTarget = camAxisSign * worldCamDeg * DEG;
    const crankRad = qCamTarget / camJ.mimic!.multiplier;
    const grav = gravityRawOf(view, { [crankJ.key]: crankRad }, [gX, 0, 0], tree);
    const crankTau = grav.generalized[crankJ.key];
    const dqTapDcam = camRate(tapJ.cam!, qCamTarget);
    const dxWorldDcrankMeters = (tapSign * dqTapDcam * camJ.mimic!.multiplier) * 1e-3;
    const camOwnShareNm = grav.torques[crankJ.key] + camJ.mimic!.multiplier * grav.torques[camJ.key];
    const expectedTauNm = camOwnShareNm - (tapMassKg + valMassKg) * gX * dxWorldDcrankMeters;
    assert.ok(
      Math.abs(crankTau - expectedTauNm) < 1e-5,
      `Virtual-work gravity torque mismatch at worldCamDeg=${worldCamDeg}: expected ${expectedTauNm.toFixed(7)} N*m, got ${crankTau.toFixed(7)} N*m`,
    );
  }

  // Certified sweep over 90 deg camshaft turn: cam & push seats certify clear without false collision!
  const sw = sweepOf(view, {}, { [crankJ.key]: (camAxisSign * 90 * DEG) / camJ.mimic!.multiplier });
  assert.equal(sw.reply.clear, true, `Expected certified sweep clear, got ${JSON.stringify(sw.reply)}`);
  assert.equal(sw.reply.designed.length, 2, 'Expected both cam-tappet and tappet-valve push seats in designed exemptions');
});

test('Cam-Follower Torture 2: Flat-faced follower 3D sliding friction, 6-DOF guide moment equilibrium, cam shaft torque & warm-bracket sweep accuracy', () => {
  const Rc = 25;
  const e = 8;
  const camBrep = buildCylinderBrep(0, e, Rc, 10);
  const flatFollowerBrep = buildRectBrep(-30, 30, 0, 8, 10);

  const camJoint: MechanismJoint = {
    id: 'cam_rev',
    kind: 'revolute',
    bodyA: 'ground',
    bodyB: 'cam',
    frameA: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
    frameB: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
  };
  const folJoint: MechanismJoint = {
    id: 'fol_slide',
    kind: 'slider',
    bodyA: 'ground',
    bodyB: 'follower',
    frameA: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 1, 0] },
    frameB: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 1, 0] },
  };
  const bodies: MechanismBody[] = [
    { id: 'ground', grounded: true, position: [0, 0, 0], rotation: [0, 0, 0] },
    { id: 'cam', position: [0, 0, 0], rotation: [0, 0, 0] },
    { id: 'follower', position: [0, 40, 0], rotation: [0, 0, 0] },
  ];

  const sweep = solveCamFollowerContactSweep({
    bodies,
    joints: [camJoint, folJoint],
    geometries: [
      { id: 'cam', brep: camBrep },
      { id: 'follower', brep: flatFollowerBrep },
    ],
    camBodyId: 'cam',
    followerBodyId: 'follower',
    camJointId: 'cam_rev',
    followerJointId: 'fol_slide',
    followerParameter: 'positionMm',
    followerRange: [10, 42],
    camAngleRangeDeg: [0, 360],
    steps: 36,
    verifyInterferenceVolume: true,
  });

  assert.equal(sweep.ok, true);
  assert.ok(sweep.maxInterferenceVolumeMm3 <= 1e-6);

  for (const st of sweep.steps) {
    const expectedY = Rc + e * Math.cos(st.camAngleDeg * DEG);
    assert.ok(
      Math.abs(st.followerValue - expectedY) < 1e-5,
      `Flat-follower lift error at ${st.camAngleDeg} deg: expected ${expectedY}, got ${st.followerValue}`,
    );
  }

  const mu = 0.25;
  for (const omega of [20, -20]) {
    const folLc = buildMotionLoadCaseFromContactStudy({
      kind: 'cam-follower',
      sweep,
      targetBodyId: 'follower',
      camBodyId: 'cam',
      followerBodyId: 'follower',
      camJoint,
      followerJoint: folJoint,
      springPreloadN: 100,
      springStiffnessNPerMm: 15,
      followerMassKg: 0.4,
      camAngularSpeedRadPerS: omega,
      frictionCoefficient: mu,
    });
    const camLc = buildMotionLoadCaseFromContactStudy({
      kind: 'cam-follower',
      sweep,
      targetBodyId: 'cam',
      camBodyId: 'cam',
      followerBodyId: 'follower',
      camJoint,
      followerJoint: folJoint,
      springPreloadN: 100,
      springStiffnessNPerMm: 15,
      followerMassKg: 0.4,
      camAngularSpeedRadPerS: omega,
      frictionCoefficient: mu,
    });
    assert.equal(folLc.ok, true);
    assert.equal(camLc.ok, true);

    const step0Fol = folLc.reactionHistory[0];
    const step0Cam = camLc.reactionHistory[0];
    const contactFol0 = step0Fol.worldLoads.find(l => l.kind === 'contact')!;
    const guideFol0 = step0Fol.worldLoads.find(l => l.kind === 'joint')!;
    const shaftCam0 = step0Cam.worldLoads.find(l => l.kind === 'joint')!;

    const fn0 = contactFol0.forceN[1];
    const expectedFx0 = -Math.sign(omega) * mu * fn0;
    assert.ok(fn0 > 300, `Expected spring + inertial normal force > 300 N at peak lift, got ${fn0}`);
    assert.ok(
      Math.abs(contactFol0.forceN[0] - expectedFx0) < 1e-6,
      `Expected lateral Coulomb friction Fx=${expectedFx0.toFixed(4)} N for omega=${omega}, got ${contactFol0.forceN[0].toFixed(4)} N`,
    );
    assert.ok(
      Math.abs(guideFol0.forceN[0] + expectedFx0) < 1e-6,
      `Slider guide must react lateral friction (-Fx), got ${guideFol0.forceN[0]}`,
    );
    assert.ok(guideFol0.momentNMM && len(guideFol0.momentNMM) > 1000, 'Expected non-zero slider guide tipping reaction moment');

    const expectedShaftTorqueZ = Math.sign(omega) * 33 * mu * fn0;
    assert.ok(
      shaftCam0.momentNMM && Math.abs(shaftCam0.momentNMM[2] - expectedShaftTorqueZ) < 1e-4,
      `Expected cam shaft friction torque Mz=${expectedShaftTorqueZ.toFixed(3)} N*mm, got ${shaftCam0.momentNMM?.[2]}`,
    );

    for (let i = 0; i < sweep.steps.length; i++) {
      assert.ok(folLc.reactionHistory[i].netForceImbalanceN < 1e-9);
      assert.ok(camLc.reactionHistory[i].netForceImbalanceN < 1e-9);
      const mImbFol = len(netMomentAboutOriginNMM(folLc.reactionHistory[i].worldLoads));
      const mImbCam = len(netMomentAboutOriginNMM(camLc.reactionHistory[i].worldLoads));
      assert.ok(mImbFol < 1e-6, `Follower 6-DOF moment imbalance at step ${i}: ${mImbFol}`);
      assert.ok(mImbCam < 1e-6, `Cam 6-DOF moment imbalance at step ${i}: ${mImbCam}`);
    }
  }
});

test('Cam-Follower Torture 3: Pivoted oscillating rocker-arm roller follower matches law-of-cosines angular lift, acute pressure angle & 6-DOF pivot torque balance', () => {
  const Rc = 18;
  const Rf = 6;
  const e = 6;
  const L = 42;
  const camBrep = buildCylinderBrep(0, e, Rc, 10);
  const rockerRollerBrep = buildCylinderBrep(L, 0, Rf, 10);

  const camJoint: MechanismJoint = {
    id: 'cam_rev',
    kind: 'revolute',
    bodyA: 'ground',
    bodyB: 'cam',
    frameA: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
    frameB: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
  };
  const rockerJoint: MechanismJoint = {
    id: 'rocker_rev',
    kind: 'revolute',
    bodyA: 'ground',
    bodyB: 'rocker',
    frameA: { origin: [-L, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
    frameB: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
  };
  const bodies: MechanismBody[] = [
    { id: 'ground', grounded: true, position: [0, 0, 0], rotation: [0, 0, 0] },
    { id: 'cam', position: [0, 0, 0], rotation: [0, 0, 0] },
    { id: 'rocker', position: [-L, 0, 0], rotation: [0, 0, 45] },
  ];

  const sweep = solveCamFollowerContactSweep({
    bodies,
    joints: [camJoint, rockerJoint],
    geometries: [
      { id: 'cam', brep: camBrep },
      { id: 'rocker', brep: rockerRollerBrep },
    ],
    camBodyId: 'cam',
    followerBodyId: 'rocker',
    camJointId: 'cam_rev',
    followerJointId: 'rocker_rev',
    followerParameter: 'angleDeg',
    followerRange: [10, 65],
    camAngleRangeDeg: [0, 360],
    steps: 36,
  });

  assert.equal(sweep.ok, true);
  assert.equal(sweep.steps.length, 37);
  assert.ok(
    sweep.maxPressureAngleDeg > 1 && sweep.maxPressureAngleDeg < 35,
    `Expected acute rocker-arm pressure angle in (1, 35) deg, got ${sweep.maxPressureAngleDeg.toFixed(2)} deg`,
  );

  let maxDegErr = 0;
  for (const st of sweep.steps) {
    const th = st.camAngleDeg * DEG;
    const vx = L - e * Math.sin(th);
    const vy = e * Math.cos(th);
    const D = Math.hypot(vx, vy);
    const beta = Math.atan2(vy, vx);
    const cosGamma = (L * L + D * D - (Rc + Rf) ** 2) / (2 * L * D);
    const expectedPhiDeg = (beta + Math.acos(cosGamma)) / DEG;
    const err = Math.abs(st.followerValue - expectedPhiDeg);
    if (err > maxDegErr) maxDegErr = err;
  }
  assert.ok(maxDegErr < 1e-4, `Expected rocker-arm law-of-cosines angle error < 1e-4 deg, got ${maxDegErr} deg`);

  const rockerLoads = buildMotionLoadCaseFromContactStudy({
    kind: 'cam-follower',
    sweep,
    targetBodyId: 'rocker',
    camBodyId: 'cam',
    followerBodyId: 'rocker',
    camJoint,
    followerJoint: rockerJoint,
    springPreloadN: 80,
    springStiffnessNPerMm: 10,
    followerMassKg: 0.2,
    camAngularSpeedRadPerS: 30,
    frictionCoefficient: 0.12,
  });
  assert.equal(rockerLoads.ok, true);
  assert.ok(
    !rockerLoads.diagnostics.some(d => d.code === 'SELF_LOCKING_FRICTION'),
    `Unexpected false SELF_LOCKING_FRICTION on rocker-arm follower: ${JSON.stringify(rockerLoads.diagnostics)}`,
  );
  for (const step of rockerLoads.reactionHistory) {
    assert.ok(step.netForceImbalanceN < 1e-9);
    assert.ok(len(netMomentAboutOriginNMM(step.worldLoads)) < 1e-6);
  }
});

test('Cam-Follower Torture 4: Warm-bracketed 36-step NURBS harmonic cam sweep accuracy & steep pressure angle + high friction triggers SELF_LOCKING_FRICTION', () => {
  const nurbsCam = buildHarmonicNurbsCamBrep(20, 10, 10);
  const flatFol = buildRectBrep(-30, 30, 0, 8, 10);
  const camJoint: MechanismJoint = {
    id: 'cam_rev',
    kind: 'revolute',
    bodyA: 'ground',
    bodyB: 'cam',
    frameA: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
    frameB: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
  };
  const folJoint: MechanismJoint = {
    id: 'fol_slide',
    kind: 'slider',
    bodyA: 'ground',
    bodyB: 'follower',
    frameA: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 1, 0] },
    frameB: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 1, 0] },
  };

  const nurbsSweep = solveCamFollowerContactSweep({
    bodies: [
      { id: 'ground', grounded: true, position: [0, 0, 0], rotation: [0, 0, 0] },
      { id: 'cam', position: [0, 0, 0], rotation: [0, 0, 0] },
      { id: 'follower', position: [0, 40, 0], rotation: [0, 0, 0] },
    ],
    joints: [camJoint, folJoint],
    geometries: [
      { id: 'cam', brep: nurbsCam },
      { id: 'follower', brep: flatFol },
    ],
    camBodyId: 'cam',
    followerBodyId: 'follower',
    camJointId: 'cam_rev',
    followerJointId: 'fol_slide',
    followerParameter: 'positionMm',
    followerRange: [10, 45],
    steps: 36,
  });
  assert.equal(nurbsSweep.ok, true);
  assert.ok(Math.abs(nurbsSweep.totalLift - 10) < 0.02);

  // Offset roller follower with high eccentricity (Rc=14, Rf=4, e=12 => max pressure angle ~41.8 deg) under mu=1.5 MUST detect SELF_LOCKING_FRICTION!
  const steepCam = buildCylinderBrep(0, 12, 14, 10);
  const steepRoller = buildCylinderBrep(0, 0, 4, 10);
  const steepSweep = solveCamFollowerContactSweep({
    bodies: [
      { id: 'ground', grounded: true, position: [0, 0, 0], rotation: [0, 0, 0] },
      { id: 'cam', position: [0, 0, 0], rotation: [0, 0, 0] },
      { id: 'follower', position: [0, 35, 0], rotation: [0, 0, 0] },
    ],
    joints: [camJoint, folJoint],
    geometries: [
      { id: 'cam', brep: steepCam },
      { id: 'follower', brep: steepRoller },
    ],
    camBodyId: 'cam',
    followerBodyId: 'follower',
    camJointId: 'cam_rev',
    followerJointId: 'fol_slide',
    followerParameter: 'positionMm',
    followerRange: [2, 35],
    steps: 36,
  });
  assert.equal(steepSweep.ok, true);
  assert.ok(steepSweep.maxPressureAngleDeg > 38);

  const lockedLoads = buildMotionLoadCaseFromContactStudy({
    kind: 'cam-follower',
    sweep: steepSweep,
    targetBodyId: 'follower',
    camBodyId: 'cam',
    followerBodyId: 'follower',
    camJoint,
    followerJoint: folJoint,
    springPreloadN: 100,
    camAngularSpeedRadPerS: -15,
    frictionCoefficient: 1.5,
  });
  assert.equal(lockedLoads.ok, true);
  assert.ok(
    lockedLoads.diagnostics.some(d => d.code === 'SELF_LOCKING_FRICTION'),
    'Expected SELF_LOCKING_FRICTION warning on steep pressure angle with mu = 1.5',
  );
});

function buildEquationNurbsCamBrep(xExpr: string, yExpr: string, height: number, samples = 64): Brep {
  let doc = emptyDoc();
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'equation-curve',
    mode: 'parametric',
    xExpr,
    yExpr,
    tMin: 0,
    tMax: 2 * Math.PI,
    rangeUnit: 'rad',
    samples,
    close: 'none',
  } as never);
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height });
  const breps = partBreps(doc);
  assert.ok(breps.length >= 1, 'Expected equation-curve NURBS cam B-Rep');
  return breps[0].brep;
}

test('Cam-Follower Torture 5: True NURBS & eccentric cam sweeps (flat + roller), non-convex 3-lobe concave-pocket handoff, discontinuous step-cam fallback, tilted/reversed-polarity direct poser & coupled LM fallback', () => {
  // 1. True freeform cubic NURBS harmonic cam (r(t) = 20 + 5*(1 - cos(t))) vs flat & cylindrical roller followers:
  // verify pre-compiled analytic D0/D1/D2 evaluators, |delta lift| < 1e-4 mm vs cold full-range oracle, and fast throughput.
  const baseR = 20;
  const lift = 10;
  const trueNurbsCam = buildEquationNurbsCamBrep(
    `(${baseR} + ${0.5 * lift} * (1 - cos(t))) * cos(t)`,
    `(${baseR} + ${0.5 * lift} * (1 - cos(t))) * sin(t)`,
    10,
  );
  const flatFol = buildRectBrep(-32, 32, 0, 8, 10);
  const rollerR = 6;
  const rollerFol = buildCylinderBrep(0, 0, rollerR, 10);

  const camJoint: MechanismJoint = {
    id: 'cam_rev',
    kind: 'revolute',
    bodyA: 'ground',
    bodyB: 'cam',
    frameA: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
    frameB: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
  };
  const folJoint: MechanismJoint = {
    id: 'fol_slide',
    kind: 'slider',
    bodyA: 'ground',
    bodyB: 'follower',
    frameA: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 1, 0] },
    frameB: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 1, 0] },
  };
  const bodies: MechanismBody[] = [
    { id: 'ground', grounded: true, position: [0, 0, 0], rotation: [0, 0, 0] },
    { id: 'cam', position: [0, 0, 0], rotation: [0, 0, 0] },
    { id: 'follower', position: [0, 42, 0], rotation: [0, 0, 0] },
  ];

  const tFlat0 = performance.now();
  const nurbsFlatSweep = solveCamFollowerContactSweep({
    bodies,
    joints: [camJoint, folJoint],
    geometries: [
      { id: 'cam', brep: trueNurbsCam },
      { id: 'follower', brep: flatFol },
    ],
    camBodyId: 'cam',
    followerBodyId: 'follower',
    camJointId: 'cam_rev',
    followerJointId: 'fol_slide',
    followerParameter: 'positionMm',
    followerRange: [10, 45],
    camAngleRangeDeg: [0, 360],
    steps: 36,
    verifyInterferenceVolume: true,
  });
  const nurbsFlatMs = performance.now() - tFlat0;
  assert.equal(nurbsFlatSweep.ok, true);
  assert.equal(nurbsFlatSweep.steps.length, 37);
  assert.equal(nurbsFlatSweep.maxInterferenceVolumeMm3, 0);
  assert.ok(nurbsFlatMs < 600, `Expected 36-step NURBS flat-follower sweep < 600 ms, took ${nurbsFlatMs.toFixed(2)} ms`);

  const tRoller0 = performance.now();
  const nurbsRollerSweep = solveCamFollowerContactSweep({
    bodies,
    joints: [camJoint, folJoint],
    geometries: [
      { id: 'cam', brep: trueNurbsCam },
      { id: 'follower', brep: rollerFol },
    ],
    camBodyId: 'cam',
    followerBodyId: 'follower',
    camJointId: 'cam_rev',
    followerJointId: 'fol_slide',
    followerParameter: 'positionMm',
    followerRange: [14, 52],
    camAngleRangeDeg: [0, 360],
    steps: 36,
    verifyInterferenceVolume: true,
  });
  const nurbsRollerMs = performance.now() - tRoller0;
  assert.equal(nurbsRollerSweep.ok, true);
  assert.equal(nurbsRollerSweep.steps.length, 37);
  assert.equal(nurbsRollerSweep.maxInterferenceVolumeMm3, 0);
  assert.ok(nurbsRollerMs < 600, `Expected 36-step NURBS roller-follower sweep < 600 ms, took ${nurbsRollerMs.toFixed(2)} ms`);

  // Verify |delta lift| < 1e-4 mm against cold full-range single-pose solves across all 37 angles
  for (let i = 0; i < 37; i++) {
    const deg = nurbsFlatSweep.steps[i].camAngleDeg;
    const coldFlat = solveCamFollowerContactSweep({
      bodies,
      joints: [camJoint, folJoint],
      geometries: [{ id: 'cam', brep: trueNurbsCam }, { id: 'follower', brep: flatFol }],
      camBodyId: 'cam',
      followerBodyId: 'follower',
      camJointId: 'cam_rev',
      followerJointId: 'fol_slide',
      followerParameter: 'positionMm',
      followerRange: [10, 45],
      camAngleRangeDeg: [deg, deg],
      steps: 1,
    });
    assert.ok(
      Math.abs(nurbsFlatSweep.steps[i].followerValue - coldFlat.steps[0].followerValue) < 1e-4,
      `Warm vs cold NURBS flat lift mismatch at ${deg} deg: ${nurbsFlatSweep.steps[i].followerValue} vs ${coldFlat.steps[0].followerValue}`,
    );

    const coldRoller = solveCamFollowerContactSweep({
      bodies,
      joints: [camJoint, folJoint],
      geometries: [{ id: 'cam', brep: trueNurbsCam }, { id: 'follower', brep: rollerFol }],
      camBodyId: 'cam',
      followerBodyId: 'follower',
      camJointId: 'cam_rev',
      followerJointId: 'fol_slide',
      followerParameter: 'positionMm',
      followerRange: [14, 52],
      camAngleRangeDeg: [deg, deg],
      steps: 1,
    });
    assert.ok(
      Math.abs(nurbsRollerSweep.steps[i].followerValue - coldRoller.steps[0].followerValue) < 1e-4,
      `Warm vs cold NURBS roller lift mismatch at ${deg} deg: ${nurbsRollerSweep.steps[i].followerValue} vs ${coldRoller.steps[0].followerValue}`,
    );
  }

  // 2. Adversarial Non-Convex 3-Lobe Concave-Pocket NURBS Cam: r(t) = 18 + 6*cos(3*t) (r in [12, 24] mm).
  // Flat follower bridges across two lobes simultaneously at 30/150/270 deg (discontinuous jump in contact parameter u*!),
  // while roller follower tracks into and out of the 3 concave valleys without getting trapped in a receding lobe basin.
  const triLobeCam = buildEquationNurbsCamBrep(
    '(18 + 6 * cos(3 * t)) * cos(t)',
    '(18 + 6 * cos(3 * t)) * sin(t)',
    10,
    60,
  );
  const triFlatSweep = solveCamFollowerContactSweep({
    bodies,
    joints: [camJoint, folJoint],
    geometries: [{ id: 'cam', brep: triLobeCam }, { id: 'follower', brep: flatFol }],
    camBodyId: 'cam',
    followerBodyId: 'follower',
    camJointId: 'cam_rev',
    followerJointId: 'fol_slide',
    followerParameter: 'positionMm',
    followerRange: [8, 36],
    camAngleRangeDeg: [0, 360],
    steps: 36,
    verifyInterferenceVolume: true,
  });
  assert.equal(triFlatSweep.ok, true);
  assert.equal(triFlatSweep.maxInterferenceVolumeMm3, 0);
  // Peak lobe height at 90/210/330 deg is 24 mm; at 30/150/270 deg the concave valley sits at y = 12 mm, while the
  // flat follower bridges across both flanking lobes at exact root 16*s^3 - 6*s - 3 = 0 (s* = 0.784752 => y* = 16.10849 mm)!
  assert.ok(Math.abs(triFlatSweep.maxFollowerValue - 24) < 0.03, `Expected 3-lobe peak ~24 mm, got ${triFlatSweep.maxFollowerValue}`);
  assert.ok(
    Math.abs(triFlatSweep.minFollowerValue - 16.10849) < 0.02,
    `Flat follower must bridge across y=12 mm concave pocket at exact 16.10849 mm dual-lobe tangent height, got ${triFlatSweep.minFollowerValue}`,
  );

  const triRollerSweep = solveCamFollowerContactSweep({
    bodies,
    joints: [camJoint, folJoint],
    geometries: [{ id: 'cam', brep: triLobeCam }, { id: 'follower', brep: buildCylinderBrep(0, 0, 3, 10) }],
    camBodyId: 'cam',
    followerBodyId: 'follower',
    camJointId: 'cam_rev',
    followerJointId: 'fol_slide',
    followerParameter: 'positionMm',
    followerRange: [8, 36],
    camAngleRangeDeg: [0, 360],
    steps: 36,
  });
  assert.equal(triRollerSweep.ok, true);
  assert.ok(Math.abs(triRollerSweep.maxFollowerValue - 27) < 0.03, `Expected 3-lobe + R3 roller peak ~27 mm, got ${triRollerSweep.maxFollowerValue}`);
  assert.ok(Math.abs(triRollerSweep.minFollowerValue - 15) < 0.05, `Expected 3-lobe valley + R3 roller ~15 mm, got ${triRollerSweep.minFollowerValue}`);

  // 120-deg 3-fold rotational symmetry (within 8-patch equation-curve fit tolerance) & exact < 1e-4 mm warm-vs-cold parity
  for (let k = 0; k < 12; k++) {
    const f0 = triFlatSweep.steps[k].followerValue;
    const f120 = triFlatSweep.steps[k + 12].followerValue;
    const f240 = triFlatSweep.steps[k + 24].followerValue;
    assert.ok(Math.abs(f0 - f120) < 2e-3 && Math.abs(f0 - f240) < 2e-3, `3-lobe flat symmetry broken at step ${k}: ${f0}, ${f120}, ${f240}`);

    const r0 = triRollerSweep.steps[k].followerValue;
    const r120 = triRollerSweep.steps[k + 12].followerValue;
    const r240 = triRollerSweep.steps[k + 24].followerValue;
    assert.ok(Math.abs(r0 - r120) < 1.5e-2 && Math.abs(r0 - r240) < 1.5e-2, `3-lobe roller symmetry broken at step ${k}: ${r0}, ${r120}, ${r240}`);
  }
  const smallRoller = buildCylinderBrep(0, 0, 3, 10);
  for (const checkIdx of [3, 6, 9, 15, 21, 27, 33]) {
    const deg = triFlatSweep.steps[checkIdx].camAngleDeg;
    const coldTriFlat = solveCamFollowerContactSweep({
      bodies,
      joints: [camJoint, folJoint],
      geometries: [{ id: 'cam', brep: triLobeCam }, { id: 'follower', brep: flatFol }],
      camBodyId: 'cam',
      followerBodyId: 'follower',
      camJointId: 'cam_rev',
      followerJointId: 'fol_slide',
      followerParameter: 'positionMm',
      followerRange: [8, 36],
      camAngleRangeDeg: [deg, deg],
      steps: 1,
    });
    assert.ok(
      Math.abs(triFlatSweep.steps[checkIdx].followerValue - coldTriFlat.steps[0].followerValue) < 1e-4,
      `3-lobe flat warm vs cold mismatch at ${deg} deg`,
    );

    const coldTriRoller = solveCamFollowerContactSweep({
      bodies,
      joints: [camJoint, folJoint],
      geometries: [{ id: 'cam', brep: triLobeCam }, { id: 'follower', brep: smallRoller }],
      camBodyId: 'cam',
      followerBodyId: 'follower',
      camJointId: 'cam_rev',
      followerJointId: 'fol_slide',
      followerParameter: 'positionMm',
      followerRange: [8, 36],
      camAngleRangeDeg: [deg, deg],
      steps: 1,
    });
    assert.ok(
      Math.abs(triRollerSweep.steps[checkIdx].followerValue - coldTriRoller.steps[0].followerValue) < 1e-4,
      `3-lobe roller warm vs cold mismatch at ${deg} deg: ${triRollerSweep.steps[checkIdx].followerValue} vs ${coldTriRoller.steps[0].followerValue}`,
    );
  }

  // 3. Adversarial Discontinuous Step-Cam (abrupt 12 mm cliff jump + pass-through negative fMin range [-8, 42])
  let stepCamDoc = emptyDoc();
  stepCamDoc = withNode(stepCamDoc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 16 });
  stepCamDoc = withNode(stepCamDoc, { kind: 'extrude', sketch: 0, height: 10 });
  stepCamDoc = withNode(stepCamDoc, { kind: 'sketch', profile: 'rectangle', min: [-5, 0], max: [5, 28] });
  stepCamDoc = withNode(stepCamDoc, { kind: 'extrude', sketch: 2, height: 10 });
  stepCamDoc = withNode(stepCamDoc, {
    kind: 'union',
    left: { node: 1, side: 'solid' },
    right: { node: 3, side: 'solid' },
  });
  const stepCamBrep = partBreps(stepCamDoc)[0].brep;

  const stepSweep = solveCamFollowerContactSweep({
    bodies,
    joints: [camJoint, folJoint],
    geometries: [{ id: 'cam', brep: stepCamBrep }, { id: 'follower', brep: flatFol }],
    camBodyId: 'cam',
    followerBodyId: 'follower',
    camJointId: 'cam_rev',
    followerJointId: 'fol_slide',
    followerParameter: 'positionMm',
    followerRange: [-8, 42],
    camAngleRangeDeg: [0, 360],
    steps: 36,
    verifyInterferenceVolume: true,
  });
  assert.equal(stepSweep.ok, true);
  assert.equal(stepSweep.maxInterferenceVolumeMm3, 0);
  // At 0 deg, rectangular lobe [x in -5..5, y in 0..28] points straight up (+Y) => followerValue = 28 mm;
  // at 180 deg, lobe points down (-Y) and R=16 base circle faces +Y => followerValue = 16 mm!
  assert.ok(Math.abs(stepSweep.steps[0].followerValue - 28) < 1e-4);
  assert.ok(Math.abs(stepSweep.steps[18].followerValue - 16) < 1e-4);
  for (const idx of [0, 4, 8, 9, 10, 18, 26, 27, 28, 36]) {
    const deg = stepSweep.steps[idx].camAngleDeg;
    const coldStep = solveCamFollowerContactSweep({
      bodies,
      joints: [camJoint, folJoint],
      geometries: [{ id: 'cam', brep: stepCamBrep }, { id: 'follower', brep: flatFol }],
      camBodyId: 'cam',
      followerBodyId: 'follower',
      camJointId: 'cam_rev',
      followerJointId: 'fol_slide',
      followerParameter: 'positionMm',
      followerRange: [-8, 42],
      camAngleRangeDeg: [deg, deg],
      steps: 1,
    });
    assert.ok(
      Math.abs(stepSweep.steps[idx].followerValue - coldStep.steps[0].followerValue) < 1e-4,
      `Step-cam warm vs cold mismatch at ${deg} deg: ${stepSweep.steps[idx].followerValue} vs ${coldStep.steps[0].followerValue}`,
    );
  }

  // 4. Tilted off-origin 3D base + reversed joint polarities (bodyA = moving, bodyB = base) + fastened guide subassembly
  // vs forced LM path (identical lift within < 1e-5 mm!).
  const eccCam = buildCylinderBrep(0, 7, 22, 10);
  const tiltedBodies: MechanismBody[] = [
    { id: 'world_base', grounded: true, position: [12, -8, 5], rotation: [22, -14, 33] },
    { id: 'guide_rail', position: [12, -8, 5], rotation: [22, -14, 33] },
    { id: 'cam', position: [12, -8, 5], rotation: [22, -14, 33] },
    { id: 'follower', position: [12, -8, 5], rotation: [22, -14, 33] },
  ];
  const guideFasten: MechanismJoint = {
    id: 'j_guide_fix',
    kind: 'fastened',
    bodyA: 'world_base',
    bodyB: 'guide_rail',
    frameA: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
    frameB: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
  };
  // Deliberately reverse bodyA/bodyB polarity on both cam and follower joints!
  const revPolCamJoint: MechanismJoint = {
    id: 'j_cam_rev_pol',
    kind: 'revolute',
    bodyA: 'cam',
    bodyB: 'world_base',
    frameA: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
    frameB: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
  };
  const revPolFolJoint: MechanismJoint = {
    id: 'j_fol_rev_pol',
    kind: 'slider',
    bodyA: 'follower',
    bodyB: 'guide_rail',
    frameA: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, -1, 0] },
    frameB: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, -1, 0] },
  };

  const directTiltedSweep = solveCamFollowerContactSweep({
    bodies: tiltedBodies,
    joints: [guideFasten, revPolCamJoint, revPolFolJoint],
    geometries: [{ id: 'cam', brep: eccCam }, { id: 'follower', brep: flatFol }],
    camBodyId: 'cam',
    followerBodyId: 'follower',
    camJointId: 'j_cam_rev_pol',
    followerJointId: 'j_fol_rev_pol',
    followerParameter: 'positionMm',
    followerRange: [10, 38],
    steps: 18,
  });
  // Force LM solver path on the exact same mechanism via wide non-binding limits + enforceLimits: true
  const lmTiltedSweep = solveCamFollowerContactSweep({
    bodies: tiltedBodies,
    joints: [
      guideFasten,
      { ...revPolCamJoint, angleLimitsDeg: [-720, 720] },
      { ...revPolFolJoint, positionLimitsMm: [-200, 200] },
    ],
    geometries: [{ id: 'cam', brep: eccCam }, { id: 'follower', brep: flatFol }],
    camBodyId: 'cam',
    followerBodyId: 'follower',
    camJointId: 'j_cam_rev_pol',
    followerJointId: 'j_fol_rev_pol',
    followerParameter: 'positionMm',
    followerRange: [10, 38],
    steps: 18,
    solveOptions: { enforceLimits: true },
  });
  assert.equal(directTiltedSweep.ok, true);
  assert.equal(lmTiltedSweep.ok, true);
  assert.ok(Math.abs(directTiltedSweep.totalLift - 14) < 1e-4);
  for (let i = 0; i < directTiltedSweep.steps.length; i++) {
    assert.ok(
      Math.abs(directTiltedSweep.steps[i].followerValue - lmTiltedSweep.steps[i].followerValue) < 1e-4,
      `Reversed-polarity tilted direct poser vs LM mismatch at step ${i}: ${directTiltedSweep.steps[i].followerValue} vs ${lmTiltedSweep.steps[i].followerValue}`,
    );
    assert.ok(
      Math.abs(directTiltedSweep.steps[i].pressureAngleDeg - lmTiltedSweep.steps[i].pressureAngleDeg) < 1e-3,
      `Reversed-polarity pressure angle mismatch at step ${i}`,
    );
  }
});
