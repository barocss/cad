import test from 'node:test';
import assert from 'node:assert/strict';
import { assembly, Location, part } from '../src/api';
import { addMate, addPart } from '../src/assembly/edit';
import { tableOf } from '../src/assembly/faces';
import { bodyDocOf, instanceJointsOf, setInstanceRigidity } from '../src/assembly/flexible';
import { evaluateDocHingeCableRoute, setDocHingePoseAngle } from '../src/assembly/hingeCable';
import { addInstanceMirror } from '../src/assembly/patterns';
import { computeAssemblyPhysicalReport } from '../src/assembly/physicalProperties';
import { emptyDoc, withNode, type BodyRef, type ModelNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, placeBody } from '../src/engine/evaluate';
import { rotationMatrix } from '../src/engine/placement';

const solid = (node: number): BodyRef => ({ node, side: 'solid' });

function assertNear(actual: number, expected: number, tol: number, label = ''): void {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${label ? `${label}: ` : ''}expected ${expected}, got ${actual} (|diff|=${Math.abs(actual - expected)} > ${tol})`,
  );
}

test('3A: flexible sub-assembly solves slot mates along finite straight/arc slots and escapes collinear 2R dead-center singularities', () => {
  // 1. 1R flexible arm (radius R = 100 mm about (0, 0)) mated into a straight slot [40, 60] -> [95, 60] on parent base:
  // Exact geometric intersection on circle x^2 + y^2 = 100^2 with y = 60 is (x, y) = (80, 60) -> theta = atan2(60, 80) = 36.8698976 deg!
  const armBase = part('arm_base')
    .box({ w: 20, d: 20, h: 8, x: -10, y: -10, z: 0 })
    .hole(b => b.faces().facing('+z').largest(), { d: 8, x: 0, y: 0 });
  const armLink = part('arm_link')
    .box({ w: 120, d: 14, h: 6, x: -10, y: -7, z: 0 })
    .hole(b => b.faces().facing('+z').largest(), { d: 8, x: 0, y: 0 })
    .union(p => p.cylinder({ r: 3.5, h: 10, x: 100, y: 0, z: 6 }));

  const flex1RSub = assembly('flex_1r_sub', armBase)
    .addPart('link1', armLink, { at: Location.at([0, 0, 8]) })
    .addMate(
      'concentric',
      { part: 'base', face: b => b.faces().curved().largest() },
      { part: 'link1', face: b => b.faces().curved().nearestTo([0, 0, 3]) },
    )
    .addMate(
      'coincident',
      { part: 'base', face: b => b.faces().facing('+z').largest() },
      { part: 'link1', face: b => b.faces().facing('-z').largest() },
    );
  assert.deepEqual(flex1RSub.problems(), []);

  // Parent plate with a sketch straight slot from [40, 60] to [95, 60], radius 4 mm, at z = 14 mm
  let parentSlotDoc = emptyDoc();
  parentSlotDoc = withNode(parentSlotDoc, { kind: 'sketch', profile: 'rectangle', min: [-30, -30], max: [140, 100] });
  parentSlotDoc = withNode(parentSlotDoc, { kind: 'extrude', sketch: 0, height: 14 });
  parentSlotDoc = withNode(parentSlotDoc, {
    kind: 'sketch',
    profile: 'loop',
    plane: { origin: [0, 0, 14], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    slot: { a: [40, 60], b: [95, 60], r: 4 },
    segments: [
      { kind: 'line', start: [40, 56] },
      { kind: 'arc', start: [95, 56], center: [95, 60], direction: 'ccw' },
      { kind: 'line', start: [95, 64] },
      { kind: 'arc', start: [40, 64], center: [40, 60], direction: 'ccw' },
    ],
  } as ModelNode);
  const parentTable = tableOf(parentSlotDoc);
  const slotKey = Object.keys(parentTable).find(k => parentTable[k].kind === 'slot')!;
  assert.ok(slotKey, 'expected straight slot entry in parent face table');

  const linkTable = tableOf(armLink.doc);
  const tipPinFace = Object.keys(linkTable).find(k => {
    const f = linkTable[k];
    return f.kind === 'cylinder' && f.outer && Math.hypot(f.point[0] - 100, f.point[1]) < 1e-3;
  })!;
  assert.ok(tipPinFace, 'expected outer tip pin cylinder face on link1');

  const added1R = addPart(parentSlotDoc, {
    name: 'Flex1R',
    doc: flex1RSub.doc,
    position: [0, 0, 0],
    grounded: true,
  });
  let doc1R = setInstanceRigidity(added1R.doc, { part: added1R.id, rigidity: 'flexible' }).doc;
  const linkChildId = flex1RSub.idOf('link1');
  const slotMateRes = addMate(doc1R, {
    kind: 'slot',
    a: { part: 'base', face: slotKey },
    b: { part: `${added1R.id}/${linkChildId}`, face: tipPinFace },
  });
  assert.deepEqual(slotMateRes.problems, [], `expected 0 problems on flexible slot mate, got ${JSON.stringify(slotMateRes.problems)}`);
  doc1R = slotMateRes.doc;
  const jInfo1R = instanceJointsOf(doc1R, added1R.id);
  assert.equal(jInfo1R.joints.length, 1);
  const wantDeg = (Math.atan2(60, 80) * 180) / Math.PI;
  assertNear(jInfo1R.joints[0].value, wantDeg, 1e-3, '1R flexible slot intersection angle (deg)');

  // 2. Limited [-170 deg, +170 deg] 2R flexible arm starting from collinear q = [0, 0] (+110, 0) mated to rear pin (-60, 0):
  // Gradient J^T r is identically 0 at q = [0, 0]; multi-DOF escape seeds must converge cleanly inside [-170, +170] deg!
  const make2RLink = (name: string, L: number, withTipPin: boolean) => {
    let p = part(name)
      .box({ w: L + 16, d: 14, h: 6, x: -8, y: -7, z: 0 })
      .hole(b => b.faces().facing('+z').largest(), { d: 8, x: 0, y: 0 });
    p = withTipPin
      ? p.union(x => x.cylinder({ r: 3.5, h: 8, x: L, y: 0, z: 6 }))
      : p.hole(b => b.faces().facing('+z').largest(), { d: 8, x: L, y: 0 });
    return p;
  };
  const L1 = 55, L2 = 55;
  const seg1 = make2RLink('seg1', L1, false);
  const seg2 = make2RLink('seg2', L2, true);
  const sub2R = assembly('flex_2r_sub', armBase)
    .addPart('seg1', seg1, { at: Location.at([0, 0, 8]) })
    .addMate(
      'concentric',
      { part: 'base', face: b => b.faces().curved().largest() },
      { part: 'seg1', face: b => b.faces().curved().nearestTo([0, 0, 3]) },
    )
    .addMate(
      'coincident',
      { part: 'base', face: b => b.faces().facing('+z').largest() },
      { part: 'seg1', face: b => b.faces().facing('-z').largest() },
    )
    .addPart('seg2', seg2, { at: Location.at([L1, 0, 14]) })
    .addMate(
      'concentric',
      { part: 'seg1', face: b => b.faces().curved().nearestTo([L1, 0, 3]) },
      { part: 'seg2', face: b => b.faces().curved().nearestTo([0, 0, 3]) },
    )
    .addMate(
      'coincident',
      { part: 'seg1', face: b => b.faces().facing('+z').largest() },
      { part: 'seg2', face: b => b.faces().facing('-z').largest() },
    );
  const s1Id = sub2R.idOf('seg1'), s2Id = sub2R.idOf('seg2');
  const sub2RLimited = sub2R.robot().setJoints({
    joints: {
      [`base~${s1Id}`]: { lower: -170, upper: 170 },
      [`${s1Id}~${s2Id}`]: { lower: -170, upper: 170 },
    },
  }).doc;

  const rearTargetBase = part('rear_base')
    .box({ w: 200, d: 140, h: 8, x: -100, y: -70, z: -8 })
    .hole(b => b.faces().facing('+z').largest(), { d: 8, x: -60, y: 0 });
  const rearHoleFace = Object.keys(tableOf(rearTargetBase.doc)).find(k => {
    const f = tableOf(rearTargetBase.doc)[k];
    return f.kind === 'cylinder' && Math.hypot(f.point[0] + 60, f.point[1]) < 1e-3;
  })!;
  const seg2TipFace = Object.keys(tableOf(seg2.doc)).find(k => {
    const f = tableOf(seg2.doc)[k];
    return f.kind === 'cylinder' && f.outer && Math.hypot(f.point[0] - L2, f.point[1]) < 1e-3;
  })!;

  const added2R = addPart(rearTargetBase.doc, {
    name: 'Flex2R',
    doc: sub2RLimited,
    position: [0, 0, 0],
    grounded: true,
  });
  const doc2R = setInstanceRigidity(added2R.doc, { part: added2R.id, rigidity: 'flexible' }).doc;
  const rearMate = addMate(doc2R, {
    kind: 'concentric',
    a: { part: 'base', face: rearHoleFace },
    b: { part: `${added2R.id}/${s2Id}`, face: seg2TipFace },
  });
  assert.deepEqual(rearMate.problems, [], `expected 0 problems escaping collinear dead-center, got ${JSON.stringify(rearMate.problems)}`);
  const posedSub2R = bodyDocOf(rearMate.doc.instances!.find(i => i.id === added2R.id)!);
  const seg2Inst = posedSub2R.instances!.find(i => i.id === s2Id)!;
  const R2 = rotationMatrix(seg2Inst.rotation);
  const tipWorldX = R2[0] * L2 + seg2Inst.position[0];
  const tipWorldY = R2[3] * L2 + seg2Inst.position[1];
  assertNear(tipWorldX, -60, 1e-4, '2R flexible tip world X reaches rear pin (-60, 0)');
  assertNear(tipWorldY, 0, 1e-4, '2R flexible tip world Y reaches rear pin (-60, 0)');
});

test('3B: addInstanceMirror places unhanded off-origin/rotated parts at exact Householder world centers and reflects handed physicalOverride CoM & inertia tensor', () => {
  // 1. Unhanded mirror of off-origin box [0..40, 0..20, 0..10] at [100, 0, 0] (and rotated +90 deg Z) across YZ plane (x = 0)
  let boxDoc = emptyDoc();
  boxDoc = withNode(boxDoc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 20] });
  boxDoc = withNode(boxDoc, { kind: 'extrude', sketch: 0, height: 10 });
  boxDoc = { ...boxDoc, bodies: { b1: { material: 'al6061' } } };

  // 1a. Unrotated seed: world center [120, 10, 5] -> unhanded YZ mirror must land at [-120, 10, 5] (NOT [-80, 10, 5]!)
  const seedAsm1 = addPart(emptyDoc(), {
    name: 'OffOriginBox',
    doc: boxDoc,
    position: [100, 0, 0],
    rotation: [0, 0, 0],
    grounded: true,
  }).doc;
  const mir1 = addInstanceMirror(seedAsm1, { seed: 'p1', plane: 'yz', handed: false });
  const copy1 = mir1.doc.instances!.find(i => i.id === mir1.copyId)!;
  const ev1 = evaluateDoc(copy1.doc, 0);
  assert.equal(ev1.ok, true);
  if (!ev1.ok) return;
  const placed1 = placeBody(ev1.bodies[0], rotationMatrix(copy1.rotation), copy1.position);
  assert.ok(placed1.centroid);
  assertNear(placed1.centroid[0], -120, 1e-6, 'unhanded off-origin YZ mirror world centroid X');
  assertNear(placed1.centroid[1], 10, 1e-6, 'unhanded off-origin YZ mirror world centroid Y');
  assertNear(placed1.centroid[2], 5, 1e-6, 'unhanded off-origin YZ mirror world centroid Z');

  // 1b. Rotated (+90 deg Z) seed at [100, 0, 0]: seed world center is [90, 20, 5] -> unhanded YZ mirror must land at [-90, 20, 5]!
  const seedAsmRot = addPart(emptyDoc(), {
    name: 'RotatedOffOriginBox',
    doc: boxDoc,
    position: [100, 0, 0],
    rotation: [0, 0, 90],
    grounded: true,
  }).doc;
  const mirRot = addInstanceMirror(seedAsmRot, { seed: 'p1', plane: 'yz', handed: false });
  const copyRot = mirRot.doc.instances!.find(i => i.id === mirRot.copyId)!;
  const placedRot = placeBody(ev1.bodies[0], rotationMatrix(copyRot.rotation), copyRot.position);
  assert.ok(placedRot.centroid);
  assertNear(placedRot.centroid[0], -90, 1e-6, 'rotated unhanded off-origin YZ mirror world centroid X');
  assertNear(placedRot.centroid[1], 20, 1e-6, 'rotated unhanded off-origin YZ mirror world centroid Y');
  assertNear(placedRot.centroid[2], 5, 1e-6, 'rotated unhanded off-origin YZ mirror world centroid Z');

  // 2. Handed mirror of a COTS actuator with asymmetric physicalOverride (CoM = [35, 12, 5] mm + off-diagonal products Ixy, Ixz, Iyz)
  // Seed at [50, 0, 0], rotation [0, 0, 0] -> world CoM = [85, 12, 5].
  // Across YZ (x = 0) with handed: true, mirrored world CoM MUST be [-85, 12, 5] so combined pair CoM X = 0.0000 mm,
  // and combined assembly inertia tensor must have zero X-Y and X-Z cross-products by YZ mirror symmetry!
  const cotsSeedDoc: StudioDoc = {
    ...emptyDoc(),
    instances: [
      {
        id: 'p1',
        name: 'RightActuator',
        doc: boxDoc,
        position: [50, 0, 0],
        rotation: [0, 0, 0],
        grounded: true,
        physicalOverride: {
          massKg: 2.5,
          centerOfMassLocal: [35, 12, 5],
          inertiaTensorLocal: [0.04, 0.05, 0.06, 0.008, -0.005, 0.003],
          provenance: 'vendor_datasheet',
          sourceNote: 'Right-hand servo datasheet',
        },
      },
    ],
  };
  const handedMir = addInstanceMirror(cotsSeedDoc, { seed: 'p1', plane: 'yz', handed: true });
  const handedCopy = handedMir.doc.instances!.find(i => i.id === handedMir.copyId)!;
  assert.deepEqual(handedCopy.physicalOverride?.centerOfMassLocal, [-35, 12, 5]);
  assert.deepEqual(handedCopy.physicalOverride?.inertiaTensorLocal, [0.04, 0.05, 0.06, -0.008, 0.005, 0.003]);

  const physReport = computeAssemblyPhysicalReport(handedMir.doc, []);
  assert.equal(physReport.missing.length, 0);
  assertNear(physReport.totalMassKg, 5.0, 1e-9, 'mirrored COTS pair total mass');
  assertNear(physReport.centerOfMassMm[0], 0, 1e-9, 'YZ-symmetric handed COTS pair combined world CoM X');
  assertNear(physReport.centerOfMassMm[1], 12, 1e-9, 'YZ-symmetric handed COTS pair combined world CoM Y');
  assertNear(physReport.centerOfMassMm[2], 5, 1e-9, 'YZ-symmetric handed COTS pair combined world CoM Z');
  // By exact YZ mirror symmetry of the pair about X = 0, world Ixy (index 1) and Ixz (index 2) about pair CoM must vanish!
  assertNear(physReport.inertiaWorldKgM2[1], 0, 1e-12, 'YZ-symmetric pair world Ixy vanishes');
  assertNear(physReport.inertiaWorldKgM2[2], 0, 1e-12, 'YZ-symmetric pair world Ixz vanishes');

  // Also verify PrincipalInertiaSpec ({ moments, axes }) stays right-handed (det = +1) and symmetric under handed mirror
  const c30 = Math.cos(Math.PI / 6), s30 = Math.sin(Math.PI / 6);
  const principalSeedDoc: StudioDoc = {
    ...emptyDoc(),
    instances: [
      {
        id: 'p1',
        name: 'PrincipalServo',
        doc: boxDoc,
        position: [40, 0, 0],
        rotation: [0, 0, 0],
        grounded: true,
        physicalOverride: {
          massKg: 1.8,
          centerOfMassLocal: [15, -6, 4],
          inertiaTensorLocal: {
            moments: [0.02, 0.03, 0.04],
            axes: [c30, -s30, 0, s30, c30, 0, 0, 0, 1],
          },
          provenance: 'measured',
        },
      },
    ],
  };
  const principalMir = addInstanceMirror(principalSeedDoc, { seed: 'p1', plane: 'yz', handed: true });
  const principalReport = computeAssemblyPhysicalReport(principalMir.doc, []);
  assert.equal(principalReport.missing.length, 0);
  assertNear(principalReport.centerOfMassMm[0], 0, 1e-9, 'principal-axes handed pair world CoM X');
  assertNear(principalReport.inertiaWorldKgM2[1], 0, 1e-12, 'principal-axes handed pair world Ixy vanishes');
  assertNear(principalReport.inertiaWorldKgM2[2], 0, 1e-12, 'principal-axes handed pair world Ixz vanishes');
});

test('3C: evaluateDocHingeCableRoute transforms rotated and multi-body obstacle world bounds, and setDocHingePoseAngle orbits offset hinge frames', () => {
  const makeBox = (min: [number, number], max: [number, number], h: number): StudioDoc => {
    let d = emptyDoc();
    d = withNode(d, { kind: 'sketch', profile: 'rectangle', min, max });
    d = withNode(d, { kind: 'extrude', sketch: 0, height: h });
    return d;
  };

  // Multi-body obstacle doc: body 0 is far away at Y = +40..+45, while body 1 is a 60 x 4 x 6 mm bar along +X ([0..60, -2..2, 0..6]).
  // When the instance is placed at [20, -30, -3] and rotated +90 deg about +Z:
  // - Unrotated local bounds of body 1 would sit at X in [20, 80], Y in [-32, -28] (completely missing the Y = 0 cable path!).
  // - True +90 deg Z world bounds of body 1 span X in [18, 22], Y in [-30, +30], Z in [-3, +3] — slicing right across the Y = 0 cable at 0 deg!
  let multiBodyStiffener = emptyDoc();
  multiBodyStiffener = withNode(multiBodyStiffener, { kind: 'sketch', profile: 'rectangle', min: [0, 40], max: [5, 45] });
  multiBodyStiffener = withNode(multiBodyStiffener, { kind: 'extrude', sketch: 0, height: 6 });
  multiBodyStiffener = withNode(multiBodyStiffener, { kind: 'sketch', profile: 'rectangle', min: [0, -2], max: [60, 2] });
  multiBodyStiffener = withNode(multiBodyStiffener, { kind: 'extrude', sketch: 2, height: 6 });
  multiBodyStiffener = {
    ...multiBodyStiffener,
    outputs: {
      safeLug: solid(1),
      blockingRib: solid(3),
    },
  };

  const enclosureDoc: StudioDoc = {
    ...emptyDoc(),
    parameters: {
      hingeCableCutLengthMM: 32,
      hingeCableRadiusMM: 1,
      hingeCableMinClearanceMM: 0.5,
      hingeCableMinDeg: -90,
      hingeCableMaxDeg: 90,
      hingeCableSampleCount: 19,
      hingeFixedAnchorX: 30,
      hingeFixedAnchorY: 0,
      hingeFixedAnchorZ: 0,
      hingeMovingAnchorX: 10,
      hingeMovingAnchorY: 0,
      hingeMovingAnchorZ: 0,
      hingeActivePoseDeg: 0,
    },
    instances: [
      {
        id: 'housing',
        name: 'Housing',
        position: [24, -15, -4],
        rotation: [0, 0, 0],
        doc: makeBox([0, 0], [32, 30], 8),
      },
      {
        id: 'lid',
        name: 'Lid',
        position: [0, 0, -3],
        rotation: [0, 0, 0],
        doc: makeBox([-14, -4], [12, 4], 6),
      },
      {
        id: 'rotated_stiffener',
        name: 'Rotated Multi-Body Stiffener',
        position: [20, -30, -3],
        rotation: [0, 0, 90],
        doc: multiBodyStiffener,
      },
    ],
  };

  const reportRot = evaluateDocHingeCableRoute(enclosureDoc);
  assert.ok(reportRot);
  assert.equal(reportRot.qualified, false, '90-deg Z-rotated second body across Y = 0 cable path must fail qualification');
  assert.equal(reportRot.limitingWitness?.occurrenceId, 'rotated_stiffener');

  // Compare against an unrotated equivalent single-body obstacle occupying the exact same world box [18..22, -30..30, -3..3]:
  const unrotatedEquivDoc: StudioDoc = {
    ...enclosureDoc,
    instances: [
      enclosureDoc.instances![0],
      enclosureDoc.instances![1],
      {
        id: 'rotated_stiffener',
        name: 'Rotated Multi-Body Stiffener',
        position: [18, -30, -3],
        rotation: [0, 0, 0],
        doc: makeBox([0, 0], [4, 60], 6),
      },
    ],
  };
  const reportEq = evaluateDocHingeCableRoute(unrotatedEquivDoc);
  assert.ok(reportEq);
  assert.equal(reportRot.qualified, reportEq.qualified);
  assert.equal(reportRot.limitingAngleDeg, reportEq.limitingAngleDeg);
  assert.deepEqual(
    reportRot.poses.map(pose => pose.pass),
    reportEq.poses.map(pose => pose.pass),
    'rotated multi-body stiffener per-pose pass/fail matches unrotated equivalent world box',
  );
  assertNear(reportRot.minUnusedLengthMM, reportEq.minUnusedLengthMM, 1e-6, 'rotated vs unrotated minUnusedLengthMM');

  // Off-origin & custom-axis setDocHingePoseAngle orbits lid.position around hingeOrigin=[50, 20, 0] about +Y axis [0, 1, 0]
  const offsetHingeDoc: StudioDoc = {
    ...enclosureDoc,
    parameters: {
      ...enclosureDoc.parameters,
      hingeOriginX: 50,
      hingeOriginY: 20,
      hingeOriginZ: 0,
      hingeAxisX: 0,
      hingeAxisY: 1,
      hingeAxisZ: 0,
      hingeActivePoseDeg: 0,
    },
    instances: [
      enclosureDoc.instances![0],
      {
        id: 'lid',
        name: 'Offset Lid',
        position: [60, 20, 0],
        rotation: [0, 0, 0],
        doc: makeBox([-5, -5], [5, 5], 4),
      },
    ],
  };
  const posed90 = setDocHingePoseAngle(offsetHingeDoc, 90);
  const lid90 = posed90.instances!.find(i => i.id === 'lid')!;
  // Rotating rel=[+10, 0, 0] by +90 deg about +Y gives [0, 0, -10] -> world [50, 20, -10]
  assertNear(lid90.position[0], 50, 1e-9, 'orbited lid X at +90 deg about +Y');
  assertNear(lid90.position[1], 20, 1e-9, 'orbited lid Y at +90 deg about +Y');
  assertNear(lid90.position[2], -10, 1e-9, 'orbited lid Z at +90 deg about +Y');
  assertNear(lid90.rotation[1], 90, 1e-9, 'orbited lid pitch Y = +90 deg');

  // Scrubbing back to 0 deg restores the exact initial pose [60, 20, 0], [0, 0, 0] without drift
  const posedBack = setDocHingePoseAngle(posed90, 0);
  const lid0 = posedBack.instances!.find(i => i.id === 'lid')!;
  assert.deepEqual(lid0.position, [60, 20, 0]);
  assert.deepEqual(lid0.rotation, [0, 0, 0]);
});
