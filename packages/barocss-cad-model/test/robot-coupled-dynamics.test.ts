import test from 'node:test';
import assert from 'node:assert/strict';
import { assembly, Location, part, type StudioPart } from '../src/api';
import { sdfOf, treeOf, urdfOf, usdOf, viewOf } from '../src/api/robotCore';
import { solveDoc } from '../src/assembly/edit';
import { BarocssError } from '../src/engine/refusal';
import {
  applyTo,
  coordinates,
  forwardKinematics,
  gravityTorques,
  linkBodies,
  linkMasses,
  massMatrix,
  moveMotion,
  moveState,
  rnea,
  STANDARD_GRAVITY,
  type JointTree,
  type LinkBody,
  type LinkMass,
} from '../src/robot';
import { checkDesign } from '../src/robot/native/harness';
import { modelFk, readSdf, readUsda } from '../src/robot/modelCheck';
import { readUrdf, urdfFk } from '../src/robot/urdfCheck';
import type { Mat3, V3 } from '../src/robot/inertia';

function buildCoupledMechanismAssembly() {
  const basePart: StudioPart = part('column_base')
    .box({ w: 120, d: 120, h: 20, x: -60, y: -60, z: 0 })
    .union(p => p.cylinder({ r: 14, h: 160, x: 0, y: 0, z: 20 }))
    .material('steel');

  const liftPart: StudioPart = part('lift_carriage')
    .box({ w: 150, d: 70, h: 24, x: -30, y: -35, z: 0 })
    .hole(b => b.faces().facing('+z').largest(), { d: 28, x: 0, y: 0 })
    .hole(b => b.faces().facing('+y').largest(), { d: 10, x: 36, y: 12, type: 'blind', depth: 18 })
    .hole(b => b.faces().facing('+y').largest(), { d: 10, x: 72, y: 12, type: 'blind', depth: 18 })
    .hole(b => b.faces().facing('+y').largest(), { d: 10, x: 108, y: 12, type: 'blind', depth: 18 })
    .material('al6061');

  const makeGearRotor = (name: string, radius: number): StudioPart =>
    part(name)
      .cylinder({ r: radius, h: 14, x: 0, y: 0, z: 0 })
      .union(p => p.cylinder({ r: 5, h: 16, x: 0, y: 0, z: -16 }))
      .material('steel');

  const gear1 = makeGearRotor('gear_stage1', 15);
  const gear2 = makeGearRotor('gear_stage2', 20);

  const gear3Shoulder: StudioPart = part('gear_stage3_arm')
    .cylinder({ r: 24, h: 14, x: 0, y: 0, z: 0 })
    .union(p => p.cylinder({ r: 5, h: 16, x: 0, y: 0, z: -16 }))
    .union(p => p.box({ w: 120, d: 22, h: 14, x: 0, y: -11, z: 0 }))
    .hole(b => b.faces().facing('+z').largest(), { d: 10, x: 100, y: 0 })
    .material('al6061');

  const forearm: StudioPart = part('forearm_carrier')
    .box({ w: 90, d: 56, h: 20, x: -15, y: -28, z: 0 })
    .union(p => p.cylinder({ r: 5, h: 14, x: 0, y: 0, z: -14 }))
    .hole(b => b.faces().facing('+z').largest(), { d: 10, x: 52, y: 0, type: 'blind', depth: 14 })
    .material('al6061');

  const pinion: StudioPart = part('gripper_pinion')
    .cylinder({ r: 12, h: 12, x: 0, y: 0, z: 0 })
    .union(p => p.cylinder({ r: 5, h: 12, x: 0, y: 0, z: -12 }))
    .material('steel');

  const makeJaw = (name: string): StudioPart =>
    part(name)
      .box({ w: 18, d: 14, h: 32, x: -9, y: -7, z: 0 })
      .material('ti64');

  const jawL = makeJaw('jaw_left');
  const jawR = makeJaw('jaw_right');

  const asm = assembly('coupled_dynamics_rig', basePart)
    .addPart('lift', liftPart, { at: Location.at([0, 0, 70]) })
    .addMate(
      'screw',
      { part: 'base', face: b => b.faces().curved().largest() },
      { part: 'lift', face: b => b.faces().curved().largest() },
      { pitchMmPerRev: 10 * Math.PI, hand: 'right' },
    )
    .addPart('g1', gear1, { at: Location.at([36, 51, 82], [-90, 0, 0]) })
    .addMate(
      'concentric',
      { part: 'lift', face: b => b.faces().curved().nearestTo([36, 25, 12]) },
      { part: 'g1', face: b => b.faces().curved().smallest() },
    )
    .addMate(
      'coincident',
      { part: 'lift', face: b => b.faces().facing('+y').largest() },
      { part: 'g1', face: b => b.faces().planar().nearestTo([10, 0, 0]) },
    )
    .addPart('g2', gear2, { at: Location.at([72, 51, 82], [-90, 0, 0]) })
    .addMate(
      'concentric',
      { part: 'lift', face: b => b.faces().curved().nearestTo([72, 25, 12]) },
      { part: 'g2', face: b => b.faces().curved().smallest() },
    )
    .addMate(
      'coincident',
      { part: 'lift', face: b => b.faces().facing('+y').largest() },
      { part: 'g2', face: b => b.faces().planar().nearestTo([12, 0, 0]) },
    )
    .addPart('g3', gear3Shoulder, { at: Location.at([108, 51, 82], [-90, 0, 0]) })
    .addMate(
      'concentric',
      { part: 'lift', face: b => b.faces().curved().nearestTo([108, 25, 12]) },
      { part: 'g3', face: b => b.faces().curved().nearestTo([0, 0, -8]) },
    )
    .addMate(
      'coincident',
      { part: 'lift', face: b => b.faces().facing('+y').largest() },
      { part: 'g3', face: b => b.faces().facing('-z').largest() },
    )
    .addMate(
      'gear',
      { part: 'g1', face: b => b.faces().curved().largest() },
      { part: 'g2', face: b => b.faces().curved().largest() },
      { teethA: 16, teethB: 32 },
    )
    .addMate(
      'gear',
      { part: 'g2', face: b => b.faces().curved().largest() },
      { part: 'g3', face: b => b.faces().curved().largest() },
      { teethA: 20, teethB: 50 },
    )
    .addPart('forearm', forearm, { at: Location.at([208, 65, 82], [-90, 0, 0]) })
    .addMate(
      'concentric',
      { part: 'g3', face: b => b.faces().curved().nearestTo([100, 0, 7]) },
      { part: 'forearm', face: b => b.faces().curved().nearestTo([0, 0, -7]) },
    )
    .addMate(
      'coincident',
      { part: 'g3', face: b => b.faces().facing('+z').largest() },
      { part: 'forearm', face: b => b.faces().facing('-z').largest() },
    )
    .addPart('pinion', pinion, { at: Location.at([260, 85, 82], [-90, 0, 0]) })
    .addMate(
      'concentric',
      { part: 'forearm', face: b => b.faces().curved().nearestTo([52, 0, 13]) },
      { part: 'pinion', face: b => b.faces().curved().smallest() },
    )
    .addMate(
      'coincident',
      { part: 'forearm', face: b => b.faces().facing('+z').largest() },
      { part: 'pinion', face: b => b.faces().planar().nearestTo([8, 0, 0]) },
    )
    .addPart('jaw_l', jawL, { at: Location.at([240, 85, 62], [-90, 0, 0]) })
    .addMate(
      'coincident',
      { part: 'forearm', face: b => b.faces().facing('+z').largest() },
      { part: 'jaw_l', face: b => b.faces().facing('-z') },
    )
    .addMate(
      'coincident',
      { part: 'forearm', face: b => b.faces().facing('-y').largest() },
      { part: 'jaw_l', face: b => b.faces().facing('-y') },
      { flip: true },
    )
    .addPart('jaw_r', jawR, { at: Location.at([280, 85, 90], [-90, 0, 0]) })
    .addMate(
      'coincident',
      { part: 'forearm', face: b => b.faces().facing('+z').largest() },
      { part: 'jaw_r', face: b => b.faces().facing('-z') },
    )
    .addMate(
      'coincident',
      { part: 'forearm', face: b => b.faces().facing('+y').largest() },
      { part: 'jaw_r', face: b => b.faces().facing('+y') },
      { flip: true },
    )
    .addMate(
      'rack-pinion',
      { part: 'pinion', face: b => b.faces().curved().largest() },
      { part: 'jaw_l', face: b => b.faces().facing('+x') },
      { pitchRadius: 12 },
    )
    .addMate(
      'rack-pinion',
      { part: 'pinion', face: b => b.faces().curved().largest() },
      { part: 'jaw_r', face: b => b.faces().facing('+x') },
      { pitchRadius: 12, reverse: true },
    );

  assert.deepEqual(asm.problems(), []);

  const rawTree = treeOf(asm.doc);
  assert.deepEqual(rawTree.problems, []);
  const jointLimits: Record<string, { lower: number; upper: number; effort: number; velocity: number }> = {};
  for (const j of rawTree.joints) {
    if (j.type === 'fixed') continue;
    jointLimits[j.key] = j.type === 'prismatic'
      ? { lower: -90, upper: 90, effort: 800, velocity: 500 }
      : { lower: -180, upper: 180, effort: 120000, velocity: 360 };
  }
  const robot = asm.robot().setJoints({ joints: jointLimits });
  const doc = solveDoc(robot.doc).doc;
  const tree = treeOf(doc);
  assert.deepEqual(tree.problems, []);

  const view = viewOf(doc);
  const lookup = (id: string) => {
    if (id === 'base') return { doc, bodies: view.bodies, position: [0, 0, 0], rotation: [0, 0, 0] };
    const inst = doc.instances?.find(x => x.id === id);
    if (!inst) return null;
    return { doc: inst.doc, bodies: view.parts.get(id) ?? [], position: inst.position, rotation: inst.rotation };
  };
  const masses = linkMasses(tree, lookup);
  const bodies = linkBodies(tree, lookup);
  return { asm, doc, tree, masses, bodies };
}

