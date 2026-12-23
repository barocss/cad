import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, rectanglePart, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluatePart, partBreps } from '../src/engine/evaluate';
import { solveDoc } from '../src/assembly/edit';
import type { Mate } from '../src/assembly/mates';
import {
  buildMotionLoadCaseFromContactStudy,
  evaluateBrepContactPair,
  prepareContactBody,
  solveContactStopSweep,
} from '../src/assembly/contactSolver';
import type { MechanismJoint } from '../src/assembly/mechanismSolver';
import { add, cross, len, sub, type Mat3, type Vec3 } from '../src/engine/vec3';
import { forwardKinematics, gearPairAt } from '../src/robot/fk';
import { robotViewOf, sweepOf, treeOf } from '../src/robot/verbs';

const DEG = Math.PI / 180;
const ALPHA20 = 20 * DEG;
const evaluate = async (doc: StudioDoc) => evaluatePart(doc, 1);

async function buildView(doc: StudioDoc) {
  const b = evaluatePart(doc, 1);
  return robotViewOf(doc, b.ok ? b.bodies : [], evaluate);
}

function makeSpurGearDoc(opts: {
  teeth: number;
  module?: number;
  faceWidth?: number;
  bore?: number;
  thicknessReduction?: number;
  profileShift?: number;
}): StudioDoc {
  return {
    ...emptyDoc(),
    nodes: [
      {
        id: 'n0',
        kind: 'gear',
        generator: 'spur-gear@0',
        module: opts.module ?? 2,
        teeth: opts.teeth,
        faceWidth: opts.faceWidth ?? 10,
        bore: opts.bore ?? 8,
        center: [0, 0],
        ...(opts.thicknessReduction !== undefined ? { thicknessReduction: opts.thicknessReduction } : {}),
        ...(opts.profileShift !== undefined ? { profileShift: opts.profileShift } : {}),
      } as never,
    ],
    outputs: { b0: { node: 0, side: 'solid' } },
    nextId: 1,
  };
}

const inv = (a: number) => Math.tan(a) - a;
function invInverse(v: number): number {
  let a = ALPHA20;
  for (let k = 0; k < 50; k++) a -= (inv(a) - v) / (Math.tan(a) ** 2);
  return a;
}

