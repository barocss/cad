import test from 'node:test';
import assert from 'node:assert/strict';
import { addMate, addPart, editMate, solveDoc } from '../src/assembly/edit';
import { tablesFor } from '../src/assembly/faces';
import { BASE, solveAssembly, solveMechanicalLinkDrag, type FaceTable, type Mate, type Vec3 } from '../src/assembly/mates';
import { part } from '../src/api/index';
import { emptyDoc, type PartInstance } from '../src/doc/types';
import { DEG, rotationMatrix } from '../src/engine/placement';

const TOL = 1e-6;
const near = (a: number, b: number, eps = TOL) => {
  assert.ok(Math.abs(a - b) <= eps, `expected ${a} ≈ ${b} (diff=${Math.abs(a - b)} > ${eps})`);
};
const angularNear = (a: number, b: number, eps = TOL) => {
  const w = Math.atan2(Math.sin((a - b) * DEG), Math.cos((a - b) * DEG)) / DEG;
  assert.ok(Math.abs(w) <= eps, `expected angle ${a}° ≈ ${b}° (diff=${Math.abs(w)} > ${eps})`);
};

function angleAboutZDeg(rotation: readonly number[]): number {
  const R = rotationMatrix(rotation);
  return Math.atan2(R[3], R[0]) / DEG;
}

const makeInst = (id: string, pos: Vec3 = [0, 0, 0], rot: Vec3 = [0, 0, 0], extra: Partial<PartInstance> = {}): PartInstance => ({
  id,
  name: id,
  doc: emptyDoc(),
  position: pos,
  rotation: rot,
  ...extra,
});

const SHAFT_FACE_Z: FaceTable = {
  shaft: { kind: 'cylinder', point: [0, 0, 0], axis: [0, 0, 1], radius: 8, outer: true },
  bottom: { kind: 'plane', point: [0, 0, 0], normal: [0, 0, -1], centre: [0, 0, 0] },
  top: { kind: 'plane', point: [0, 0, 10], normal: [0, 0, 1], centre: [0, 0, 10] },
};

const CARRIAGE_FACE_Z: FaceTable = {
  bore: { kind: 'cylinder', point: [0, 0, 0], axis: [0, 0, 1], radius: 8, outer: false },
  guideY: { kind: 'plane', point: [0, 0, 0], normal: [0, 1, 0], centre: [0, 0, 0] },
};

const RACK_FACE_X: FaceTable = {
  rail: { kind: 'cylinder', point: [0, 0, 0], axis: [1, 0, 0], radius: 5, outer: true },
  edgeX: { kind: 'line', point: [0, 0, 0], axis: [1, 0, 0], length: 120 },
  top: { kind: 'plane', point: [0, 0, 0], normal: [0, 0, 1], centre: [0, 0, 0] },
};

function makeStageTables(extra: Record<string, FaceTable>): (partId: string) => FaceTable {
  const baseTable: FaceTable = {
    pinMotor: { kind: 'cylinder', point: [0, 0, 0], axis: [0, 0, 1], radius: 8, outer: true },
    pinLead: { kind: 'cylinder', point: [50, 0, 0], axis: [0, 0, 1], radius: 8, outer: true },
    pinEnc: { kind: 'cylinder', point: [100, 0, 0], axis: [0, 0, 1], radius: 8, outer: true },
    nutFixed: { kind: 'cylinder', point: [0, 0, 0], axis: [0, 0, 1], radius: 8, outer: false },
    planeZ10: { kind: 'plane', point: [0, 0, 10], normal: [0, 0, 1], centre: [0, 0, 10] },
    planeY0: { kind: 'plane', point: [0, 0, 0], normal: [0, -1, 0], centre: [0, 0, 0] },
    railX: { kind: 'cylinder', point: [0, 40, 10], axis: [1, 0, 0], radius: 5, outer: true },
  };
  return (partId: string) => (partId === BASE ? baseTable : extra[partId]);
}

