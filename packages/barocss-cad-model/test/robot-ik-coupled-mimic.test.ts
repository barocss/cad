import test from 'node:test';
import assert from 'node:assert/strict';
import { assembly, Location, part, type StudioPart } from '../src/api';
import { treeOf } from '../src/api/robotCore';
import {
  applyTo,
  forwardKinematics,
  framePoses,
  frameTarget,
  IK_ANGLE_TOL_RAD,
  IK_POSITION_TOL_M,
  jacobianConditioning,
  pathTo,
  probeAt,
  solveIk,
  toolProbe,
  unknownsOf,
  workspaceMap,
  type JointTree,
} from '../src/robot';

const angleBetween = (A: ArrayLike<number>, B: ArrayLike<number>): number => {
  let tr = 0;
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) tr += A[i * 3 + j] * B[i * 3 + j];
  }
  return Math.acos(Math.max(-1, Math.min(1, (tr - 1) / 2)));
};

test('solveIk and workspaceMap resolve off-path sibling rack-pinion gripper leaders accurately', () => {
  const basePlate: StudioPart = part('base_plate')
    .cylinder({ r: 45, h: 16, x: 0, y: 0, z: 0 })
    .hole(b => b.faces().facing('+z').largest(), { d: 14, x: 0, y: 0, type: 'blind', depth: 12 })
    .material('steel');

  const turret: StudioPart = part('waist_turret')
    .cylinder({ r: 32, h: 48, x: 0, y: 0, z: 0 })
    .union(p => p.cylinder({ r: 7, h: 12, x: 0, y: 0, z: -12 }))
    .hole(b => b.faces().facing('+z').largest(), { d: 12, x: 0, y: 0, type: 'blind', depth: 14 })
    .material('al6061');

  const armLink: StudioPart = part('planar_arm')
    .box({ w: 150, d: 28, h: 20, x: -20, y: -14, z: 0 })
    .union(p => p.cylinder({ r: 6, h: 14, x: 0, y: 0, z: -14 }))
    .hole(b => b.faces().facing('+z').largest(), { d: 12, x: 110, y: 0, type: 'blind', depth: 14 })
    .material('al6061');

  const wristHousing: StudioPart = part('wrist_housing')
    .box({ w: 80, d: 52, h: 22, x: -20, y: -26, z: 0 })
    .union(p => p.cylinder({ r: 6, h: 14, x: 0, y: 0, z: -14 }))
    .hole(b => b.faces().facing('+z').largest(), { d: 10, x: 38, y: 0, type: 'blind', depth: 14 })
    .material('al6061');

  const pinionRotor: StudioPart = part('pinion_rotor')
    .cylinder({ r: 14, h: 12, x: 0, y: 0, z: 0 })
    .union(p => p.cylinder({ r: 5, h: 12, x: 0, y: 0, z: -12 }))
    .material('steel');

  const jawPart: StudioPart = part('rack_jaw')
    .box({ w: 16, d: 12, h: 34, x: -8, y: -6, z: 0 })
    .material('ti64');

  const asm = assembly('coupled_gripper_arm', basePlate)
    .addPart('turret', turret, { at: Location.at([0, 0, 16]) })
    .addMate(
      'concentric',
      { part: 'base', face: b => b.faces().curved().smallest() },
      { part: 'turret', face: b => b.faces().curved().smallest() },
    )
    .addMate(
      'coincident',
      { part: 'base', face: b => b.faces().facing('+z').largest() },
      { part: 'turret', face: b => b.faces().planar().nearestTo([20, 0, 0]) },
    )
    .addPart('arm', armLink, { at: Location.at([0, 0, 64]) })
    .addMate(
      'concentric',
      { part: 'turret', face: b => b.faces().curved().nearestTo([0, 0, 40]) },
      { part: 'arm', face: b => b.faces().curved().nearestTo([0, 0, -7]) },
    )
    .addMate(
      'coincident',
      { part: 'turret', face: b => b.faces().facing('+z').largest() },
      { part: 'arm', face: b => b.faces().facing('-z').largest() },
    )
    .addPart('wrist', wristHousing, { at: Location.at([110, 0, 84]) })
    .addMate(
      'concentric',
      { part: 'arm', face: b => b.faces().curved().nearestTo([110, 0, 12]) },
      { part: 'wrist', face: b => b.faces().curved().nearestTo([0, 0, -7]) },
    )
    .addMate(
      'coincident',
      { part: 'arm', face: b => b.faces().facing('+z').largest() },
      { part: 'wrist', face: b => b.faces().facing('-z').largest() },
    )
    .addPart('pinion', pinionRotor, { at: Location.at([148, 0, 106]) })
    .addMate(
      'concentric',
      { part: 'wrist', face: b => b.faces().curved().nearestTo([38, 0, 14]) },
      { part: 'pinion', face: b => b.faces().curved().smallest() },
    )
    .addMate(
      'coincident',
      { part: 'wrist', face: b => b.faces().facing('+z').largest() },
      { part: 'pinion', face: b => b.faces().planar().nearestTo([10, 0, 0]) },
    )
    .addPart('jaw_l', jawPart, { at: Location.at([148, -16, 106]) })
    .addMate(
      'coincident',
      { part: 'wrist', face: b => b.faces().facing('+z').largest() },
      { part: 'jaw_l', face: b => b.faces().facing('-z') },
    )
    .addMate(
      'coincident',
      { part: 'wrist', face: b => b.faces().facing('-y').largest() },
      { part: 'jaw_l', face: b => b.faces().facing('-y') },
      { flip: true },
    )
    .addPart('jaw_r', jawPart, { at: Location.at([148, 16, 106]) })
    .addMate(
      'coincident',
      { part: 'wrist', face: b => b.faces().facing('+z').largest() },
      { part: 'jaw_r', face: b => b.faces().facing('-z') },
    )
    .addMate(
      'coincident',
      { part: 'wrist', face: b => b.faces().facing('+y').largest() },
      { part: 'jaw_r', face: b => b.faces().facing('+y') },
      { flip: true },
    )
    .addMate(
      'rack-pinion',
      { part: 'pinion', face: b => b.faces().curved().largest() },
      { part: 'jaw_l', face: b => b.faces().facing('+x') },
      { pitchRadius: 14 },
    )
    .addMate(
      'rack-pinion',
      { part: 'pinion', face: b => b.faces().curved().largest() },
      { part: 'jaw_r', face: b => b.faces().facing('+x') },
      { pitchRadius: 14, reverse: true },
    )
    .frames({
      jaw_l_tip: { link: 'jaw_l', at: Location.at([0, 0, 34]), kind: 'tool' },
      jaw_r_tip: { link: 'jaw_r', at: Location.at([0, 0, 34]), kind: 'tool' },
    });

  assert.deepEqual(asm.problems(), []);
  const t0 = treeOf(asm.doc);
  const limits: Record<string, { lower: number; upper: number; effort: number; velocity: number }> = {};
  for (const j of t0.joints) {
    if (j.type === 'fixed') continue;
    limits[j.key] = j.type === 'prismatic'
      ? { lower: -35, upper: 35, effort: 200, velocity: 200 }
      : { lower: -170, upper: 170, effort: 60000, velocity: 240 };
  }
  const tree = treeOf(asm.robot().setJoints({ joints: limits }).doc);
  const jawLId = asm.idOf('jaw_l');
  const pinionId = asm.idOf('pinion');
  const wristId = asm.idOf('wrist');
  const jPinion = `${wristId}~${pinionId}`;

  const jawPath = pathTo(tree, jawLId);
  assert.equal(unknownsOf(jawPath).length, 3);
  const keys = unknownsOf(jawPath, tree);
  assert.equal(keys.length, 4);
  assert.ok(keys.includes(jPinion), `expected ${jPinion} in unknowns ${JSON.stringify(keys)}`);

  const [j1, j2, j3] = keys.filter(k => k !== jPinion);
  const goals = [
    { [j1]: 0.55, [j2]: -0.45, [j3]: 0.7, [jPinion]: 1.1 },
    { [j1]: -0.8, [j2]: 0.62, [j3]: -0.5, [jPinion]: -1.25 },
    { [j1]: 1.1, [j2]: 0.3, [j3]: -0.85, [jPinion]: 0.85 },
  ];

  for (const qGoal of goals) {
    const fkWant = forwardKinematics(tree, qGoal);
    const tipWant = framePoses(tree, fkWant.motions).get('jaw_l_tip')!;
    for (const mode of ['pose', 'position'] as const) {
      const res = solveIk(
        tree,
        frameTarget(tree, 'jaw_l_tip', { R: Float64Array.from(tipWant.R), t: Float64Array.from(tipWant.o) }, mode),
      );
      assert.equal(res.reached, true, `mode=${mode} failed: ${JSON.stringify(res)}`);
      assert.ok(res.errorM <= IK_POSITION_TOL_M);
      if (mode === 'pose') assert.ok(res.errorRad <= IK_ANGLE_TOL_RAD);

      const fkGot = forwardKinematics(tree, res.q);
      const tipGot = framePoses(tree, fkGot.motions).get('jaw_l_tip')!;
      const errMm = Math.hypot(tipGot.o[0] - tipWant.o[0], tipGot.o[1] - tipWant.o[1], tipGot.o[2] - tipWant.o[2]);
      assert.ok(errMm < 1e-3, `frame tip error ${errMm} mm`);
      if (mode === 'pose') assert.ok(angleBetween(tipGot.R, tipWant.R) < 1e-4);
    }
  }

  const ws = workspaceMap(tree, { frame: 'jaw_l_tip', samples: 64, h: 25 });
  assert.ok(ws.voxels.length > 10);
  assert.ok(jPinion in ws.ranges, 'workspaceMap must sample off-path sibling mimic leader range');
});

