import test from 'node:test';
import assert from 'node:assert/strict';
import { assembly, Location, part } from '../src/api';
import { treeOf } from '../src/api/robotCore';
import {
  forwardKinematics,
  frameOf,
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
} from '../src/robot';

function angleBetween(A: readonly number[] | Float64Array, B: readonly number[] | Float64Array): number {
  let tr = 0;
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) tr += A[i * 3 + j] * B[i * 3 + j];
  return Math.acos(Math.max(-1, Math.min(1, (tr - 1) / 2)));
}

function build7DofGantryArm() {
  const bed = part('bed')
    .box({ w: 360, d: 120, h: 20 })
    .material('grey-iron');
  const saddle = part('saddle')
    .box({ w: 80, d: 80, h: 24 })
    .hole(b => b.faces().facing('+z'), { d: 16, x: 40, y: 40, depth: 12 })
    .material('al6061');
  const turret = part('turret')
    .box({ w: 40, d: 32, h: 84 })
    .hole(b => b.faces().facing('-z').first(), { d: 16, x: 20, y: 16, depth: 12 })
    .hole(b => b.faces().facing('+y').first(), { d: 14, x: 20, y: 64 })
    .material('al6061');

  const linkY = (name: string, len: number, rBore = 7) =>
    part(name)
      .box({ w: 28, d: 22, h: len })
      .hole(b => b.faces().facing('+y').first(), { d: rBore * 2, x: 14, y: 14 })
      .hole(b => b.faces().facing('+y').first(), { d: rBore * 2, x: 14, y: len - 14 })
      .material('al6061');

  const linkYZ = (name: string, len: number) =>
    part(name)
      .box({ w: 26, d: 22, h: len })
      .hole(b => b.faces().facing('+y').first(), { d: 14, x: 13, y: 13 })
      .hole(b => b.faces().facing('+z').first(), { d: 12, x: 13, y: 11, depth: 12 })
      .material('al6061');

  const wristRoll = part('wrist_roll')
    .box({ w: 26, d: 24, h: 52 })
    .hole(b => b.faces().facing('-z').first(), { d: 12, x: 13, y: 12, depth: 10 })
    .hole(b => b.faces().facing('+y').first(), { d: 12, x: 13, y: 38 })
    .material('ti64');

  const wristPitch = part('wrist_pitch')
    .box({ w: 24, d: 20, h: 48 })
    .hole(b => b.faces().facing('+y').first(), { d: 12, x: 12, y: 12 })
    .hole(b => b.faces().facing('+z').first(), { d: 10, x: 12, y: 10, depth: 10 })
    .material('ti64');

  const flange = part('flange')
    .cylinder({ r: 16, h: 20 })
    .hole(b => b.faces().facing('-z'), { d: 10, x: 0, y: 0, depth: 10 })
    .material('ss304');

  const upper = linkY('upper_arm', 150);
  const fore = linkYZ('forearm', 130);

  const asm = assembly('gantry_7dof', bed)
    .addPart('saddle', saddle, { at: Location.at([120, 20, 20]) })
    .addMate('coincident', { part: 'base', face: b => b.faces().facing('+z') }, { part: 'saddle', face: b => b.faces().facing('-z') })
    .addMate('distance', { part: 'base', face: b => b.faces().facing('-y') }, { part: 'saddle', face: b => b.faces().facing('-y') }, { distance: -20, flip: true })
    .addPart('turret', turret, { at: Location.at([140, 44, 44]) })
    .addMate('concentric', { part: 'saddle', face: b => b.faces().curved().first() }, { part: 'turret', face: b => b.faces().curved().first() })
    .addMate('coincident', { part: 'saddle', face: b => b.faces().facing('+z').first() }, { part: 'turret', face: b => b.faces().facing('-z').first() })
    .addPart('upper', upper, { at: Location.at([146, 74, 106]) })
    .addMate('concentric', { part: 'turret', face: b => b.faces().curved().last() }, { part: 'upper', face: b => b.faces().curved().first() })
    .addMate('coincident', { part: 'turret', face: b => b.faces().facing('+y').first() }, { part: 'upper', face: b => b.faces().facing('-y').first() })
    .addPart('fore', fore, { at: Location.at([147, 96, 229]) })
    .addMate('concentric', { part: 'upper', face: b => b.faces().curved().last() }, { part: 'fore', face: b => b.faces().curved().first() })
    .addMate('coincident', { part: 'upper', face: b => b.faces().facing('+y').first() }, { part: 'fore', face: b => b.faces().facing('-y').first() })
    .addPart('wroll', wristRoll, { at: Location.at([147, 95, 359]) })
    .addMate('concentric', { part: 'fore', face: b => b.faces().curved().last() }, { part: 'wroll', face: b => b.faces().curved().first() })
    .addMate('coincident', { part: 'fore', face: b => b.faces().facing('+z').first() }, { part: 'wroll', face: b => b.faces().facing('-z').first() })
    .addPart('wpitch', wristPitch, { at: Location.at([148, 119, 385]) })
    .addMate('concentric', { part: 'wroll', face: b => b.faces().curved().last() }, { part: 'wpitch', face: b => b.faces().curved().first() })
    .addMate('coincident', { part: 'wroll', face: b => b.faces().facing('+y').first() }, { part: 'wpitch', face: b => b.faces().facing('-y').first() })
    .addPart('flange', flange, { at: Location.at([160, 129, 433]) })
    .addMate('concentric', { part: 'wpitch', face: b => b.faces().curved().last() }, { part: 'flange', face: b => b.faces().curved().last() })
    .addMate('coincident', { part: 'wpitch', face: b => b.faces().facing('+z').first() }, { part: 'flange', face: b => b.faces().facing('-z').first() })
    .frames({ tcp: { link: 'flange', at: Location.at([0, 0, 35]), kind: 'tool' } });

  assert.deepEqual(asm.problems(), []);
  return asm;
}