function potentialEnergyJ(
  tree: JointTree,
  masses: ReadonlyMap<string, LinkMass>,
  q: Readonly<Record<string, number>>,
  g: V3,
): number {
  const fk = forwardKinematics(tree, q);
  let V = 0;
  for (const [id, m] of masses) {
    if (!(m.massKg > 0)) continue;
    const M = fk.motions.get(id);
    if (!M) continue;
    const c = applyTo(M, m.com);
    V += -m.massKg * (g[0] * c[0] + g[1] * c[1] + g[2] * c[2]) * 1e-3;
  }
  return V;
}

const mul3 = (A: ArrayLike<number>, B: ArrayLike<number>): Mat3 => {
  const C = new Array(9).fill(0);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      for (let k = 0; k < 3; k++) C[i * 3 + j] += A[i * 3 + k] * B[k * 3 + j];
    }
  }
  return C as Mat3;
};
const tr3 = (A: ArrayLike<number>): Mat3 => [A[0], A[3], A[6], A[1], A[4], A[7], A[2], A[5], A[8]];
const mv3 = (A: ArrayLike<number>, v: V3): V3 => [
  A[0] * v[0] + A[1] * v[1] + A[2] * v[2],
  A[3] * v[0] + A[4] * v[1] + A[5] * v[2],
  A[6] * v[0] + A[7] * v[1] + A[8] * v[2],
];