test('pure multi-hop follower link (2-hop gear train + rack follower) solves in solveIk and maps in workspaceMap without NO_JOINTS', () => {
  const tree: JointTree = {
    version: 1,
    base: 'B',
    links: ['B', 'G1', 'G2', 'G3', 'RACK'].map(id => ({ id, part: id, name: id })),
    loops: [],
    couplings: [],
    problems: [],
    notes: [],
    joints: [
      {
        key: 'B~G1',
        type: 'revolute',
        parent: 'B',
        child: 'G1',
        origin: [0, 0, 0],
        axis: [0, 0, 1],
        limit: { lower: -Math.PI, upper: Math.PI },
        mates: [],
      },
      {
        key: 'B~G2',
        type: 'revolute',
        parent: 'B',
        child: 'G2',
        origin: [45, 0, 0],
        axis: [0, 0, 1],
        mates: [],
        mimic: { joint: 'B~G1', multiplier: -0.5, offset: 0 },
      },
      {
        key: 'B~G3',
        type: 'revolute',
        parent: 'B',
        child: 'G3',
        origin: [110, 0, 0],
        axis: [0, 0, 1],
        mates: [],
        mimic: { joint: 'B~G2', multiplier: -0.4, offset: 0 },
      },
      {
        key: 'B~RACK',
        type: 'prismatic',
        parent: 'B',
        child: 'RACK',
        origin: [110, 30, 0],
        axis: [1, 0, 0],
        limit: { lower: -50, upper: 50 },
        mates: [],
        mimic: { joint: 'B~G3', multiplier: 15, offset: 0 },
      },
    ],
  };

  const rackPath = pathTo(tree, 'RACK');
  assert.deepEqual(rackPath.map(j => j.key), ['B~RACK']);
  assert.deepEqual(unknownsOf(rackPath, tree), ['B~G1']);

  const qTrue = { 'B~G1': 1.8 };
  const fkWant = forwardKinematics(tree, qTrue).motions.get('RACK')!;
  const res = solveIk(tree, { link: 'RACK', motion: fkWant, tool: [110, 30, 0], mode: 'position' });
  assert.equal(res.reached, true);
  assert.ok(Math.abs(res.q['B~G1'] - 1.8) < 1e-9, `expected B~G1=1.8, got ${res.q['B~G1']}`);
  assert.ok(res.errorM < 1e-12);

  const probe = toolProbe(tree, 'RACK', [110, 30, 0]);
  const pt = new Float64Array(3);
  const w = probeAt(probe, qTrue, pt);
  assert.ok(Math.abs(w - 0.003) < 1e-12, `expected manipulability 0.003 m/rad, got ${w}`);
  assert.ok(Math.abs(pt[0] - (110 + 3 * 1.8)) < 1e-9);

  const cond = jacobianConditioning(tree, 'RACK', qTrue, [110, 30, 0], 'position');
  assert.ok(Math.abs(cond.sigmaMax - 0.003) < 1e-12);

  const ws = workspaceMap(tree, { link: 'RACK', tool: [110, 30, 0], samples: 32, h: 4 });
  assert.ok(ws.voxels.length >= 4);
  assert.ok(ws.reach > 0);
});