test('Passive screw without explicit mate.home preserves initial axial offset under multi-turn gear drive and addMate on pre-driven shaft', () => {
  const motor = makeInst('motor', [0, 0, 10]);
  const lead = makeInst('lead', [50, 0, 10]);
  const nut = makeInst('nut', [50, 0, 35]); // 25 mm above lead origin Z = 10
  const tables = makeStageTables({ motor: SHAFT_FACE_Z, lead: SHAFT_FACE_Z, nut: CARRIAGE_FACE_Z });

  // Omitted `home` on passive screw: motor +720° with 1:1 external gear -> lead turns -720° (-2 rev).
  // Relative twist (nut - lead) = +2 rev -> +10 mm axial advance from Z = 35 to Z = 45 (NOT collapsed to Z = 20!).
  const mates: Mate[] = [
    { id: 'cm', kind: 'concentric', a: { part: BASE, face: 'pinMotor' }, b: { part: 'motor', face: 'shaft' }, flip: false },
    { id: 'pm', kind: 'coincident', a: { part: BASE, face: 'planeZ10' }, b: { part: 'motor', face: 'bottom' } },
    { id: 'cl', kind: 'concentric', a: { part: BASE, face: 'pinLead' }, b: { part: 'lead', face: 'shaft' }, flip: false },
    { id: 'pl', kind: 'coincident', a: { part: BASE, face: 'planeZ10' }, b: { part: 'lead', face: 'bottom' } },
    { id: 'anti', kind: 'coincident', a: { part: BASE, face: 'planeY0' }, b: { part: 'nut', face: 'guideY' }, flip: false },
    { id: 'g_ml', kind: 'gear', a: { part: 'motor', face: 'shaft' }, b: { part: 'lead', face: 'shaft' }, ratio: 1, reverse: false, driveAngle: 720 },
    { id: 's_ln', kind: 'screw', a: { part: 'lead', face: 'shaft' }, b: { part: 'nut', face: 'bore' }, pitchMmPerRev: 5, hand: 'right', flip: false },
  ];
  const r = solveAssembly([motor, lead, nut], mates, tables);
  assert.deepEqual(r.problems, []);
  near(r.instances.find(i => i.id === 'nut')!.position[2], 45);
  angularNear(angleAboutZDeg(r.instances.find(i => i.id === 'nut')!.rotation), 0);

  // Real B-rep `addMate`: adding a screw mate onto an already-driven multi-turn gear shaft (+720°) captures unwrapped home without axial jump!
  const basePlate = part('basePlate')
    .box({ w: 140, d: 60, h: 10, x: -20, y: -30, z: 0 })
    .cylinder({ r: 6, h: 15, x: 0, y: 0, z: 0 })
    .cylinder({ r: 6, h: 15, x: 50, y: 0, z: 0 });
  const cylPart = part('cyl').cylinder({ r: 10, h: 12 });
  const nutBlock = part('nutBlock').box({ w: 24, d: 24, h: 12, x: -12, y: -12, z: 0 }).cylinder({ r: 6, h: 12 });

  let doc = basePlate.doc;
  const pMotor = addPart(doc, { name: 'Motor', doc: cylPart.doc, position: [0, 0, 10] }); doc = pMotor.doc;
  const pLead = addPart(doc, { name: 'Lead', doc: cylPart.doc, position: [50, 0, 10] }); doc = pLead.doc;
  const pNut = addPart(doc, { name: 'Nut', doc: nutBlock.doc, position: [50, 0, 35] }); doc = pNut.doc;

  const bFaces = Object.entries(tablesFor(doc)(BASE)!);
  const mFaces = Object.entries(tablesFor(doc)(pMotor.id)!);
  const lFaces = Object.entries(tablesFor(doc)(pLead.id)!);
  const nFaces = Object.entries(tablesFor(doc)(pNut.id)!);

  const bCyl0 = bFaces.find(([, f]) => f.kind === 'cylinder' && Math.abs(f.point[0]) < 1)![0];
  const bCyl50 = bFaces.find(([, f]) => f.kind === 'cylinder' && Math.abs(f.point[0] - 50) < 1)![0];
  const bTop = bFaces.find(([, f]) => f.kind === 'plane' && f.normal[2] > 0.9 && Math.abs(f.point[2] - 10) < 0.1)![0];
  const mCyl = mFaces.find(([, f]) => f.kind === 'cylinder')![0];
  const mBot = mFaces.find(([, f]) => f.kind === 'plane' && f.normal[2] < -0.9)![0];
  const lCyl = lFaces.find(([, f]) => f.kind === 'cylinder')![0];
  const lBot = lFaces.find(([, f]) => f.kind === 'plane' && f.normal[2] < -0.9)![0];
  const nCyl = nFaces.find(([, f]) => f.kind === 'cylinder')![0];
  const nSideY = nFaces.find(([, f]) => f.kind === 'plane' && f.normal[1] < -0.9)![0];

  doc = addMate(doc, { kind: 'concentric', a: { part: BASE, face: bCyl0 }, b: { part: pMotor.id, face: mCyl } }).doc;
  doc = addMate(doc, { kind: 'coincident', a: { part: BASE, face: bTop }, b: { part: pMotor.id, face: mBot } }).doc;
  doc = addMate(doc, { kind: 'concentric', a: { part: BASE, face: bCyl50 }, b: { part: pLead.id, face: lCyl } }).doc;
  doc = addMate(doc, { kind: 'coincident', a: { part: BASE, face: bTop }, b: { part: pLead.id, face: lBot } }).doc;
  doc = addMate(doc, { kind: 'distance', a: { part: BASE, face: 'origin:xz' }, b: { part: pNut.id, face: nSideY }, distance: -12, flip: true }).doc;

  // Drive gear by 720° BEFORE adding the screw mate!
  const gMate = addMate(doc, { kind: 'gear', a: { part: pMotor.id, face: mCyl }, b: { part: pLead.id, face: lCyl }, teethA: 20, teethB: 20, driveAngle: 720 });
  doc = gMate.doc;
  const sMate = addMate(doc, { kind: 'screw', a: { part: pLead.id, face: lCyl }, b: { part: pNut.id, face: nCyl }, pitchMmPerRev: 5, hand: 'right' });
  assert.deepEqual(sMate.problems, []);
  // Nut stays right at Z = 35 when mated onto already-driven shaft, and moves +5 mm when gear advances from 720° -> 1080°!
  near(sMate.doc.instances!.find(i => i.id === pNut.id)!.position[2], 35);
  const lCylSignZ = Math.sign((lFaces.find(([k]) => k === lCyl)![1] as { axis: Vec3 }).axis[2]);
  const mCylSignZ = Math.sign((mFaces.find(([k]) => k === mCyl)![1] as { axis: Vec3 }).axis[2]);
  const edited1080 = editMate(sMate.doc, { id: gMate.mate.id, driveAngle: 1080 });
  assert.deepEqual(edited1080.problems, []);
  near(edited1080.doc.instances!.find(i => i.id === pNut.id)!.position[2], 35 + mCylSignZ * lCylSignZ * 5);
  const reSolved = solveDoc(edited1080.doc);
  near(reSolved.doc.instances!.find(i => i.id === pNut.id)!.position[2], 35 + mCylSignZ * lCylSignZ * 5);
});