function fkKineticEnergyOracleJ(
  tree: JointTree,
  bodies: ReadonlyMap<string, LinkBody>,
  q: Readonly<Record<string, number>>,
  qd: Readonly<Record<string, number>>,
): number {
  const dt = 1e-6;
  const qPlus: Record<string, number> = { ...q };
  const qMinus: Record<string, number> = { ...q };
  for (const [k, v] of Object.entries(qd)) {
    qPlus[k] = (q[k] ?? 0) + dt * v;
    qMinus[k] = (q[k] ?? 0) - dt * v;
  }
  const fk0 = forwardKinematics(tree, q);
  const fkP = forwardKinematics(tree, qPlus);
  const fkM = forwardKinematics(tree, qMinus);
  let T = 0;
  for (const l of tree.links) {
    const b = bodies.get(l.id);
    if (!b || !(b.massKg > 0)) continue;
    const M0 = fk0.motions.get(l.id)!;
    const MP = fkP.motions.get(l.id)!;
    const MM = fkM.motions.get(l.id)!;
    const cP = applyTo(MP, b.com);
    const cM = applyTo(MM, b.com);
    const vx = ((cP[0] - cM[0]) * 1e-3) / (2 * dt);
    const vy = ((cP[1] - cM[1]) * 1e-3) / (2 * dt);
    const vz = ((cP[2] - cM[2]) * 1e-3) / (2 * dt);
    const dR = Array.from({ length: 9 }, (_, i) => (MP.R[i] - MM.R[i]) / (2 * dt));
    const W = mul3(dR, tr3(M0.R));
    const w: V3 = [
      0.5 * (W[7] - W[5]),
      0.5 * (W[2] - W[6]),
      0.5 * (W[3] - W[1]),
    ];
    const Iw = mul3(mul3(M0.R, b.I), tr3(M0.R));
    const Iomega = mv3(Iw, w);
    T += 0.5 * b.massKg * (vx * vx + vy * vy + vz * vz) + 0.5 * (w[0] * Iomega[0] + w[1] * Iomega[1] + w[2] * Iomega[2]);
  }
  return T;
}

