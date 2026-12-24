import test from 'node:test';
import assert from 'node:assert/strict';
import { checkPair, MOTORS, REDUCERS, si, sizeActuators } from '../src/robot/actuators';
import { linkInertia, type Frame, type Mat3 } from '../src/robot/inertia';
import { massMatrix, rnea, type LinkBody } from '../src/robot/dynamics';
import type { JointTree } from '../src/robot/joints';
import { emptyDoc, rectanglePart, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, evaluatePart, type BodyResult } from '../src/engine/evaluate';

const IDENTITY_FRAME: Frame = {
  origin: [0, 0, 0],
  R: [1, 0, 0, 0, 1, 0, 0, 0, 1],
};

function assertNear(actual: number, expected: number, tol = 1e-6, label = ''): void {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${label ? `${label}: ` : ''}expected ${expected}, got ${actual} (|diff|=${Math.abs(actual - expected)})`,
  );
}

test('1A: bidirectional & cruise-span E-stop captures return-stroke gravity reinforcement and rejects undersized reducer', () => {
  const tree: JointTree = {
    version: 1,
    base: 'L0',
    links: [
      { id: 'L0', part: 'L0', name: 'L0' },
      { id: 'L1', part: 'L1', name: 'L1' },
    ],
    joints: [
      {
        key: 'j1',
        type: 'continuous',
        parent: 'L0',
        child: 'L1',
        axis: [0, 1, 0],
        origin: [0, 0, 0],
        mates: [],
      },
    ],
    loops: [],
    couplings: [],
    problems: [],
    notes: [],
  };

  // Vertical arm rotating about +Y: mass 10 kg at com = [-300, 0, 0] mm -> I_yy(origin) = 0.30 + 10 * 0.09 = 1.20 kg*m^2.
  // Outbound q: 0 -> 0.5 rad (qd > 0, E-stop qdd = -25 cancels gravity: |29.42*cos(q) - 30.0| <= 4.19 N*m).
  // Return  q: 0.5 -> 0 rad (qd < 0, E-stop qdd = +25 reinforces gravity: 29.42*cos(0.0125) + 30.0 = 59.417652 N*m).
  const bodies = new Map<string, LinkBody>([
    ['L0', { massKg: 1, com: [0, 0, 0], I: [0.01, 0, 0, 0, 0.01, 0, 0, 0, 0.01] }],
    ['L1', { massKg: 10, com: [-300, 0, 0], I: [0.02, 0, 0, 0, 0.30, 0, 0, 0, 0.30] }],
  ]);

  const smallReducer = REDUCERS[0]; // CSG-14-50: momentaryPeakTorque = 46 N*m (< 59.42 N*m)
  const checks = checkPair(
    tree,
    bodies,
    { j1: 0 },
    { j1: 0.5 },
    'trapezoid',
    () => ({ velocity: 0.5, acceleration: 10 }),
    'j1',
    MOTORS[0],
    smallReducer,
    { estop: 25 },
  );
  const mom = checks.find(c => c.name === 'reducer momentary peak torque');
  assert.ok(mom, 'momentary peak torque check must be present when estop is given');

  // Cruise on return stroke ends at q = v^2 / (2*a) = 0.25 / 20 = 0.0125 rad
  const oracleBackPeak = Math.abs(rnea(tree, bodies, { j1: 0.0125 }, { j1: -0.5 }, { j1: 25 }).j1);
  assertNear(mom.value, oracleBackPeak, 1e-4, 'bidirectional E-stop momentary peak torque');
  assert.equal(mom.ok, false, '46 N*m momentary peak reducer must fail 59.42 N*m downward E-stop');

  // Stationary holding shoulder joint experiences coupled dynamic reaction E-stop from fast decelerating elbow
  const tree2R: JointTree = {
    version: 1,
    base: 'L0',
    links: [
      { id: 'L0', part: 'L0', name: 'L0' },
      { id: 'L1', part: 'L1', name: 'L1' },
      { id: 'L2', part: 'L2', name: 'L2' },
    ],
    joints: [
      { key: 'j1', type: 'continuous', parent: 'L0', child: 'L1', axis: [0, 1, 0], origin: [0, 0, 0], mates: [] },
      { key: 'j2', type: 'continuous', parent: 'L1', child: 'L2', axis: [0, 1, 0], origin: [-300, 0, 0], mates: [] },
    ],
    loops: [],
    couplings: [],
    problems: [],
    notes: [],
  };
  const bodies2R = new Map<string, LinkBody>([
    ['L0', { massKg: 1, com: [0, 0, 0], I: [0.01, 0, 0, 0, 0.01, 0, 0, 0, 0.01] }],
    ['L1', { massKg: 4, com: [-150, 0, 0], I: [0.01, 0, 0, 0, 0.05, 0, 0, 0, 0.05] }],
    ['L2', { massKg: 6, com: [-500, 0, 0], I: [0.01, 0, 0, 0, 0.08, 0, 0, 0, 0.08] }],
  ]);
  // j1 stays at 0 (holding gravity load) while j2 sweeps 0 -> 0.6 rad and triggers E-stop = 40 rad/s^2
  const holdChecks = checkPair(
    tree2R,
    bodies2R,
    { j1: 0, j2: 0 },
    { j1: 0, j2: 0.6 },
    'trapezoid',
    () => ({ velocity: 1.0, acceleration: 10 }),
    'j1',
    MOTORS[0],
    REDUCERS[REDUCERS.length - 1],
    { estop: 40 },
  );
  const staticHoldOnly = Math.abs(rnea(tree2R, bodies2R, { j1: 0, j2: 0 }, { j1: 0, j2: 0 }, { j1: 0, j2: 0 }).j1);
  const holdMom = holdChecks.find(c => c.name === 'reducer momentary peak torque')!;
  assert.ok(
    holdMom.value > staticHoldOnly + 10,
    `holding joint must capture coupled elbow E-stop reaction (${holdMom.value} > ${staticHoldOnly})`,
  );
});

test('1B: mid-segment outstretched configuration peak load inertia ratio is captured analytically for symmetric and asymmetric crossings', () => {
  const tree2R: JointTree = {
    version: 1,
    base: 'L0',
    links: [
      { id: 'L0', part: 'L0', name: 'L0' },
      { id: 'L1', part: 'L1', name: 'L1' },
      { id: 'L2', part: 'L2', name: 'L2' },
    ],
    joints: [
      { key: 'j1', type: 'continuous', parent: 'L0', child: 'L1', axis: [0, 0, 1], origin: [0, 0, 0], mates: [] },
      { key: 'j2', type: 'continuous', parent: 'L1', child: 'L2', axis: [0, 0, 1], origin: [400, 0, 0], mates: [] },
    ],
    loops: [],
    couplings: [],
    problems: [],
    notes: [],
  };
  const bodies2R = new Map<string, LinkBody>([
    ['L0', { massKg: 1, com: [0, 0, 0], I: [0.01, 0, 0, 0, 0.01, 0, 0, 0, 0.01] }],
    ['L1', { massKg: 2, com: [200, 0, 0], I: [0.01, 0, 0, 0, 0.01, 0, 0, 0, 0.03] }],
    ['L2', { massKg: 5, com: [700, 0, 0], I: [0.01, 0, 0, 0, 0.01, 0, 0, 0, 0.04] }],
  ]);

  const N0 = si(REDUCERS[0].ratio);
  const Jm0 = si(MOTORS[0].rotorInertia) + si(REDUCERS[0].inputInertia);
  const oracleJLoad = massMatrix(tree2R, bodies2R, { j1: 0.1, j2: 0 }).M[0][0];
  const oracleRatio = oracleJLoad / (N0 * N0) / Jm0;

  // Asymmetric elbow sweep (-1.1 rad -> +2.7 rad) crosses q2 = 0 at u* = 1.1 / 3.8 inside cruise
  const pairChecks = checkPair(
    tree2R,
    bodies2R,
    { j1: 0, j2: -1.1 },
    { j1: 0.4, j2: 2.7 },
    'trapezoid',
    () => ({ velocity: 2.0, acceleration: 12.0 }),
    'j1',
    MOTORS[0],
    REDUCERS[0],
    { inertiaRatio: 30 },
  );
  const ratioCheck = pairChecks.find(c => c.name === 'inertia ratio')!;
  assertNear(ratioCheck.value, oracleRatio, 1e-9, 'checkPair mid-cruise outstretched inertia ratio');
  assert.equal(ratioCheck.ok, false, '61.90 inertia ratio must fail 30 limit instead of slipping past at 17.69');

  const sizing = sizeActuators(
    tree2R,
    bodies2R,
    { j1: 0, j2: -2.4 },
    { j1: 0.5, j2: 2.4 },
    'trapezoid',
    () => ({ velocity: 2.0, acceleration: 8.0 }),
    { motors: [MOTORS[0]], reducers: [REDUCERS[0]], inertiaRatio: 30 },
  );
  const j1Sizing = sizing.joints.find(j => j.key === 'j1')!;
  assert.equal(j1Sizing.choice, null, 'sizeActuators must reject reducer exceeding mid-cruise inertia ratio');
});

test('1C: linkInertia handles doc=null evaluated solids, Steiner transfer on shifted-CoM instance overrides, and per-body issue isolation', async () => {
  const boxDoc = rectanglePart(40, 20, 10);
  const boxEval = await evaluatePart(boxDoc, 1);
  assert.equal(boxEval.ok, true);

  // 1. doc === null with evaluated solid BodyResults computes exact default-density mass, CoM, and inertia
  const withDoc = linkInertia('arm', 'p1', boxDoc, boxEval.bodies, IDENTITY_FRAME);
  const nullDoc = linkInertia('arm', 'p1', null, boxEval.bodies, IDENTITY_FRAME);
  assertNear(nullDoc.massKg, withDoc.massKg, 1e-12, 'doc=null massKg');
  for (let i = 0; i < 3; i++) assertNear(nullDoc.comM[i], withDoc.comM[i], 1e-12, `doc=null comM[${i}]`);
  for (let i = 0; i < 9; i++) assertNear(nullDoc.inertia[i], withDoc.inertia[i], 1e-15, `doc=null inertia[${i}]`);
  assert.deepEqual(nullDoc.issues.map(i => i.code), ['MATERIAL_ASSUMED']);

  // 2. Multi-body part with instancePhysicalOverride shifting centerOfMassLocal without inertiaTensorLocal applies Steiner transfer
  // and satisfies SPD + triangle inequality in any rotated link frame
  const twoBodyPart: StudioDoc = {
    ...emptyDoc(),
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 10 },
      { id: 'n2', kind: 'sketch', profile: 'rectangle', min: [40, 0], max: [60, 20] },
      { id: 'n3', kind: 'extrude', sketch: 2, height: 10 },
    ],
    outputs: {
      bA: { node: 1, side: 'solid' },
      bB: { node: 3, side: 'solid' },
    },
  };
  const twoEval = evaluateDoc(twoBodyPart, 0);
  assert.equal(twoEval.ok, true);
  const baseTwo = linkInertia('dual', 'dual', twoBodyPart, twoEval.bodies, IDENTITY_FRAME);
  // Base geometric CoM is [30, 10, 5] mm. Shift overridden CoM by +100 mm along X to [130, 10, 5] mm with massKg = 2.0 kg.
  const shiftedOv = linkInertia('dual', 'dual', null, twoEval.bodies, IDENTITY_FRAME, undefined, {
    massKg: 2.0,
    centerOfMassLocal: [130, 10, 5],
    provenance: 'vendor_datasheet',
  });
  assertNear(shiftedOv.massKg, 2.0, 1e-12, 'shifted override massKg');
  assertNear(shiftedOv.comM[0], 0.13, 1e-12, 'shifted override comM[0]');
  const scale = 2.0 / baseTwo.massKg;
  const dx = 0.1; // 100 mm = 0.1 m along X -> adds m * dx^2 = 2.0 * 0.01 = 0.02 kg*m^2 to Iyy and Izz, 0 to Ixx
  assertNear(shiftedOv.inertia[0], baseTwo.inertia[0] * scale, 1e-12, 'Steiner Ixx unchanged along shift axis');
  assertNear(shiftedOv.inertia[4], baseTwo.inertia[4] * scale + 2.0 * dx * dx, 1e-12, 'Steiner Iyy includes +M*dx^2');
  assertNear(shiftedOv.inertia[8], baseTwo.inertia[8] * scale + 2.0 * dx * dx, 1e-12, 'Steiner Izz includes +M*dx^2');
  assert.deepEqual(shiftedOv.issues, [], 'Steiner-transferred tensor must satisfy SPD and triangle inequality');

  // 3. Per-body override issue isolation & fail-closed multi-body mass when one body has an invalid override and another is an open shell
  const openShellBody: BodyResult = {
    ...twoEval.bodies[1],
    key: 'open_shell',
    volume: null,
    centroid: undefined,
    inertia: undefined,
  };
  const mixedBadDoc: StudioDoc = {
    ...twoBodyPart,
    bodies: {
      [twoEval.bodies[0].key]: {
        physicalOverride: {
          massKg: 3.0,
          inertiaTensorLocal: [-0.5, 0.2, 0.2, 0, 0, 0] as unknown as [number, number, number, number, number, number],
          provenance: 'measured',
        },
      },
    },
  };
  const mixedBad = linkInertia(
    'mixed',
    'mixed',
    mixedBadDoc,
    [twoEval.bodies[0], twoEval.bodies[1], openShellBody],
    IDENTITY_FRAME as { origin: [number, number, number]; R: Mat3 },
  );
  assert.equal(mixedBad.massKg, 0, 'corrupted body override must fail closed instead of returning partial link mass');
  assert.ok(mixedBad.issues.some(i => i.code === 'NOT_SPD'), 'must report NOT_SPD on invalid body override');
  assert.ok(mixedBad.issues.some(i => i.code === 'NO_VOLUME'), 'must still report NO_VOLUME on open-shell sibling body');
});