test('Gear Backlash & Contact Torture 1: Explicit forward/reverse gear mates + 3-stage compound train preserve tree.couplings, phase & 2-step certified sweep while catching ratio/phase clashes', async () => {
  const g20 = makeSpurGearDoc({ teeth: 20, module: 2, thicknessReduction: 0.08 });
  const g30 = makeSpurGearDoc({ teeth: 30, module: 2, thicknessReduction: 0.08 });
  const g20Zero = makeSpurGearDoc({ teeth: 20, module: 2, thicknessReduction: 0 });
  const g30Zero = makeSpurGearDoc({ teeth: 30, module: 2, thicknessReduction: 0 });

  let carrier = rectanglePart(140, 70, 8);
  carrier = withNode(carrier, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [35, 35], radius: 4 } as never);
  carrier = withNode(carrier, { kind: 'hole', parent: { node: 2, side: 'solid' }, center: [85, 35], radius: 4 } as never);

  const buildPairAsm = (pinDoc: StudioDoc, whlDoc: StudioDoc, wheelAngleDeg: number, extraMates: Mate[] = []): StudioDoc =>
    solveDoc({
      ...carrier,
      instances: [
        { id: 'pinion', name: 'Pinion', doc: pinDoc, position: [35, 35, 8], rotation: [0, 0, 0] },
        { id: 'wheel', name: 'Wheel', doc: whlDoc, position: [85, 35, 8], rotation: [0, 0, wheelAngleDeg] },
      ],
      mates: [
        { id: 'c1', kind: 'concentric', a: { part: 'base', face: 'n2.side0' }, b: { part: 'pinion', face: 'n0.bore' } },
        { id: 'z1', kind: 'coincident', a: { part: 'base', face: 'n1.top' }, b: { part: 'pinion', face: 'n0.face0' } },
        { id: 'c2', kind: 'concentric', a: { part: 'base', face: 'n3.side0' }, b: { part: 'wheel', face: 'n0.bore' } },
        { id: 'z2', kind: 'coincident', a: { part: 'base', face: 'n1.top' }, b: { part: 'wheel', face: 'n0.face0' } },
        ...extraMates,
      ],
    }).doc;

  // 1A. Forward explicit gear mate (pinion -> wheel, ratio 2/3) with backlash = 0.08 mm each
  const fwdBacklashAsm = buildPairAsm(g20, g30, 6, [
    { id: 'gm_fwd', kind: 'gear', a: { part: 'pinion', face: 'n0.bore' }, b: { part: 'wheel', face: 'n0.bore' }, ratio: 2 / 3 },
  ]);
  const vFwd = await buildView(fwdBacklashAsm);
  const tFwd = treeOf(vFwd);
  assert.deepEqual(tFwd.problems, []);
  assert.equal(tFwd.couplings.length, 1, 'Explicit forward gear mate MUST preserve involute coupling in tree.couplings');
  assert.equal(tFwd.couplings[0].leader, 'base~pinion');
  assert.equal(tFwd.couplings[0].follower, 'base~wheel');
  assert.ok(Math.abs(tFwd.couplings[0].centerDistance - 50) < 1e-9);
  assert.ok(tFwd.couplings[0].backlash > 0.14 && tFwd.couplings[0].backlash < 0.17);
  assert.ok(tFwd.couplings[0].contactRatio > 1.5);

  // Zero phase drift across full 360-deg revolution
  const homePhase = gearPairAt(tFwd.couplings[0], {}).phase;
  for (const deg of [45, 90, 180, 270, 360]) {
    const fk = forwardKinematics(tFwd, { 'base~pinion': deg * DEG });
    const gp = gearPairAt(tFwd.couplings[0], fk.values);
    assert.ok(Math.abs(gp.phase - homePhase) < 1e-11, `Expected zero tooth phase drift at ${deg} deg, got ${gp.phase} vs ${homePhase}`);
  }

  // 1B. Zero-backlash involute pair WITH explicit forward gear mate MUST certify 360-deg sweep in 2 steps (was 5,003+ steps / 288s stall!)
  const fwdZeroAsm = buildPairAsm(g20Zero, g30Zero, 6, [
    { id: 'gm_zero', kind: 'gear', a: { part: 'pinion', face: 'n0.bore' }, b: { part: 'wheel', face: 'n0.bore' }, ratio: 2 / 3 },
  ]);
  const vZero = await buildView(fwdZeroAsm);
  const t0 = performance.now();
  const swZero = sweepOf(vZero, {}, { 'base~pinion': 360 * DEG });
  const swZeroMs = performance.now() - t0;
  assert.equal(swZero.reply.clear, true);
  assert.equal(swZero.reply.samples, 2, `Expected 2-step designed gear sweep, got ${swZero.reply.samples} steps`);
  assert.ok(swZeroMs < 500, `Expected < 500 ms gear sweep (was 288,098 ms), took ${swZeroMs.toFixed(1)} ms`);

  // 1C. Reverse explicit gear mate (wheel -> pinion, ratio 1.5): wheel is the sole free leader, zero cyclic mimic deadlock!
  const revZeroAsm = buildPairAsm(g20Zero, g30Zero, 6, [
    { id: 'gm_rev', kind: 'gear', a: { part: 'wheel', face: 'n0.bore' }, b: { part: 'pinion', face: 'n0.bore' }, ratio: 1.5 },
  ]);
  const vRev = await buildView(revZeroAsm);
  const tRev = treeOf(vRev);
  const freeRev = tRev.joints.filter(j => j.type !== 'fixed' && !j.mimic).map(j => j.key);
  assert.deepEqual(freeRev, ['base~wheel'], 'Reverse gear mate must keep base~wheel as sole free leader without cyclic mimic');
  assert.equal(tRev.couplings.length, 1);
  assert.equal(tRev.couplings[0].leader, 'base~wheel');
  assert.equal(tRev.couplings[0].follower, 'base~pinion');
  const swRev = sweepOf(vRev, {}, { 'base~wheel': 240 * DEG });
  assert.equal(swRev.reply.clear, true);
  assert.equal(swRev.reply.samples, 2);

  // 1D. Negative controls: conflicting explicit ratio (0.9 != 2/3) OR misaligned tooth-on-tooth phase (0 deg instead of 6 deg) MUST NOT exempt tooth crash!
  const badRatioAsm = buildPairAsm(g20Zero, g30Zero, 6, [
    { id: 'gm_bad', kind: 'gear', a: { part: 'pinion', face: 'n0.bore' }, b: { part: 'wheel', face: 'n0.bore' }, ratio: 0.9 },
  ]);
  const vBadRatio = await buildView(badRatioAsm);
  const tBadRatio = treeOf(vBadRatio);
  assert.equal(tBadRatio.couplings.length, 0, 'Conflicting explicit gear mate ratio must NOT be exempted in tree.couplings');
  assert.ok(tBadRatio.notes.some(n => n.code === 'GEAR_NOT_COUPLED'));
  const swBadRatio = sweepOf(vBadRatio, {}, { 'base~pinion': 60 * DEG });
  assert.equal(swBadRatio.reply.clear, false, 'Conflicting gear ratio must collide during sweepOf');

  const clashedPhaseAsm = buildPairAsm(g20Zero, g30Zero, 0, [
    { id: 'gm_clash', kind: 'gear', a: { part: 'pinion', face: 'n0.bore' }, b: { part: 'wheel', face: 'n0.bore' }, ratio: 2 / 3 },
  ]);
  const vClash = await buildView(clashedPhaseAsm);
  const tClash = treeOf(vClash);
  assert.equal(tClash.couplings.length, 0, 'Tooth-on-tooth interfering home phase must fail checkPlacedSpurGears and omit coupling');
  assert.equal(sweepOf(vClash, {}, { 'base~pinion': 30 * DEG }).reply.clear, false);

  // 1E. 3-stage gear train (18T -> 36T -> 24T, module 2: center distances 54 mm and 60 mm) with explicit stage-1 gear mate + auto stage-2 coupling!
  const g18 = makeSpurGearDoc({ teeth: 18, module: 2, thicknessReduction: 0.05 });
  const g36 = makeSpurGearDoc({ teeth: 36, module: 2, thicknessReduction: 0.05 });
  const g24 = makeSpurGearDoc({ teeth: 24, module: 2, thicknessReduction: 0.05 });
  let trainPlate = rectanglePart(180, 80, 8);
  trainPlate = withNode(trainPlate, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [25, 40], radius: 4 } as never);
  trainPlate = withNode(trainPlate, { kind: 'hole', parent: { node: 2, side: 'solid' }, center: [79, 40], radius: 4 } as never);
  trainPlate = withNode(trainPlate, { kind: 'hole', parent: { node: 3, side: 'solid' }, center: [139, 40], radius: 4 } as never);

  const trainAsm = solveDoc({
    ...trainPlate,
    instances: [
      { id: 's1', name: 'Stage1_18T', doc: g18, position: [25, 40, 8], rotation: [0, 0, 0] },
      { id: 's2', name: 'Idler_36T', doc: g36, position: [79, 40, 8], rotation: [0, 0, 5] },
      { id: 's3', name: 'Out_24T', doc: g24, position: [139, 40, 8], rotation: [0, 0, 0] },
    ],
    mates: [
      { id: 'c1', kind: 'concentric', a: { part: 'base', face: 'n2.side0' }, b: { part: 's1', face: 'n0.bore' } },
      { id: 'z1', kind: 'coincident', a: { part: 'base', face: 'n1.top' }, b: { part: 's1', face: 'n0.face0' } },
      { id: 'c2', kind: 'concentric', a: { part: 'base', face: 'n3.side0' }, b: { part: 's2', face: 'n0.bore' } },
      { id: 'z2', kind: 'coincident', a: { part: 'base', face: 'n1.top' }, b: { part: 's2', face: 'n0.face0' } },
      { id: 'c3', kind: 'concentric', a: { part: 'base', face: 'n4.side0' }, b: { part: 's3', face: 'n0.bore' } },
      { id: 'z3', kind: 'coincident', a: { part: 'base', face: 'n1.top' }, b: { part: 's3', face: 'n0.face0' } },
      { id: 'gm12', kind: 'gear', a: { part: 's1', face: 'n0.bore' }, b: { part: 's2', face: 'n0.bore' }, ratio: 0.5 },
    ],
  }).doc;
  const vTrain = await buildView(trainAsm);
  const tTrain = treeOf(vTrain);
  assert.equal(tTrain.couplings.length, 2, 'Expected both stage 1 (explicit mate) and stage 2 (auto) in tree.couplings');
  const fkTrain = forwardKinematics(tTrain, { 'base~s1': 120 * DEG });
  assert.ok(Math.abs(fkTrain.values['base~s2'] - (-60 * DEG)) < 1e-12);
  assert.ok(Math.abs(fkTrain.values['base~s3'] - (+90 * DEG)) < 1e-12, 'Expected +18/24 = +0.75 overall ratio through idler');
  assert.equal(sweepOf(vTrain, {}, { 'base~s1': 360 * DEG }).reply.clear, true);
});