test('coupled screw, 2-hop gear train, and dual rack-pinion dynamics match potential-energy, kinetic-energy, RNEA, and S-curve work-energy oracles', () => {
  const { tree, masses, bodies } = buildCoupledMechanismAssembly();
  const keys = coordinates(tree);
  assert.equal(keys.length, 4, `expected 4 independent DOFs, got ${JSON.stringify(keys)}`);

  const [jScrewTurn, jGear1, jElbow, jPinion] = keys;
  const gTilted: V3 = [2.4, -1.8, -STANDARD_GRAVITY];
  const q: Record<string, number> = {
    [jScrewTurn]: 0.65,
    [jGear1]: -0.9,
    [jElbow]: 0.55,
    [jPinion]: 0.42,
  };

  const grav = gravityTorques(tree, masses, q, gTilted);
  assert.equal(grav.notReady, undefined);
  for (const k of keys) {
    const j = tree.joints.find(x => x.key === k)!;
    const h = j.type === 'prismatic' ? 1e-3 : 1e-6;
    const siStep = j.type === 'prismatic' ? h * 1e-3 : h;
    const dVdq =
      (potentialEnergyJ(tree, masses, { ...q, [k]: q[k] + h }, gTilted) -
        potentialEnergyJ(tree, masses, { ...q, [k]: q[k] - h }, gTilted)) /
      (2 * siStep);
    assert.ok(
      Math.abs(grav.generalized[k] - dVdq) < 1e-9 * Math.max(1, Math.abs(dVdq)),
      `${k}: generalized=${grav.generalized[k]} vs dV/dq=${dVdq}`,
    );
  }
  assert.ok(Math.abs(grav.generalized[jScrewTurn]) > 0.01 && Math.abs(grav.generalized[jScrewTurn]) < 50);

  const { M } = massMatrix(tree, bodies, q);
  assert.equal(M.length, 4);
  for (let r = 0; r < 4; r++) {
    assert.ok(M[r][r] > 0, `diagonal M[${r}][${r}] must be positive`);
    for (let c = r + 1; c < 4; c++) {
      assert.ok(Math.abs(M[r][c] - M[c][r]) < 1e-12, `M[${r}][${c}] != M[${c}][${r}]`);
    }
  }
  const qd: Record<string, number> = {
    [jScrewTurn]: 1.35,
    [jGear1]: -2.1,
    [jElbow]: 0.95,
    [jPinion]: -1.75,
  };
  const qdSI = keys.map(k => (tree.joints.find(x => x.key === k)!.type === 'prismatic' ? qd[k] * 1e-3 : qd[k]));
  let Tmatrix = 0;
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) Tmatrix += 0.5 * qdSI[r] * M[r][c] * qdSI[c];
  }
  const Tfk = fkKineticEnergyOracleJ(tree, bodies, q, qd);
  assert.ok(
    Math.abs(Tmatrix - Tfk) < 1e-8 * Math.max(1, Tfk),
    `kinetic energy mismatch: 1/2 qd^T M qd = ${Tmatrix} J vs FK oracle ${Tfk} J`,
  );

  const zero = Object.fromEntries(keys.map(k => [k, 0]));
  const tauStatic = rnea(tree, bodies, q, zero, zero, gTilted);
  for (const k of keys) {
    assert.ok(
      Math.abs(tauStatic[k] - grav.generalized[k]) < 1e-11,
      `RNEA static ${k}: ${tauStatic[k]} vs G.generalized ${grav.generalized[k]}`,
    );
  }
  for (let col = 0; col < 4; col++) {
    const kCol = keys[col];
    const unitAcc = { ...zero, [kCol]: tree.joints.find(x => x.key === kCol)!.type === 'prismatic' ? 1000 : 1 };
    const tauCol = rnea(tree, bodies, q, zero, unitAcc, [0, 0, 0]);
    for (let row = 0; row < 4; row++) {
      assert.ok(
        Math.abs(tauCol[keys[row]] - M[row][col]) < 1e-10,
        `RNEA inertia column (${row},${col}): ${tauCol[keys[row]]} vs M=${M[row][col]}`,
      );
    }
  }
  const qdd: Record<string, number> = {
    [jScrewTurn]: -2.4,
    [jGear1]: 3.2,
    [jElbow]: -1.8,
    [jPinion]: 4.1,
  };
  const qddSI = keys.map(k => (tree.joints.find(x => x.key === k)!.type === 'prismatic' ? qdd[k] * 1e-3 : qdd[k]));
  const tauFull = rnea(tree, bodies, q, qd, qdd, gTilted);
  const tauCoriolis = rnea(tree, bodies, q, qd, zero, [0, 0, 0]);
  for (let r = 0; r < 4; r++) {
    const k = keys[r];
    let Mqdd = 0;
    for (let c = 0; c < 4; c++) Mqdd += M[r][c] * qddSI[c];
    const want = Mqdd + tauCoriolis[k] + grav.generalized[k];
    assert.ok(Math.abs(tauFull[k] - want) < 1e-10, `full RNEA ${k}: ${tauFull[k]} vs M*qdd+C+G=${want}`);
  }

  const q0 = { [jScrewTurn]: 0, [jGear1]: 0, [jElbow]: 0, [jPinion]: 0 };
  const q1 = { [jScrewTurn]: 0.8, [jGear1]: -1.2, [jElbow]: 0.6, [jPinion]: 0.5 };
  const motion = moveMotion(tree, q0, q1, 's-curve', () => ({ velocity: 2.5, acceleration: 8.0, jerk: 40.0 }));
  const prof = motion.profile!;
  let workJ = 0;
  const N = 128;
  for (const seg of prof.segments) {
    const h = (seg.t1 - seg.t0) / N;
    if (h <= 0) continue;
    let sum = 0;
    for (let i = 0; i <= N; i++) {
      const t = seg.t0 + i * h;
      const st = moveState(motion, seg, t);
      const tau = rnea(tree, bodies, st.q, st.qd, st.qdd, gTilted);
      let power = 0;
      for (const k of keys) {
        const scale = tree.joints.find(x => x.key === k)!.type === 'prismatic' ? 1e-3 : 1;
        power += st.qd[k] * scale * tau[k];
      }
      const w = i === 0 || i === N ? 1 : i % 2 === 1 ? 4 : 2;
      sum += w * power;
    }
    workJ += (sum * h) / 3;
  }
  const deltaV = potentialEnergyJ(tree, masses, q1, gTilted) - potentialEnergyJ(tree, masses, q0, gTilted);
  assert.ok(
    Math.abs(workJ - deltaV) < 1e-8,
    `S-curve work-energy balance failed: integral(qd^T tau dt)=${workJ} J vs deltaV=${deltaV} J`,
  );
});