test('Anti-rotation guided ball-screw stage: direct screw driveAngle/driveDistance, axial drag, rigid pulley & encoder gear back-drive', () => {
  const lead = makeInst('lead', [50, 0, 10]);
  const pulley = makeInst('pulley', [50, 0, 20]);
  const encoder = makeInst('encoder', [100, 0, 10]);
  const nut = makeInst('nut', [50, 0, 25]);
  const tables = makeStageTables({
    lead: SHAFT_FACE_Z,
    pulley: SHAFT_FACE_Z,
    encoder: SHAFT_FACE_Z,
    nut: CARRIAGE_FACE_Z,
  });

  const baseMates: Mate[] = [
    { id: 'cl', kind: 'concentric', a: { part: BASE, face: 'pinLead' }, b: { part: 'lead', face: 'shaft' }, flip: false },
    { id: 'pl', kind: 'coincident', a: { part: BASE, face: 'planeZ10' }, b: { part: 'lead', face: 'bottom' } },
    { id: 'fp', kind: 'fastened', a: { part: 'lead', face: 'top' }, b: { part: 'pulley', face: 'bottom' } },
    { id: 'ce', kind: 'concentric', a: { part: BASE, face: 'pinEnc' }, b: { part: 'encoder', face: 'shaft' }, flip: false },
    { id: 'pe', kind: 'coincident', a: { part: BASE, face: 'planeZ10' }, b: { part: 'encoder', face: 'bottom' } },
    { id: 'anti', kind: 'coincident', a: { part: BASE, face: 'planeY0' }, b: { part: 'nut', face: 'guideY' }, flip: false },
    { id: 'g_le', kind: 'gear', a: { part: 'lead', face: 'shaft' }, b: { part: 'encoder', face: 'shaft' }, ratio: 1 / 3, reverse: false, home: { a: 0, b: 0 } },
  ];

  // 1) Direct driveAngle = 90° on screw (nut locked at 0°): lead & fastened pulley back-rotate -90°, nut translates +1.25 mm, 1:3 encoder turns +30°!
  const screw90: Mate = {
    id: 's_ball',
    kind: 'screw',
    a: { part: 'lead', face: 'shaft' },
    b: { part: 'nut', face: 'bore' },
    pitchMmPerRev: 5,
    hand: 'right',
    flip: false,
    driveAngle: 90,
    home: { a: 0, b: 15 }, // Z = 10 + 15 = 25
  };
  const r90 = solveAssembly([lead, pulley, encoder, nut], [...baseMates, screw90], tables);
  assert.deepEqual(r90.problems, []);
  angularNear(angleAboutZDeg(r90.instances.find(i => i.id === 'nut')!.rotation), 0);
  near(r90.instances.find(i => i.id === 'nut')!.position[2], 26.25);
  angularNear(angleAboutZDeg(r90.instances.find(i => i.id === 'lead')!.rotation), -90);
  angularNear(angleAboutZDeg(r90.instances.find(i => i.id === 'pulley')!.rotation), -90);
  angularNear(angleAboutZDeg(r90.instances.find(i => i.id === 'encoder')!.rotation), 30);

  // 2) Multi-turn driveDistance = 12.5 mm (2.5 rev = +900°): lead turns -900° (wrapped 180°), 1:3 encoder turns +300° (wrapped -60°, NOT -60° vs +60° modulo error)!
  const screwDist: Mate = { ...screw90, driveAngle: undefined, driveDistance: 12.5 };
  const rDist = solveAssembly([lead, pulley, encoder, nut], [...baseMates, screwDist], tables);
  assert.deepEqual(rDist.problems, []);
  near(rDist.instances.find(i => i.id === 'nut')!.position[2], 37.5);
  angularNear(angleAboutZDeg(rDist.instances.find(i => i.id === 'lead')!.rotation), 180);
  angularNear(angleAboutZDeg(rDist.instances.find(i => i.id === 'pulley')!.rotation), 180);
  angularNear(angleAboutZDeg(rDist.instances.find(i => i.id === 'encoder')!.rotation), -60); // +300° ≡ -60° (whereas wrapped -180° * -1/3 = +60°!)

  // 3) Interactive axial gizmo drag on anti-rotation carriage (`solveMechanicalLinkDrag`): dragging nut +6.25 mm (+450°) updates driveDistance to 18.75 mm!
  const dragRes = solveMechanicalLinkDrag({
    instances: rDist.instances,
    mates: [...baseMates, screwDist],
    draggedId: 'nut',
    candidatePose: { position: [50, 0, 43.75], rotation: [0, 0, 0] },
    tables,
  });
  assert.ok(dragRes && dragRes.problems.length === 0);
  near(dragRes.mates.find(m => m.id === 's_ball')!.driveDistance!, 18.75);
  near(dragRes.instances.find(i => i.id === 'nut')!.position[2], 43.75);
  angularNear(angleAboutZDeg(dragRes.instances.find(i => i.id === 'lead')!.rotation), 90); // -1350° ≡ +90°
  angularNear(angleAboutZDeg(dragRes.instances.find(i => i.id === 'encoder')!.rotation), 90); // +450° ≡ +90°

  // 4) When BOTH `a` (BASE) and `b` (anti-rotation nut) are rotationally locked, screw drive is properly refused!
  const lockedBoth = solveAssembly([nut], [
    { id: 'anti', kind: 'coincident', a: { part: BASE, face: 'planeY0' }, b: { part: 'nut', face: 'guideY' }, flip: false },
    { id: 's_locked', kind: 'screw', a: { part: BASE, face: 'nutFixed' }, b: { part: 'nut', face: 'bore' }, pitchMmPerRev: 5, driveAngle: 45, home: { a: 0, b: 25 } },
  ], tables);
  assert.ok(lockedBoth.problems.some(p => p.mate === 's_locked' && /locked/i.test(p.reason)));
});