test('Gear Backlash & Contact Torture 2: Profile-shifted undercut-free 12T/24T pair at extended working center distance inv(alpha_w)', async () => {
  const m = 2;
  const z1 = 12;
  const z2 = 24;
  const x1 = 0.35;
  const x2 = 0;
  const alphaW = invInverse(inv(ALPHA20) + (2 * Math.tan(ALPHA20) * (x1 + x2)) / (z1 + z2));
  const aw = ((z1 + z2) * m * 0.5 * Math.cos(ALPHA20)) / Math.cos(alphaW);

  const g12 = makeSpurGearDoc({ teeth: z1, module: m, profileShift: x1, thicknessReduction: 0.06 });
  const g24 = makeSpurGearDoc({ teeth: z2, module: m, profileShift: x2, thicknessReduction: 0.06 });

  let plate = rectanglePart(120, 70, 8);
  plate = withNode(plate, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [30, 35], radius: 4 } as never);
  plate = withNode(plate, { kind: 'hole', parent: { node: 2, side: 'solid' }, center: [30 + aw, 35], radius: 4 } as never);

  const shiftedAsm = solveDoc({
    ...plate,
    instances: [
      { id: 'p12', name: 'Pinion12T', doc: g12, position: [30, 35, 8], rotation: [0, 0, 0] },
      { id: 'w24', name: 'Wheel24T', doc: g24, position: [30 + aw, 35, 8], rotation: [0, 0, 7.5] },
    ],
    mates: [
      { id: 'c1', kind: 'concentric', a: { part: 'base', face: 'n2.side0' }, b: { part: 'p12', face: 'n0.bore' } },
      { id: 'z1', kind: 'coincident', a: { part: 'base', face: 'n1.top' }, b: { part: 'p12', face: 'n0.face0' } },
      { id: 'c2', kind: 'concentric', a: { part: 'base', face: 'n3.side0' }, b: { part: 'w24', face: 'n0.bore' } },
      { id: 'z2', kind: 'coincident', a: { part: 'base', face: 'n1.top' }, b: { part: 'w24', face: 'n0.face0' } },
      { id: 'gm', kind: 'gear', a: { part: 'p12', face: 'n0.bore' }, b: { part: 'w24', face: 'n0.bore' }, ratio: 0.5 },
    ],
  }).doc;

  const view = await buildView(shiftedAsm);
  const tree = treeOf(view);
  assert.equal(tree.couplings.length, 1, `Expected profile-shifted 12T/24T coupling, notes: ${JSON.stringify(tree.notes)}`);
  assert.ok(Math.abs(tree.couplings[0].centerDistance - aw) < 1e-6);
  assert.ok(Math.abs(tree.couplings[0].nominalCenterDistance - aw) < 1e-6 && aw > 36.5);
  assert.ok(tree.couplings[0].backlash >= 0.11, `Expected positive backlash >= 0.11 mm, got ${tree.couplings[0].backlash}`);
  assert.equal(sweepOf(view, {}, { 'base~p12': 360 * DEG }).reply.clear, true);
});