test('mixed-unit vertical leadscrew (screw mate) + 6-DOF spatial arm IK Jacobian matches finite differences and converges cleanly', () => {
  const tree: JointTree = {
    version: 1,
    base: 'B',
    links: [
      { id: 'B', part: 'B', name: 'B' },
      { id: 'S__1', part: null, name: 'S (dummy 1)' },
      { id: 'S', part: 'S', name: 'S' },
      { id: 'A1', part: 'A1', name: 'A1' },
      { id: 'A2', part: 'A2', name: 'A2' },
      { id: 'A3', part: 'A3', name: 'A3' },
      { id: 'A4', part: 'A4', name: 'A4' },
      { id: 'A5', part: 'A5', name: 'A5' },
    ],
    loops: [],
    couplings: [],
    problems: [],
    notes: [],
    joints: [
      {
        key: 'B~S#0',
        type: 'prismatic',
        parent: 'B',
        child: 'S__1',
        origin: [0, 0, 40],
        axis: [0, 0, 1],
        mates: [],
        mimic: { joint: 'B~S#1', multiplier: 8, offset: 0 },
      },
      {
        key: 'B~S#1',
        type: 'revolute',
        parent: 'S__1',
        child: 'S',
        origin: [0, 0, 40],
        axis: [0, 0, 1],
        limit: { lower: -4 * Math.PI, upper: 4 * Math.PI },
        mates: [],
      },
      {
        key: 'S~A1',
        type: 'revolute',
        parent: 'S',
        child: 'A1',
        origin: [40, 0, 80],
        axis: [0, 1, 0],
        limit: { lower: -2.4, upper: 2.4 },
        mates: [],
      },
      {
        key: 'A1~A2',
        type: 'revolute',
        parent: 'A1',
        child: 'A2',
        origin: [180, 0, 80],
        axis: [0, 1, 0],
        limit: { lower: -2.4, upper: 2.4 },
        mates: [],
      },
      {
        key: 'A2~A3',
        type: 'revolute',
        parent: 'A2',
        child: 'A3',
        origin: [300, 0, 80],
        axis: [1, 0, 0],
        limit: { lower: -Math.PI, upper: Math.PI },
        mates: [],
      },
      {
        key: 'A3~A4',
        type: 'revolute',
        parent: 'A3',
        child: 'A4',
        origin: [340, 0, 80],
        axis: [0, 1, 0],
        limit: { lower: -2.4, upper: 2.4 },
        mates: [],
      },
      {
        key: 'A4~A5',
        type: 'revolute',
        parent: 'A4',
        child: 'A5',
        origin: [360, 0, 80],
        axis: [0, 0, 1],
        limit: { lower: -Math.PI, upper: Math.PI },
        mates: [],
      },
    ],
  };

  const tool: [number, number, number] = [390, 25, 95];
  const qTest = { 'B~S#1': 3.2, 'S~A1': -0.55, 'A1~A2': 0.85, 'A2~A3': -0.7, 'A3~A4': 0.4, 'A4~A5': -0.9 };

  const keys = ['B~S#1', 'S~A1', 'A1~A2', 'A2~A3', 'A3~A4', 'A4~A5'];
  const h = 1e-7;
  const cols: [number, number, number][] = keys.map(k => {
    const pP = applyTo(forwardKinematics(tree, { ...qTest, [k]: qTest[k] + h }).motions.get('A5')!, tool);
    const pM = applyTo(forwardKinematics(tree, { ...qTest, [k]: qTest[k] - h }).motions.get('A5')!, tool);
    return [((pP[0] - pM[0]) * 1e-3) / (2 * h), ((pP[1] - pM[1]) * 1e-3) / (2 * h), ((pP[2] - pM[2]) * 1e-3) / (2 * h)];
  });
  const G = [0, 1, 2].map(i => [0, 1, 2].map(j => cols.reduce((s, c) => s + c[i] * c[j], 0)));
  const detG =
    G[0][0] * (G[1][1] * G[2][2] - G[1][2] * G[2][1]) -
    G[0][1] * (G[1][0] * G[2][2] - G[1][2] * G[2][0]) +
    G[0][2] * (G[1][0] * G[2][1] - G[1][1] * G[2][0]);
  const wFd = Math.sqrt(detG);
  const wGot = probeAt(toolProbe(tree, 'A5', tool), qTest, new Float64Array(3));
  assert.ok(Math.abs(wGot - wFd) < 1e-9, `leadscrew manipulability ${wGot} vs FD ${wFd}`);

  const fkGoal = forwardKinematics(tree, qTest).motions.get('A5')!;
  const nearStart = { 'B~S#1': 2.8, 'S~A1': -0.4, 'A1~A2': 0.65, 'A2~A3': -0.5, 'A3~A4': 0.25, 'A4~A5': -0.6 };
  const ikPos = solveIk(tree, { link: 'A5', motion: fkGoal, tool, mode: 'position' }, nearStart);
  assert.equal(ikPos.reached, true);
  assert.equal(ikPos.restarts, 0);
  assert.ok(ikPos.errorM < 1e-10);

  const ikFromSingularity = solveIk(tree, { link: 'A5', motion: fkGoal, tool, mode: 'position' });
  assert.equal(ikFromSingularity.reached, true);
  assert.ok(ikFromSingularity.errorM < 1e-10);

  const ikPose = solveIk(tree, { link: 'A5', motion: fkGoal, tool, mode: 'pose' }, nearStart);
  assert.equal(ikPose.reached, true);
  assert.equal(ikPose.restarts, 0);
  assert.ok(ikPose.errorM < 1e-10 && ikPose.errorRad < 1e-10);
});