test('#5069: solveIk, frameTarget, jacobianConditioning, and probeAt converge on 7-DOF redundant chains via @barocss/cad-model/robot', () => {
  const asm = build7DofGantryArm();
  const robot = asm.robot();
  const tree = treeOf(robot.doc);
  const flangeId = asm.doc.instances!.find(i => i.name === 'flange')!.id;
  const keys = unknownsOf(pathTo(tree, flangeId));
  assert.equal(keys.length, 7, `Expected 7 active DOFs along redundant gantry+arm chain, got ${keys.length}`);
  assert.ok(frameOf(tree, 'tcp'), 'Expected tcp frame exported via @barocss/cad-model/robot');

  let state = 0x5069cafe;
  const rand = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let x = Math.imul(state ^ (state >>> 15), 1 | state);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };

  let reachedCount = 0;
  const scratchPt = new Float64Array(3);
  const probe = toolProbe(tree, flangeId, [0, 0, 35]);

  for (let k = 0; k < 40; k++) {
    const qTarget: Record<string, number> = {};
    for (const key of keys) {
      const j = tree.joints.find(x => x.key === key)!;
      qTarget[key] = j.type === 'prismatic' ? (rand() - 0.5) * 140 : (rand() * 2 - 1) * 1.4;
    }
    const fkWant = forwardKinematics(tree, qTarget);
    const tcpWant = framePoses(tree, fkWant.motions).get('tcp')!;
    const target = frameTarget(tree, 'tcp', { R: Float64Array.from(tcpWant.R), t: Float64Array.from(tcpWant.o) });
    const res = solveIk(tree, target);
    assert.ok(Number.isFinite(res.errorM) && Number.isFinite(res.errorRad), 'IK errors must never be NaN on 7+ DOF chains');

    const fkGot = forwardKinematics(tree, res.q);
    const tcpGot = framePoses(tree, fkGot.motions).get('tcp')!;
    const posErrM = Math.hypot(tcpGot.o[0] - tcpWant.o[0], tcpGot.o[1] - tcpWant.o[1], tcpGot.o[2] - tcpWant.o[2]) / 1000;
    const rotErrRad = angleBetween(tcpGot.R, tcpWant.R);
    assert.equal(res.reached, posErrM <= IK_POSITION_TOL_M && rotErrRad <= IK_ANGLE_TOL_RAD);
    if (res.reached) reachedCount++;

    const cond = jacobianConditioning(tree, flangeId, res.q, [0, 0, 35]);
    assert.ok(Number.isFinite(cond.sigmaMin) && Number.isFinite(cond.sigmaMax) && cond.sigmaMax > 0);
    const w = probeAt(probe, res.q, scratchPt);
    assert.ok(Number.isFinite(w) && w >= 0);
  }

  assert.ok(reachedCount >= 39, `Expected >= 39/40 redundant 7-DOF 6D pose targets reached, got ${reachedCount}/40`);

  // Unreachable far-away target (10 metres away) must report reached === false cleanly
  const farTarget = frameTarget(tree, 'tcp', { R: Float64Array.from([1, 0, 0, 0, 1, 0, 0, 0, 1]), t: Float64Array.from([10000, 10000, 10000]) });
  const farRes = solveIk(tree, farTarget);
  assert.equal(farRes.reached, false);
  assert.ok(farRes.errorM > 5);
});