test('checkDesign holding-torque consistency, multi-hop CAM_UNSUPPORTED refusal, and multi-hop urdfFk/modelFk equivalence', () => {
  const { doc, tree, bodies } = buildCoupledMechanismAssembly();
  const keys = coordinates(tree);
  const [jScrewTurn, jGear1, jElbow, jPinion] = keys;

  const report = checkDesign(tree, bodies, null, {
    moves: [
      {
        from: { [jScrewTurn]: 0, [jGear1]: 0, [jElbow]: 0, [jPinion]: 0 },
        to: { [jScrewTurn]: 0.4, [jGear1]: -0.5, [jElbow]: 0.3, [jPinion]: 0.25 },
        profile: 's-curve',
        limits: { velocity: 1.5, acceleration: 4.0, jerk: 20.0 },
        dwell_s: 0.2,
      },
    ],
  });
  assert.ok(report.consistency.length >= 4);
  for (const c of report.consistency) {
    assert.equal(c.ok, true, `consistency check failed: ${JSON.stringify(c)}`);
  }

  const camTree: JointTree = {
    version: 1,
    base: 'B',
    links: ['B', 'C', 'F1', 'F2'].map(id => ({ id, part: id, name: id })),
    loops: [],
    couplings: [],
    problems: [],
    notes: [],
    joints: [
      { key: 'B~C', type: 'continuous', parent: 'B', child: 'C', origin: [0, 0, 0], axis: [0, 0, 1], mates: [] },
      {
        key: 'B~F1',
        type: 'prismatic',
        parent: 'B',
        child: 'F1',
        origin: [30, 0, 0],
        axis: [1, 0, 0],
        mates: [],
        mimic: { joint: 'B~C', multiplier: 0, offset: 0 },
        cam: {
          mate: 'm_cam',
          cam: 'B~C',
          follower: 'B~F1',
          o: [0, 0, 0],
          a: [0, 0, 1],
          u: [1, 0, 0],
          uw: 1,
          points: [[20, 0, 0], [-10, 0, 0], [5, 15, 0], [5, -15, 0]],
          arcs: [{ c: [5, 0, 0], r: 15, from: -Math.PI, width: 2 * Math.PI }],
          h0: 20,
          reach: 20,
        },
      },
      {
        key: 'B~F2',
        type: 'prismatic',
        parent: 'B',
        child: 'F2',
        origin: [60, 0, 0],
        axis: [1, 0, 0],
        mates: [],
        mimic: { joint: 'B~F1', multiplier: 1.5, offset: 0 },
      },
    ],
  };
  const camBodies = new Map<string, LinkBody>(
    ['B', 'C', 'F1', 'F2'].map(id => [id, { massKg: 1, com: [0, 0, 0], I: [1e-3, 0, 0, 0, 1e-3, 0, 0, 0, 1e-3] }]),
  );
  assert.throws(
    () => rnea(camTree, camBodies, { 'B~C': 0.2 }, { 'B~C': 1.0 }, { 'B~C': 0 }),
    (err: unknown) => err instanceof BarocssError && err.code === 'CAM_UNSUPPORTED',
  );

  const urdfOut = urdfOf(doc, 'coupled_rig');
  const sdfOut = sdfOf(doc, 'coupled_rig');
  const usdOut = usdOf(doc, 'coupled_rig');
  assert.deepEqual(urdfOut.check, []);
  assert.equal(sdfOut.ok, true);
  assert.equal(usdOut.ok, true);
  if (!sdfOut.ok || !usdOut.ok) return;

  const urdfParsed = readUrdf(urdfOut.urdf, new Set(urdfOut.files.map(f => f.path)));
  assert.deepEqual(urdfParsed.issues, []);
  const sdfParsed = readSdf(sdfOut.sdf);
  const usdParsed = readUsda(usdOut.usda);

  const qNative = { [jScrewTurn]: 0.5, [jGear1]: -1.1, [jElbow]: 0.45, [jPinion]: 0.35 };
  const fkNative = forwardKinematics(tree, qNative);
  const qExport = Object.fromEntries(
    Object.entries(qNative).map(([k, v]) => [
      sdfOut.names.joints[k],
      tree.joints.find(j => j.key === k)!.type === 'prismatic' ? v * 1e-3 : v,
    ]),
  );
  const uPoses = urdfFk(urdfParsed.model!, qExport);
  const sPoses = modelFk(sdfParsed, qExport);
  const dPoses = modelFk(usdParsed, qExport);

  const uPoses0 = urdfFk(urdfParsed.model!, {});
  const sPoses0 = modelFk(sdfParsed, {});
  const dPoses0 = modelFk(usdParsed, {});

  for (const l of tree.links) {
    if (l.part === null) continue;
    const M = fkNative.motions.get(l.id)!;
    for (const [label, linkMap, p0Map, pMap] of [
      ['URDF', sdfOut.names.links, uPoses0, uPoses],
      ['SDF', sdfOut.names.links, sPoses0, sPoses],
      ['USD', usdOut.names.links, dPoses0, dPoses],
    ] as const) {
      const exportLinkName = linkMap[l.id];
      const p0 = p0Map.get(exportLinkName)!;
      const p1 = pMap.get(exportLinkName)!;
      const o0 = 't' in p0 ? p0.t : p0.o;
      const o1 = 't' in p1 ? p1.t : p1.o;
      const wantMm = applyTo(M, [o0[0] * 1000, o0[1] * 1000, o0[2] * 1000]);
      const errM = Math.hypot(o1[0] - wantMm[0] * 1e-3, o1[1] - wantMm[1] * 1e-3, o1[2] - wantMm[2] * 1e-3);
      assert.ok(errM < 1e-8, `${label} multi-hop FK mismatch on ${l.name} (${exportLinkName}): errM=${errM}`);
    }
  }
});
