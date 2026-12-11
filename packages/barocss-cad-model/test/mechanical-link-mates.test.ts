import test from 'node:test';
import assert from 'node:assert/strict';
import { addMate, addPart, editMate, solveDoc } from '../src/assembly/edit';
import { tablesFor } from '../src/assembly/faces';
import { BASE, solveAssembly, solveMechanicalLinkDrag, type FaceTable, type Mate, type Vec3 } from '../src/assembly/mates';
import { assembly, part, Location } from '../src/api/index';
import { dispatchTool, type ChatState } from '../src/chat/tools';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { emptyDoc, type PartInstance, type StudioDoc } from '../src/doc/types';
import { evaluatePart } from '../src/engine/evaluate';
import { DEG, rotationMatrix } from '../src/engine/placement';
import { forwardKinematics } from '../src/robot/fk';
import { jointTree } from '../src/robot/joints';
import { exportUrdf } from '../src/robot/urdf';
import { exportMjcf } from '../src/robot/mjcf';

const TOL = 1e-6;
const near = (a: number, b: number, eps = TOL) => {
  assert.ok(Math.abs(a - b) <= eps, `expected ${a} ≈ ${b} (diff=${Math.abs(a - b)} > ${eps})`);
};
const angularNear = (a: number, b: number, eps = TOL) => {
  const diff = Math.abs(wrap180(a - b));
  assert.ok(diff <= eps, `expected angle ${a}° ≈ ${b}° (diff=${diff} > ${eps})`);
};
const vecNear = (a: readonly number[], b: readonly number[], eps = TOL) => {
  assert.equal(a.length, b.length);
  for (let i = 0; i < a.length; i++) near(a[i], b[i], eps);
};

function wrap180(deg: number): number {
  return (Math.atan2(Math.sin(deg * DEG), Math.cos(deg * DEG))) / DEG;
}