test('Gear Backlash & Contact Torture 3: Physical 3D B-Rep involute tooth-flank backlash deadband contact-stop sweep & tooth load equilibrium', () => {
  // Grounded 'ground' carrier at [0, 0, 0], grounded 30T wheel at [50, 0, 0] rotated +6 deg,
  // and free 20T pinion on revolute joint 'pin_rev' at [0, 0, 0] (module m = 2 => pitch radius r_p1 = 20 mm, base radius r_b1 = 20*cos(20°)).
  const idMat: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const c6 = Math.cos(6 * DEG);
  const s6 = Math.sin(6 * DEG);
  const rot6: Mat3 = [c6, -s6, 0, s6, c6, 0, 0, 0, 1];
  const pitchRadius1 = 20;
  const baseRadius1 = pitchRadius1 * Math.cos(ALPHA20);

  const measuredDeadbandsDeg: number[] = [];

  for (const backlashPerGear of [0.04, 0.08, 0.16]) {
    const g1Doc = makeSpurGearDoc({ teeth: 20, module: 2, thicknessReduction: backlashPerGear });
    const g2Doc = makeSpurGearDoc({ teeth: 30, module: 2, thicknessReduction: backlashPerGear });
    const b1 = partBreps(g1Doc)[0].brep;
    const b2 = partBreps(g2Doc)[0].brep;

    const prep1 = prepareContactBody(`p_${backlashPerGear}`, b1)!;
    const prep2 = prepareContactBody(`w_${backlashPerGear}`, b2)!;

    // 3A. Trimmed gear tooth-tip & root cylinders MUST NOT be falsely marked fullCircle: true!
    const partialOuterCyls = prep1.cylinders.filter(c => c.outward > 0 && !c.fullCircle);
    assert.ok(partialOuterCyls.length >= 20, `Expected >= 20 partial tooth-tip cylinders, got ${partialOuterCyls.length}`);

    // 3B. Positive neutral flank clearance (no bogus -100.46 mm penetration!) matching 0.5 * (b1 + b2) * cos(20°) = b * cos(20°)
    const neutralEval = evaluateBrepContactPair(
      prep1,
      { position: [0, 0, 0], matrix: idMat },
      prep2,
      { position: [50, 0, 0], matrix: rot6 },
    );
    assert.equal(neutralEval.penetrating, false, `Disjoint meshed gears at neutral 0 deg must NOT penetrate: ${JSON.stringify(neutralEval)}`);
    const expectedNormalHalfClearanceMm = backlashPerGear * Math.cos(ALPHA20);
    assert.ok(
      Math.abs(neutralEval.signedClearanceMm - expectedNormalHalfClearanceMm) < 0.015,
      `Neutral flank normal clearance for b=${backlashPerGear}: expected ~${expectedNormalHalfClearanceMm.toFixed(4)} mm, got ${neutralEval.signedClearanceMm.toFixed(4)} mm`,
    );

    const pinJoint: MechanismJoint = {
      id: 'pin_rev',
      kind: 'revolute',
      bodyA: 'ground',
      bodyB: 'pinion',
      frameA: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
      frameB: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
    };
    const bodies = [
      { id: 'ground', grounded: true, position: [0, 0, 0] as Vec3, rotation: [0, 0, 0] as Vec3 },
      { id: 'wheel', grounded: true, position: [50, 0, 0] as Vec3, rotation: [0, 0, 6] as Vec3 },
      { id: 'pinion', position: [0, 0, 0] as Vec3, rotation: [0, 0, 0] as Vec3 },
    ];

    const t0 = performance.now();
    const stopFwd = solveContactStopSweep({
      bodies,
      joints: [pinJoint],
      geometries: [{ id: 'pinion', brep: b1 }, { id: 'wheel', brep: b2 }],
      contactPairs: [['pinion', 'wheel']],
      driver: { jointId: 'pin_rev', parameter: 'angleDeg', start: 0, end: 1.5 },
      steps: 12,
      parameterTolerance: 1e-5,
      verifyInterferenceVolume: false,
    });
    const stopBwd = solveContactStopSweep({
      bodies,
      joints: [pinJoint],
      geometries: [{ id: 'pinion', brep: b1 }, { id: 'wheel', brep: b2 }],
      contactPairs: [['pinion', 'wheel']],
      driver: { jointId: 'pin_rev', parameter: 'angleDeg', start: 0, end: -1.5 },
      steps: 12,
      parameterTolerance: 1e-5,
      verifyInterferenceVolume: false,
    });
    const sweepPairMs = performance.now() - t0;

    assert.equal(stopFwd.ok, true);
    assert.equal(stopFwd.status, 'stopped');
    assert.equal(stopBwd.ok, true);
    assert.equal(stopBwd.status, 'stopped');
    assert.ok(sweepPairMs < 4000, `Expected fast AABB-culled tooth contact-stop sweeps (< 4000 ms, was 72,628 ms), took ${sweepPairMs.toFixed(1)} ms`);

    // 3C. Symmetric forward/backward tooth stops & exact pitch-circle circular deadband arc = b1 + b2 = 2 * backlashPerGear
    assert.ok(stopFwd.stopValue > 0 && stopBwd.stopValue < 0, `Expected symmetric opposite stops, got +${stopFwd.stopValue} / ${stopBwd.stopValue}`);
    assert.ok(
      Math.abs(stopFwd.stopValue + stopBwd.stopValue) < 0.025,
      `Expected symmetric backlash stops around 0 deg, got +${stopFwd.stopValue.toFixed(4)} and ${stopBwd.stopValue.toFixed(4)} deg`,
    );

    const deadbandDeg = stopFwd.stopValue - stopBwd.stopValue;
    const measuredPitchArcMm = deadbandDeg * DEG * pitchRadius1;
    const expectedTotalCircularBacklashMm = 2 * backlashPerGear;
    assert.ok(
      Math.abs(measuredPitchArcMm - expectedTotalCircularBacklashMm) < 0.015,
      `Circular deadband arc at pitch circle for b=${backlashPerGear}: expected ${expectedTotalCircularBacklashMm.toFixed(4)} mm, got ${measuredPitchArcMm.toFixed(4)} mm (${deadbandDeg.toFixed(4)} deg)`,
    );
    measuredDeadbandsDeg.push(deadbandDeg);

    // 3D. Involute line-of-action normal check: moment arm of tooth contact normal around pinion center equals base radius r_b1 = r_p1 * cos(20°) = 18.7939 mm!
    assert.ok(stopFwd.contactPoint && stopFwd.contactNormal);
    const rContact: Vec3 = [stopFwd.contactPoint[0], stopFwd.contactPoint[1], 0];
    const nPlanarRaw: Vec3 = [stopFwd.contactNormal[0], stopFwd.contactNormal[1], 0];
    const nPlanarLen = len(nPlanarRaw);
    assert.ok(nPlanarLen > 0.98, `Expected planar XY involute flank normal, got ${JSON.stringify(stopFwd.contactNormal)}`);
    const normalMomentArmMm = Math.abs(cross(rContact, nPlanarRaw)[2]) / nPlanarLen;
    assert.ok(
      Math.abs(normalMomentArmMm - baseRadius1) < 0.45,
      `Involute line-of-action moment arm must equal base radius r_b1=${baseRadius1.toFixed(3)} mm, got ${normalMomentArmMm.toFixed(3)} mm`,
    );

    // 3E. Static tooth-flank CAE load case equilibrium under 4,000 N*mm shaft torque & mu = 0.08 tooth friction
    const loadCase = buildMotionLoadCaseFromContactStudy({
      kind: 'contact-stop',
      targetBodyId: 'pinion',
      sweep: stopFwd,
      supportJoint: pinJoint,
      actuatorLoad: 4000,
      frictionCoefficient: 0.08,
    });
    assert.equal(loadCase.ok, true);
    const stepLoad = loadCase.reactionHistory[0];
    assert.ok(stepLoad.netForceImbalanceN < 1e-9, `Expected zero force imbalance, got ${stepLoad.netForceImbalanceN}`);
    // Verify 6-DOF moment equilibrium about pinion shaft origin [0, 0, 0] + applied shaft torque = 0
    const netMomentAboutOrigin = stepLoad.worldLoads.reduce<Vec3>((acc, l) => {
      const mForce = cross(sub(l.applicationPointMM, [0, 0, 0]), l.forceN);
      return add(acc, add(mForce, l.momentNMM ?? [0, 0, 0]));
    }, [0, 0, 0]);
    assert.ok(
      len(netMomentAboutOrigin) < 1e-6,
      `Expected 6-DOF shaft moment equilibrium (< 1e-6 N*mm), got ${len(netMomentAboutOrigin)}`,
    );
    // Frictionless involute tooth normal force would be T / r_b1 = 4000 / 18.79385 = 212.835 N; with mu=0.08, within ~10%
    const idealFrictionlessToothNormalN = 4000 / baseRadius1;
    assert.ok(
      Math.abs(stepLoad.contactForceMagnitudeN - idealFrictionlessToothNormalN) / idealFrictionlessToothNormalN < 0.12,
      `Expected involute tooth contact force near ${idealFrictionlessToothNormalN.toFixed(1)} N, got ${stepLoad.contactForceMagnitudeN.toFixed(1)} N`,
    );
  }

  // Verify strict 2x doubling linearity across [0.04, 0.08, 0.16] mm backlash grades
  assert.ok(Math.abs(measuredDeadbandsDeg[1] / measuredDeadbandsDeg[0] - 2.0) < 0.08);
  assert.ok(Math.abs(measuredDeadbandsDeg[2] / measuredDeadbandsDeg[1] - 2.0) < 0.08);
});