test('Bidirectional multi-turn screw -> gear -> rack-pinion & screw 1 -> gear -> screw 2 unwrapped propagation + conflict detection', () => {
  const bolt1 = makeInst('bolt1', [0, 0, 10]);
  const pinion2 = makeInst('pinion2', [50, 0, 10]);
  const rack = makeInst('rack', [20, 40, 10]);
  const nut2 = makeInst('nut2', [50, 0, 30]);
  const tables = makeStageTables({
    bolt1: SHAFT_FACE_Z,
    pinion2: SHAFT_FACE_Z,
    rack: RACK_FACE_X,
    nut2: CARRIAGE_FACE_Z,
  });

  // bolt1 driven by +6.25 mm on right-hand pitch 5 mm/rev -> +1.25 rev = +450° unwrapped (wrapped +90°).
  // Coupled 1:3 external gear (`g12`) must turn `pinion2` by -(1/3)*450° = -150° (NOT -(1/3)*90° = -30°!).
  // `pinion2` drives `rack` (`pitchRadius = 12 mm`) by 12 * (-150° in rad) = -10π mm,
  // AND drives passive left-hand `screw2` (`pitch = 6 mm/rev`, `nut2` anti-rotation locked):
  // relative twist (nut2 - pinion2) = +150° = +5/12 rev; left-hand lead => Δz = -(5/12)*6 = -2.5 mm -> Z = 27.5 mm!
  const mates: Mate[] = [
    { id: 's1', kind: 'screw', a: { part: BASE, face: 'nutFixed' }, b: { part: 'bolt1', face: 'shaft' }, pitchMmPerRev: 5, hand: 'right', flip: false, driveDistance: 6.25, home: { a: 0, b: 10 } },
    { id: 'cp2', kind: 'concentric', a: { part: BASE, face: 'pinLead' }, b: { part: 'pinion2', face: 'shaft' }, flip: false },
    { id: 'pp2', kind: 'coincident', a: { part: BASE, face: 'planeZ10' }, b: { part: 'pinion2', face: 'bottom' } },
    { id: 'cr', kind: 'concentric', a: { part: BASE, face: 'railX' }, b: { part: 'rack', face: 'rail' }, flip: false },
    { id: 'pr', kind: 'coincident', a: { part: BASE, face: 'planeZ10' }, b: { part: 'rack', face: 'top' } },
    { id: 'anti2', kind: 'coincident', a: { part: BASE, face: 'planeY0' }, b: { part: 'nut2', face: 'guideY' }, flip: false },
    { id: 'g12', kind: 'gear', a: { part: 'bolt1', face: 'shaft' }, b: { part: 'pinion2', face: 'shaft' }, ratio: 1 / 3, reverse: false, home: { a: 0, b: 0 } },
    { id: 'rp2', kind: 'rack-pinion', a: { part: 'pinion2', face: 'shaft' }, b: { part: 'rack', face: 'edgeX' }, pitchRadius: 12, reverse: false, home: { a: 0, b: 20 } },
    { id: 's2', kind: 'screw', a: { part: 'pinion2', face: 'shaft' }, b: { part: 'nut2', face: 'bore' }, pitchMmPerRev: 6, hand: 'left', flip: false, home: { a: 0, b: 20 } },
  ];

  const r = solveAssembly([bolt1, pinion2, rack, nut2], mates, tables);
  assert.deepEqual(r.problems, []);
  near(r.instances.find(i => i.id === 'bolt1')!.position[2], 16.25);
  angularNear(angleAboutZDeg(r.instances.find(i => i.id === 'bolt1')!.rotation), 90);
  angularNear(angleAboutZDeg(r.instances.find(i => i.id === 'pinion2')!.rotation), -150);
  near(r.instances.find(i => i.id === 'rack')!.position[0], 20 - 12 * (150 * DEG));
  near(r.instances.find(i => i.id === 'nut2')!.position[2], 27.5);

  // Conflicting explicit drive on both s1 (+450°) and g12 (e.g. driveAngle: 180° != 450°) is flagged as conflict!
  const conflictMates = mates.map(m => (m.id === 'g12' ? { ...m, driveAngle: 180 } : m));
  const rConflict = solveAssembly([bolt1, pinion2, rack, nut2], conflictMates, tables);
  assert.ok(rConflict.problems.some(p => p.mate === 's1' && /disagrees/i.test(p.reason)));
});