function angleAboutAxisDeg(rotation: readonly number[], localAxis: Vec3, worldAxis: Vec3): number {
  const R = rotationMatrix(rotation);
  const pref: Vec3 = Math.abs(localAxis[0]) < 1 - 1e-12 ? [1, 0, 0] : [0, 1, 0];
  const d = localAxis[0] * pref[0] + localAxis[1] * pref[1] + localAxis[2] * pref[2];
  const rawX: Vec3 = [pref[0] - localAxis[0] * d, pref[1] - localAxis[1] * d, pref[2] - localAxis[2] * d];
  const l = Math.hypot(...rawX);
  const lx: Vec3 = [rawX[0] / l, rawX[1] / l, rawX[2] / l];
  const wx: Vec3 = [
    R[0] * lx[0] + R[1] * lx[1] + R[2] * lx[2],
    R[3] * lx[0] + R[4] * lx[1] + R[5] * lx[2],
    R[6] * lx[0] + R[7] * lx[1] + R[8] * lx[2],
  ];
  const pW: Vec3 = Math.abs(worldAxis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const dw = worldAxis[0] * pW[0] + worldAxis[1] * pW[1] + worldAxis[2] * pW[2];
  const e1Raw: Vec3 = [pW[0] - worldAxis[0] * dw, pW[1] - worldAxis[1] * dw, pW[2] - worldAxis[2] * dw];
  const e1L = Math.hypot(...e1Raw);
  const e1: Vec3 = [e1Raw[0] / e1L, e1Raw[1] / e1L, e1Raw[2] / e1L];
  const e2: Vec3 = [
    worldAxis[1] * e1[2] - worldAxis[2] * e1[1],
    worldAxis[2] * e1[0] - worldAxis[0] * e1[2],
    worldAxis[0] * e1[1] - worldAxis[1] * e1[0],
  ];
  return Math.atan2(wx[0] * e2[0] + wx[1] * e2[1] + wx[2] * e2[2], wx[0] * e1[0] + wx[1] * e1[1] + wx[2] * e1[2]) / DEG;
}

const makeInst = (id: string, pos: Vec3 = [0, 0, 0], rot: Vec3 = [0, 0, 0], extra: Partial<PartInstance> = {}): PartInstance => ({
  id,
  name: id,
  doc: emptyDoc(),
  position: pos,
  rotation: rot,
  ...extra,
});

const GEAR_FACE_Z: FaceTable = {
  shaft: { kind: 'cylinder', point: [0, 0, 0], axis: [0, 0, 1], radius: 10, outer: true },
  bottom: { kind: 'plane', point: [0, 0, 0], normal: [0, 0, -1], centre: [0, 0, 0] },
};

const GEAR_FACE_X: FaceTable = {
  shaft: { kind: 'cylinder', point: [0, 0, 0], axis: [1, 0, 0], radius: 10, outer: true },
  side: { kind: 'plane', point: [0, 0, 0], normal: [-1, 0, 0], centre: [0, 0, 0] },
};

const RACK_FACE_X: FaceTable = {
  rail: { kind: 'cylinder', point: [0, 0, 0], axis: [1, 0, 0], radius: 5, outer: true },
  edgeX: { kind: 'line', point: [0, 0, 0], axis: [1, 0, 0], length: 100 },
  top: { kind: 'plane', point: [0, 0, 0], normal: [0, 0, 1], centre: [0, 0, 0] },
  endY: { kind: 'plane', point: [0, 0, 0], normal: [0, 1, 0], centre: [0, 0, 0] },
};

function makeBaseTables(extra: Record<string, FaceTable>): (part: string) => FaceTable {
  const baseTable: FaceTable = {
    shaft1: { kind: 'cylinder', point: [0, 0, 0], axis: [0, 0, 1], radius: 10, outer: true },
    shaft2: { kind: 'cylinder', point: [40, 0, 0], axis: [0, 0, 1], radius: 20, outer: true },
    shaft3: { kind: 'cylinder', point: [100, 0, 0], axis: [0, 0, 1], radius: 10, outer: true },
    bevelX: { kind: 'cylinder', point: [40, 0, 20], axis: [1, 0, 0], radius: 10, outer: true },
    planeZ0: { kind: 'plane', point: [0, 0, 0], normal: [0, 0, 1], centre: [0, 0, 0] },
    planeX40: { kind: 'plane', point: [40, 0, 0], normal: [1, 0, 0], centre: [40, 0, 0] },
    railX: { kind: 'cylinder', point: [0, 35, 0], axis: [1, 0, 0], radius: 5, outer: true },
    nutZ: { kind: 'cylinder', point: [0, 0, 0], axis: [0, 0, 1], radius: 5, outer: false },
  };
  return (partId: string) => (partId === BASE ? baseTable : extra[partId]);
}

function hingePairMates(id: string, instId: string, baseShaft: string, partFace = 'shaft', planeFace = 'planeZ0', partPlane = 'bottom'): Mate[] {
  return [
    { id: `${id}_c`, kind: 'concentric', a: { part: BASE, face: baseShaft }, b: { part: instId, face: partFace }, flip: false },
    { id: `${id}_p`, kind: 'coincident', a: { part: BASE, face: planeFace }, b: { part: instId, face: partPlane } },
  ];
}

test('Gear Mate: exact ratio (teethA/teethB), external vs internal reversal, phase offset, multi-turn & bevel axes', () => {
  const g1 = makeInst('g1', [0, 0, 0], [0, 0, 0]);
  const g2 = makeInst('g2', [40, 0, 0], [0, 0, 12]);
  const g3 = makeInst('g3', [40, 0, 20], [0, 0, 0]);
  const tables = makeBaseTables({ g1: GEAR_FACE_Z, g2: GEAR_FACE_Z, g3: GEAR_FACE_X });

  const baseMates: Mate[] = [
    ...hingePairMates('h1', 'g1', 'shaft1'),
    ...hingePairMates('h2', 'g2', 'shaft2'),
    ...hingePairMates('h3', 'g3', 'bevelX', 'shaft', 'planeX40', 'side'),
  ];

  // External spur mesh 20T / 40T => ratio = 0.5, g2 spins -0.5 * driveAngle from initial 12° phase.
  const extGear: Mate = {
    id: 'gear_ext',
    kind: 'gear',
    a: { part: 'g1', face: 'shaft' },
    b: { part: 'g2', face: 'shaft' },
    teethA: 20,
    teethB: 40,
    ratio: 0.5,
    reverse: false,
    driveAngle: 90,
    home: { a: 0, b: 12 },
  };
  const rExt = solveAssembly([g1, g2], [...baseMates.slice(0, 4), extGear], tables);
  assert.deepEqual(rExt.problems, []);
  near(wrap180(angleAboutAxisDeg(rExt.instances[0].rotation, [0, 0, 1], [0, 0, 1])), 90);
  near(wrap180(angleAboutAxisDeg(rExt.instances[1].rotation, [0, 0, 1], [0, 0, 1])), wrap180(12 - 0.5 * 90));

  // Internal gear mesh (reverse: true): same spin sense (+0.5 * 90°).
  const intGear: Mate = { ...extGear, reverse: true, driveAngle: 90 };
  const rInt = solveAssembly([g1, g2], [...baseMates.slice(0, 4), intGear], tables);
  assert.deepEqual(rInt.problems, []);
  near(wrap180(angleAboutAxisDeg(rInt.instances[1].rotation, [0, 0, 1], [0, 0, 1])), wrap180(12 + 0.5 * 90));

  // Bevel 90-degree axes (+Z -> +X) + Multi-turn drive (720° on g1 -> -360° on g2 -> +90° on g3 with ratio 0.25).
  const bevelChain: Mate[] = [
    ...baseMates,
    { id: 'g12', kind: 'gear', a: { part: 'g1', face: 'shaft' }, b: { part: 'g2', face: 'shaft' }, ratio: 0.5, reverse: false, driveAngle: 720, home: { a: 0, b: 12 } },
    { id: 'g23', kind: 'gear', a: { part: 'g2', face: 'shaft' }, b: { part: 'g3', face: 'shaft' }, ratio: 0.25, reverse: false, home: { a: 12, b: 0 } },
  ];
  const rChain = solveAssembly([g1, g2, g3], bevelChain, tables);
  assert.deepEqual(rChain.problems, []);
  near(wrap180(angleAboutAxisDeg(rChain.instances[0].rotation, [0, 0, 1], [0, 0, 1])), 0);
  near(wrap180(angleAboutAxisDeg(rChain.instances[1].rotation, [0, 0, 1], [0, 0, 1])), 12);
  near(wrap180(angleAboutAxisDeg(rChain.instances[2].rotation, [1, 0, 0], [1, 0, 0])), 90);

  // Drive again at 780° (+60° past 720°): g2 = 12 - 30 = -18°, g3 = 90 + (-0.25)*(-390) = 97.5° -> wrap 97.5°.
  const rChain2 = solveAssembly(rChain.instances, [
    ...baseMates,
    { ...bevelChain[6], driveAngle: 780 },
    bevelChain[7],
  ], tables, rChain.instances);
  assert.deepEqual(rChain2.problems, []);
  near(wrap180(angleAboutAxisDeg(rChain2.instances[0].rotation, [0, 0, 1], [0, 0, 1])), 60);
  near(wrap180(angleAboutAxisDeg(rChain2.instances[1].rotation, [0, 0, 1], [0, 0, 1])), wrap180(12 - 30));
  near(wrap180(angleAboutAxisDeg(rChain2.instances[2].rotation, [1, 0, 0], [1, 0, 0])), 97.5);
});

test('Gear Mate: refuses 0-DoF locked part, perpendicular hinge axis, incompatible 3-gear loop, and conflicting second drive', () => {
  const g1 = makeInst('g1');
  const g2 = makeInst('g2', [40, 0, 0]);
  const g3 = makeInst('g3', [100, 0, 0]);
  const tables = makeBaseTables({ g1: GEAR_FACE_Z, g2: GEAR_FACE_Z, g3: GEAR_FACE_Z });

  // Fastened g2 has 0 turns -> refused.
  const lockedRes = solveAssembly([g1, g2], [
    ...hingePairMates('h1', 'g1', 'shaft1'),
    { id: 'fast', kind: 'fastened', a: { part: BASE, face: 'planeZ0' }, b: { part: 'g2', face: 'bottom' } },
    { id: 'bad_locked', kind: 'gear', a: { part: 'g1', face: 'shaft' }, b: { part: 'g2', face: 'shaft' }, ratio: 1, driveAngle: 30 },
  ], tables);
  assert.deepEqual(lockedRes.problems.filter(p => p.mate !== 'bad_locked'), []);
  assert.ok(lockedRes.problems.some(p => p.mate === 'bad_locked'));

  // Perpendicular hinge: g2 constrained around X hinge while gear picks local perpShaft (world Z).
  const perpRes = solveAssembly([g1, g2], [
    ...hingePairMates('h1', 'g1', 'shaft1'),
    ...hingePairMates('h2x', 'g2', 'bevelX', 'shaft', 'planeX40', 'side'),
    { id: 'bad_perp', kind: 'gear', a: { part: 'g1', face: 'shaft' }, b: { part: 'g2', face: 'perpShaft' }, ratio: 1 },
  ], makeBaseTables({
    g1: GEAR_FACE_Z,
    g2: {
      ...GEAR_FACE_Z,
      side: GEAR_FACE_X.side,
      perpShaft: { kind: 'cylinder', point: [0, 0, 0], axis: [1, 0, 0], radius: 5, outer: true },
    },
  }));
  assert.ok(perpRes.problems.some(p => p.mate === 'bad_perp'));

  // 3-gear closed loop of external 1:1 gears has loop gain (-1)*(-1)*(-1) = -1 != +1 -> incompatible loop refused.
  const loopRes = solveAssembly([g1, g2, g3], [
    ...hingePairMates('h1', 'g1', 'shaft1'),
    ...hingePairMates('h2', 'g2', 'shaft2'),
    ...hingePairMates('h3', 'g3', 'shaft3'),
    { id: 'g12', kind: 'gear', a: { part: 'g1', face: 'shaft' }, b: { part: 'g2', face: 'shaft' }, ratio: 1 },
    { id: 'g23', kind: 'gear', a: { part: 'g2', face: 'shaft' }, b: { part: 'g3', face: 'shaft' }, ratio: 1 },
    { id: 'g31', kind: 'gear', a: { part: 'g3', face: 'shaft' }, b: { part: 'g1', face: 'shaft' }, ratio: 1 },
  ], tables);
  assert.ok(loopRes.problems.some(p => p.mate === 'g31' && /loop/i.test(p.reason)));

  // Conflicting explicit driveAngle in same chain refused cleanly.
  const dupDrive = solveAssembly([g1, g2], [
    ...hingePairMates('h1', 'g1', 'shaft1'),
    ...hingePairMates('h2', 'g2', 'shaft2'),
    { id: 'g12a', kind: 'gear', a: { part: 'g1', face: 'shaft' }, b: { part: 'g2', face: 'shaft' }, ratio: 0.5, driveAngle: 60 },
    { id: 'g12b', kind: 'gear', a: { part: 'g1', face: 'shaft' }, b: { part: 'g2', face: 'shaft' }, ratio: 0.5, driveAngle: 90 },
  ], tables);
  assert.ok(dupDrive.problems.some(p => p.mate === 'g12b' && /disagrees/i.test(p.reason)));
});

test('Rack-and-Pinion Mate: exact Δx = ±R·Δθ, reverse, multi-turn driveDistance/driveAngle, gear+rack chain, DoF refusals', () => {
  const pinion = makeInst('pinion', [0, 0, 0]);
  const rack = makeInst('rack', [15, 35, 0]);
  const tables = makeBaseTables({ pinion: GEAR_FACE_Z, rack: RACK_FACE_X });
  const R = 15;

  const baseMates: Mate[] = [
    ...hingePairMates('hp', 'pinion', 'shaft1'),
    { id: 'hr1', kind: 'concentric', a: { part: BASE, face: 'railX' }, b: { part: 'rack', face: 'rail' }, flip: false },
    { id: 'hr2', kind: 'coincident', a: { part: BASE, face: 'planeZ0' }, b: { part: 'rack', face: 'top' } }, // keeps rack non-rotating while free along railX
  ];

  // 90° rotation -> Δx = 15 * (π / 2) from home x = 15.
  const rp90: Mate = {
    id: 'rp1',
    kind: 'rack-pinion',
    a: { part: 'pinion', face: 'shaft' },
    b: { part: 'rack', face: 'edgeX' },
    pitchRadius: R,
    reverse: false,
    driveAngle: 90,
    home: { a: 0, b: 15 },
  };
  const r90 = solveAssembly([pinion, rack], [...baseMates, rp90], tables);
  assert.deepEqual(r90.problems, []);
  near(wrap180(angleAboutAxisDeg(r90.instances[0].rotation, [0, 0, 1], [0, 0, 1])), 90);
  near(r90.instances[1].position[0], 15 + R * (Math.PI / 2));

  // Reversed direction -> Δx = -15 * (π / 2).
  const rRev = solveAssembly([pinion, rack], [...baseMates, { ...rp90, reverse: true }], tables);
  assert.deepEqual(rRev.problems, []);
  near(rRev.instances[1].position[0], 15 - R * (Math.PI / 2));

  // Multi-turn 720° -> Δx = 15 * 4π (no 360° wraparound snapback).
  const rMulti = solveAssembly([pinion, rack], [...baseMates, { ...rp90, driveAngle: 720 }], tables);
  assert.deepEqual(rMulti.problems, []);
  near(rMulti.instances[1].position[0], 15 + R * 4 * Math.PI);

  // Reverse driving by linear driveDistance = 30 mm -> pinion rotates 30 / 15 = 2 rad (= 114.591559°).
  const rpDist: Mate = { id: 'rp1', kind: 'rack-pinion', a: { part: 'pinion', face: 'shaft' }, b: { part: 'rack', face: 'edgeX' }, pitchRadius: R, driveDistance: 30, home: { a: 0, b: 15 } };
  const rDist = solveAssembly([pinion, rack], [...baseMates, rpDist], tables);
  assert.deepEqual(rDist.problems, []);
  near(rDist.instances[1].position[0], 45);
  near(wrap180(angleAboutAxisDeg(rDist.instances[0].rotation, [0, 0, 1], [0, 0, 1])), (2 / DEG));

  // Refuses when rack has 0 linear DoF (planeX40 locks X along railX).
  const lockedRack = solveAssembly([pinion, rack], [
    ...baseMates,
    { id: 'lockX', kind: 'coincident', a: { part: BASE, face: 'planeX40' }, b: { part: 'rack', face: 'endX' } },
    rp90,
  ], makeBaseTables({
    pinion: GEAR_FACE_Z,
    rack: { ...RACK_FACE_X, endX: { kind: 'plane', point: [0, 0, 0], normal: [-1, 0, 0], centre: [0, 0, 0] } },
  }));
  assert.deepEqual(lockedRack.problems.filter(p => p.mate !== 'rp1'), []);
  assert.ok(lockedRack.problems.some(p => p.mate === 'rp1'));
});

test('Screw Mate: right/left hand helical pitch, multi-turn 720°, concentric+screw, free-mode sync, gear->leadscrew->carriage', () => {
  const bolt = makeInst('bolt', [0, 0, 10], [0, 0, 0]);
  const tables = makeBaseTables({ bolt: GEAR_FACE_Z });

  // Standalone right-hand screw mate (pitch = 4 mm/rev): 360° -> +4 mm, 720° -> +8 mm from home z = 10.
  const screwRight: Mate = {
    id: 'sc1',
    kind: 'screw',
    a: { part: BASE, face: 'nutZ' },
    b: { part: 'bolt', face: 'shaft' },
    pitchMmPerRev: 4,
    hand: 'right',
    flip: false,
    driveAngle: 180,
    home: { a: 0, b: 10 },
  };
  const r180 = solveAssembly([bolt], [screwRight], tables);
  assert.deepEqual(r180.problems, []);
  assert.deepEqual(r180.freedom.bolt, { turns: 1, slides: 1 });
  angularNear(angleAboutAxisDeg(r180.instances[0].rotation, [0, 0, 1], [0, 0, 1]), 180);
  near(r180.instances[0].position[2], 12);

  const r720 = solveAssembly(r180.instances, [{ ...screwRight, driveAngle: 720 }], tables, r180.instances);
  assert.deepEqual(r720.problems, []);
  near(r720.instances[0].position[2], 18);

  // Left-hand thread: +360° -> -4 mm, driveDistance = -6 mm -> +540° (wrapped 180°).
  const screwLeft: Mate = { ...screwRight, hand: 'left', driveAngle: 360 };
  const rLeft = solveAssembly([bolt], [screwLeft], tables);
  assert.deepEqual(rLeft.problems, []);
  near(rLeft.instances[0].position[2], 6);

  // Paired concentric + screw on same axis works seamlessly and detects axial conflict with distance mate.
  const rPaired = solveAssembly([bolt], [
    { id: 'c1', kind: 'concentric', a: { part: BASE, face: 'nutZ' }, b: { part: 'bolt', face: 'shaft' }, flip: false },
    { ...screwRight, driveDistance: 6, driveAngle: undefined },
  ], tables);
  assert.deepEqual(rPaired.problems, []);
  near(rPaired.instances[0].position[2], 16);
  angularNear(angleAboutAxisDeg(rPaired.instances[0].rotation, [0, 0, 1], [0, 0, 1]), 180); // 6 / 4 rev = 540° ≡ 180°

  // Conflicting axial distance mate is refused.
  const rConflict = solveAssembly([bolt], [
    { id: 'd_bad', kind: 'distance', a: { part: BASE, face: 'planeZ0' }, b: { part: 'bolt', face: 'bottom' }, distance: 25 },
    { ...screwRight, driveAngle: 180 },
  ], tables);
  assert.ok(rConflict.problems.some(p => p.mate === 'sc1' || p.mate === 'd_bad'));

  // Free-mode increment via `before`: rotating bolt by +90° advances z by +1 mm.
  const freeScrew: Mate = { id: 'sc_free', kind: 'screw', a: { part: BASE, face: 'nutZ' }, b: { part: 'bolt', face: 'shaft' }, pitchMmPerRev: 4, hand: 'right', flip: false };
  const boltAt0 = makeInst('bolt', [0, 0, 10], [0, 0, 0]);
  const boltTurned90 = makeInst('bolt', [0, 0, 10], [0, 0, 90]);
  const rFree = solveAssembly([boltTurned90], [freeScrew], tables, [boltAt0]);
  assert.deepEqual(rFree.problems, []);
  near(rFree.instances[0].position[2], 11);

  // Chained Gear -> Leadscrew -> Non-rotating Carriage: motor +360° -> leadscrew -180° -> carriage +2 mm!
  const motor = makeInst('motor', [0, 0, 0]);
  const lead = makeInst('lead', [40, 0, 0]);
  const carriage = makeInst('carriage', [40, 0, 10]);
  const chainTables = makeBaseTables({
    motor: GEAR_FACE_Z,
    lead: GEAR_FACE_Z,
    carriage: {
      shaft: { kind: 'cylinder', point: [0, 0, 0], axis: [0, 0, 1], radius: 5, outer: false },
      antiRot: { kind: 'plane', point: [0, 0, 0], normal: [0, 1, 0] },
    },
    ...(BASE ? {} : {}),
  });
  const baseWithY: FaceTable = {
    ...makeBaseTables({})('base')!,
    planeY0: { kind: 'plane', point: [0, 0, 0], normal: [0, -1, 0] },
  };
  const chainTblFn = (p: string) => p === BASE ? baseWithY : chainTables(p);
  const chainRes = solveAssembly([motor, lead, carriage], [
    ...hingePairMates('hm', 'motor', 'shaft1'),
    ...hingePairMates('hl', 'lead', 'shaft2'),
    { id: 'anti', kind: 'coincident', a: { part: BASE, face: 'planeY0' }, b: { part: 'carriage', face: 'antiRot' }, flip: false },
    { id: 'g_ml', kind: 'gear', a: { part: 'motor', face: 'shaft' }, b: { part: 'lead', face: 'shaft' }, ratio: 0.5, reverse: false, driveAngle: 360, home: { a: 0, b: 0 } },
    { id: 's_lc', kind: 'screw', a: { part: 'lead', face: 'shaft' }, b: { part: 'carriage', face: 'shaft' }, pitchMmPerRev: 4, hand: 'right', flip: false, home: { a: 0, b: 10 } },
  ], chainTblFn);
  assert.deepEqual(chainRes.problems, []);
  angularNear(angleAboutAxisDeg(chainRes.instances[1].rotation, [0, 0, 1], [0, 0, 1]), 180);
  angularNear(angleAboutAxisDeg(chainRes.instances[2].rotation, [0, 0, 1], [0, 0, 1]), 0);
  // Leadscrew turned -180°, carriage stays 0°, so Δθ_rel = 0 - (-π) = +π => Δz = +2 mm => z = 12 mm.
  near(chainRes.instances[2].position[2], 12);
});

test('B-rep integration: .bcad save/open roundtrip, addMate/editMate, Assembly facade, dispatchTool, and Robot FK/URDF/MJCF', async () => {
  const basePlate = part('basePlate')
    .box({ w: 160, d: 80, h: 10, x: -40, y: -30, z: 0 })
    .cylinder({ r: 6, h: 15, x: 0, y: 0, z: 0 })
    .cylinder({ r: 6, h: 15, x: 50, y: 0, z: 0 });
  const shaftPart = part('roller').cylinder({ r: 10, h: 12 });
  const blockPart = part('slider').box({ w: 20, d: 20, h: 12, x: -10, y: -10, z: 0 });

  // Build document via addPart / addMate / editMate with real evaluated B-rep face tables.
  let doc = basePlate.doc;
  const g1 = addPart(doc, { name: 'Pinion', doc: shaftPart.doc, position: [0, 0, 10] });
  doc = g1.doc;
  const g2 = addPart(doc, { name: 'DrivenGear', doc: shaftPart.doc, position: [50, 0, 10] });
  doc = g2.doc;
  const rack = addPart(doc, { name: 'Rack', doc: blockPart.doc, position: [0, 35, 10] });
  doc = rack.doc;
  const screwPart = addPart(doc, { name: 'ScrewBolt', doc: shaftPart.doc, position: [0, 0, 22] });
  doc = screwPart.doc;

  const baseFaces = Object.entries(tablesFor(doc)(BASE)!);
  const g1Faces = Object.entries(tablesFor(doc)(g1.id)!);
  const g2Faces = Object.entries(tablesFor(doc)(g2.id)!);
  const rackFaces = Object.entries(tablesFor(doc)(rack.id)!);
  const screwFaces = Object.entries(tablesFor(doc)(screwPart.id)!);

  const baseCyl0 = baseFaces.find(([, f]) => f.kind === 'cylinder' && Math.abs(f.point[0]) < 1)![0];
  const baseCyl50 = baseFaces.find(([, f]) => f.kind === 'cylinder' && Math.abs(f.point[0] - 50) < 1)![0];
  const baseTop = baseFaces.find(([, f]) => f.kind === 'plane' && f.normal[2] > 0.9 && Math.abs(f.point[2] - 10) < 0.1)![0];
  const g1Cyl = g1Faces.find(([, f]) => f.kind === 'cylinder')![0];
  const g1Bot = g1Faces.find(([, f]) => f.kind === 'plane' && f.normal[2] < -0.9)![0];
  const g2Cyl = g2Faces.find(([, f]) => f.kind === 'cylinder')![0];
  const g2Bot = g2Faces.find(([, f]) => f.kind === 'plane' && f.normal[2] < -0.9)![0];
  const rackBot = rackFaces.find(([, f]) => f.kind === 'plane' && f.normal[2] < -0.9)![0];
  const rackSideY = rackFaces.find(([, f]) => f.kind === 'plane' && f.normal[1] < -0.9)![0];
  const rackEdgeEntry = rackFaces.find(([, f]) => f.kind === 'line' && f.axis[0] > 0.9)!;
  const rackEdgeX = rackEdgeEntry[0];
  const g1Sign = Math.sign((g1Faces.find(([k]) => k === g1Cyl)![1] as { axis: Vec3 }).axis[2]);
  const g2Sign = Math.sign((g2Faces.find(([k]) => k === g2Cyl)![1] as { axis: Vec3 }).axis[2]);
  const screwCyl = screwFaces.find(([, f]) => f.kind === 'cylinder')![0];
  const screwSignZ = Math.sign((screwFaces.find(([k]) => k === screwCyl)![1] as { axis: Vec3 }).axis[2]);

  doc = addMate(doc, { kind: 'concentric', a: { part: BASE, face: baseCyl0 }, b: { part: g1.id, face: g1Cyl } }).doc;
  doc = addMate(doc, { kind: 'coincident', a: { part: BASE, face: baseTop }, b: { part: g1.id, face: g1Bot } }).doc;
  doc = addMate(doc, { kind: 'concentric', a: { part: BASE, face: baseCyl50 }, b: { part: g2.id, face: g2Cyl } }).doc;
  doc = addMate(doc, { kind: 'coincident', a: { part: BASE, face: baseTop }, b: { part: g2.id, face: g2Bot } }).doc;
  // Constrain Rack to slide only along +X (planar bottom on top + planar sideY against xz plane, flip true so rackSideY faces -Y in world).
  doc = addMate(doc, { kind: 'coincident', a: { part: BASE, face: baseTop }, b: { part: rack.id, face: rackBot } }).doc;
  doc = addMate(doc, { kind: 'distance', a: { part: BASE, face: 'origin:xz' }, b: { part: rack.id, face: rackSideY }, distance: 35, flip: true }).doc;

  // Add Gear, Rack-and-Pinion, and Screw mates first, then drive!
  const addedGear = addMate(doc, { kind: 'gear', a: { part: g1.id, face: g1Cyl }, b: { part: g2.id, face: g2Cyl }, teethA: 20, teethB: 40 });
  doc = addedGear.doc;
  const addedRack = addMate(doc, { kind: 'rack-pinion', a: { part: g1.id, face: g1Cyl }, b: { part: rack.id, face: rackEdgeX }, pitchRadius: 10 });
  doc = addedRack.doc;
  const addedScrew = addMate(doc, { kind: 'screw', a: { part: BASE, face: baseCyl50 }, b: { part: screwPart.id, face: screwCyl }, pitchMmPerRev: 3, hand: 'right' });
  doc = addedScrew.doc;
  const rackInitInst = doc.instances!.find(i => i.id === rack.id)!;
  const rackR0 = rotationMatrix(rackInitInst.rotation);
  const rackDirSign = Math.sign(rackR0[0]); // local +X edge in world X
  const rackInitX = rackInitInst.position[0];
  const screwInitZ = doc.instances!.find(i => i.id === screwPart.id)!.position[2];

  doc = editMate(doc, { id: addedGear.mate.id, driveAngle: 720 }).doc;
  doc = editMate(doc, { id: addedScrew.mate.id, driveAngle: 540 }).doc;

  const rackBeforeSaveX = doc.instances!.find(i => i.id === rack.id)!.position[0];
  const screwBeforeSaveZ = doc.instances!.find(i => i.id === screwPart.id)!.position[2];
  const expectedBaseCyl50Z = Math.sign((baseFaces.find(([k]) => k === baseCyl50)![1] as { axis: Vec3 }).axis[2]);
  near(rackBeforeSaveX - rackInitX, rackDirSign * 10 * 4 * Math.PI);
  near(screwBeforeSaveZ - screwInitZ, expectedBaseCyl50Z * 3 * 1.5);

  // .bcad save / open roundtrip preserves exact multi-turn poses & drive parameters with zero drift!
  const bytes = encodeStudioFile(doc);
  const opened = await readStudioFile(bytes);
  assert.ok('doc' in opened, `readStudioFile failed: ${JSON.stringify(opened)}`);
  const reSolved = solveDoc(opened.doc);
  assert.deepEqual(reSolved.problems, []);
  vecNear(reSolved.doc.instances!.find(i => i.id === rack.id)!.position, doc.instances!.find(i => i.id === rack.id)!.position);
  vecNear(reSolved.doc.instances!.find(i => i.id === screwPart.id)!.position, doc.instances!.find(i => i.id === screwPart.id)!.position);

  // Edit driveAngle afterwards: continues smoothly from unwrapped 720° -> 810°.
  const edited = editMate(reSolved.doc, { id: addedGear.mate.id, driveAngle: 810 });
  assert.deepEqual(edited.problems, []);
  near(edited.doc.instances!.find(i => i.id === rack.id)!.position[0] - rackInitX, rackDirSign * 10 * (810 * DEG));

  // Drag helper (`solveMechanicalLinkDrag`): turning Pinion +45° moves DrivenGear & Rack together & updates driveAngle!
  const dragOut = solveMechanicalLinkDrag({
    instances: edited.doc.instances!,
    mates: edited.doc.mates!,
    draggedId: g1.id,
    candidatePose: {
      position: edited.doc.instances!.find(i => i.id === g1.id)!.position,
      rotation: [0, 0, edited.doc.instances!.find(i => i.id === g1.id)!.rotation[2] + g1Sign * 45],
    },
    tables: tablesFor(edited.doc),
  });
  assert.ok(dragOut && dragOut.problems.length === 0);
  near(dragOut.mates.find(m => m.id === addedGear.mate.id)!.driveAngle!, 855);
  near(dragOut.instances.find(i => i.id === rack.id)!.position[0] - rackInitX, rackDirSign * 10 * (855 * DEG));

  // Robot jointTree + forwardKinematics + URDF + MJCF unit scaling check (`prismatic` in m vs `revolute` in rad)!
  const evalDoc = solveDoc(doc).doc;
  const tRes = jointTree({ instances: evalDoc.instances!, mates: evalDoc.mates!, tables: tablesFor(evalDoc) });
  assert.deepEqual(tRes.problems, []);
  const screwRev = tRes.joints.find(j => j.mates.includes(addedScrew.mate.id) && (j.type === 'revolute' || j.type === 'continuous'))!;
  const screwPrism = tRes.joints.find(j => j.mates.includes(addedScrew.mate.id) && j.type === 'prismatic')!;
  assert.equal(screwPrism.mimic?.joint, screwRev.key);
  near(screwPrism.mimic!.multiplier, (3 / (2 * Math.PI)));
  void screwSignZ;

  const g1Joint = tRes.joints.find(j => j.child === g1.id && (j.type === 'revolute' || j.type === 'continuous'))!;
  const g2Joint = tRes.joints.find(j => j.child === g2.id && (j.type === 'revolute' || j.type === 'continuous'))!;
  const rackJoint = tRes.joints.find(j => j.child === rack.id && j.type === 'prismatic')!;
  assert.equal(g2Joint.mimic?.joint, g1Joint.key);
  near(Math.abs(g2Joint.mimic!.multiplier), 0.5);
  assert.equal(Math.sign(g2Joint.mimic!.multiplier), -Math.sign(g1Sign * g2Sign));
  assert.equal(rackJoint.mimic?.joint, g1Joint.key);
  near(Math.abs(rackJoint.mimic!.multiplier), 10); // internal mm/rad

  const fk = forwardKinematics(tRes, { [g1Joint.key]: 1.0, [screwRev.key]: 2 * Math.PI });
  near(fk.values[g2Joint.key], g2Joint.mimic!.multiplier);
  near(fk.values[rackJoint.key], rackJoint.mimic!.multiplier);
  near(fk.values[screwPrism.key], 3);

  // Set exportable limits & ratings for URDF/MJCF check.
  const limitedDoc: StudioDoc = {
    ...evalDoc,
    robot: {
      version: 1,
      joints: {
        [g1Joint.key]: { effort: 5, velocity: 5 },
        [g2Joint.key]: { effort: 5, velocity: 5 },
        [rackJoint.key]: { lower: -200, upper: 200, effort: 50, velocity: 100 },
        [screwRev.key]: { effort: 5, velocity: 5 },
        [screwPrism.key]: { lower: -50, upper: 50, effort: 50, velocity: 100 },
      },
    },
  };
  const tLimited = jointTree({ instances: limitedDoc.instances!, mates: limitedDoc.mates!, tables: tablesFor(limitedDoc), settings: limitedDoc.robot });
  const bodiesByPart = new Map<string, Awaited<ReturnType<typeof evaluatePart>>>();
  for (const inst of limitedDoc.instances!) bodiesByPart.set(inst.id, await evaluatePart(inst.doc, 1));
  const baseEval = await evaluatePart(limitedDoc, 1);
  const urdf = exportUrdf(tLimited, partId => {
    if (partId === BASE) return baseEval.ok ? { doc: limitedDoc, bodies: baseEval.bodies, position: [0, 0, 0], rotation: [0, 0, 0] } : null;
    const inst = limitedDoc.instances!.find(i => i.id === partId)!;
    const ev = bodiesByPart.get(partId)!;
    return ev.ok ? { doc: inst.doc, bodies: ev.bodies, position: inst.position, rotation: inst.rotation } : null;
  }, 'mech_test');
  assert.ok(urdf.ok);
  // In SI URDF/MJCF, rack (prismatic m) mimicking pinion (revolute rad) has multiplier = ±10 mm/rad * 1e-3 = ±0.01 m/rad!
  const expectedSiRackMult = rackJoint.mimic!.multiplier * 1e-3;
  assert.match(urdf.urdf, new RegExp(`multiplier="${expectedSiRackMult}"`));
  const mjcf = exportMjcf(tLimited, partId => {
    if (partId === BASE) return baseEval.ok ? { doc: limitedDoc, bodies: baseEval.bodies, position: [0, 0, 0], rotation: [0, 0, 0] } : null;
    const inst = limitedDoc.instances!.find(i => i.id === partId)!;
    const ev = bodiesByPart.get(partId)!;
    return ev.ok ? { doc: inst.doc, bodies: ev.bodies, position: inst.position, rotation: inst.rotation } : null;
  }, 'mech_test');
  assert.ok(mjcf.ok);
  assert.match(mjcf.xml, new RegExp(`polycoef="0 ${expectedSiRackMult} 0 0 0"`));

  // Assembly fluent API & dispatchTool boundary checks.
  const asm = assembly('A')
    .addPart('G1', shaftPart, { at: Location.IDENTITY })
    .addPart('G2', shaftPart, { at: Location.of({ position: [50, 0, 0] }) })
    .addMate('gear', { part: 'G1', face: g1Cyl }, { part: 'G2', face: g2Cyl }, { teethA: 20, teethB: 40, driveAngle: 60 });
  near(wrap180(angleAboutAxisDeg(asm.doc.instances![1].rotation, [0, 0, 1], [0, 0, 1])), -30);

  const built = await evaluatePart(doc, 1);
  assert.ok(built.ok);
  const chatState: ChatState = { doc, bodies: built.bodies };
  const badTool = await dispatchTool(chatState, 'edit_mate', { id: addedGear.mate.id, pitchRadius: 12 }, async () => built);
  assert.ok(badTool.isError && /VALUE/.test(badTool.content));
  const goodTool = await dispatchTool(chatState, 'edit_mate', { id: addedGear.mate.id, driveAngle: 90, reverse: true }, async () => built);
  assert.ok(!goodTool.isError && goodTool.changed);
});
