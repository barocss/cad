import test from 'node:test';
import assert from 'node:assert/strict';
import { part } from '../src/api/index';
import {
  addMate,
  addPart,
  computeAssemblyPhysicalReport,
  editMate,
  instanceJointsOf,
  matchHomogeneousCylindricalHoles,
  replicateComponentOnHolePattern,
  setInstanceJoints,
  setInstancePhysicalOverride,
  solveDoc,
  tablesFor,
} from '../src/assembly';
import { BASE, type Vec3 } from '../src/assembly/mates';
import { rectanglePart, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { rotationMatrix } from '../src/engine/placement';

const near = (a: number, b: number, eps = 1e-5) => {
  assert.ok(Math.abs(a - b) <= eps, `expected ${a} ≈ ${b} (diff=${Math.abs(a - b)} > ${eps})`);
};

const vecNear = (a: readonly number[], b: readonly number[], eps = 1e-5) => {
  assert.equal(a.length, b.length);
  for (let i = 0; i < a.length; i++) near(a[i], b[i], eps);
};

function cutBlindHoleFromTop(
  doc: StudioDoc,
  parentNode: number,
  topZ: number,
  cx: number,
  cy: number,
  radius: number,
  depth: number,
): { doc: StudioDoc; node: number } {
  let next = doc;
  const sIdx = next.nodes.length;
  next = withNode(next, {
    kind: 'sketch',
    profile: 'circle',
    center: [cx, cy],
    radius,
    plane: { origin: [0, 0, topZ - depth], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  });
  const eIdx = next.nodes.length;
  next = withNode(next, { kind: 'extrude', sketch: sIdx, height: depth });
  const dIdx = next.nodes.length;
  next = withNode(next, {
    kind: 'difference',
    parent: { node: parentNode, side: 'solid' },
    tool: { node: eIdx, side: 'solid' },
  });
  return { doc: next, node: dIdx };
}

test('Articulated flexible sub-assembly Steiner CoM and world inertia tensor match posed rigid B-rep oracle across 0° -> 90° swing', () => {
  const subBaseDoc = part('subBase')
    .box({ w: 24, d: 24, h: 10, x: -12, y: -12, z: 0 })
    .cylinder({ r: 4, h: 16, x: 0, y: 0, z: 0 })
    .doc;
  const armDoc = part('arm')
    .box({ w: 90, d: 18, h: 14, x: 0, y: -9, z: 0 })
    .cylinder({ r: 4, h: 14, x: 0, y: 0, z: 0 })
    .doc;

  let subAsm = subBaseDoc;
  const addedArm = addPart(subAsm, { name: 'HeavyArm', doc: armDoc, position: [0, 0, 10] });
  subAsm = addedArm.doc;

  const sbFaces = Object.entries(tablesFor(subAsm)(BASE)!);
  const armFaces = Object.entries(tablesFor(subAsm)(addedArm.id)!);
  const sbPin = sbFaces.find(([, f]) => f.kind === 'cylinder')![0];
  const sbTop = sbFaces.find(([, f]) => f.kind === 'plane' && f.normal[2] > 0.9 && Math.abs(f.point[2] - 10) < 0.1)![0];
  const armPin = armFaces.find(([, f]) => f.kind === 'cylinder')![0];
  const armBot = armFaces.find(([, f]) => f.kind === 'plane' && f.normal[2] < -0.9)![0];
  const armFrontY = armFaces.find(([, f]) => f.normal !== undefined && f.kind === 'plane' && f.normal[1] < -0.9)![0];

  subAsm = addMate(subAsm, { kind: 'concentric', a: { part: BASE, face: sbPin }, b: { part: addedArm.id, face: armPin } }).doc;
  subAsm = addMate(subAsm, { kind: 'coincident', a: { part: BASE, face: sbTop }, b: { part: addedArm.id, face: armBot } }).doc;
  subAsm = solveDoc(subAsm).doc;

  const parentPlate = part('parentPlate').box({ w: 30, d: 30, h: 8, x: -15, y: -15, z: -8 }).doc;
  const addedSub = addPart(parentPlate, {
    name: 'FlexArmUnit',
    doc: subAsm,
    position: [40, 20, 5],
    grounded: true,
    flexible: true,
  });

  // 1) Direct joint articulation via `setInstanceJoints` (0° -> 90°):
  const jointsInfo = instanceJointsOf(addedSub.doc, addedSub.id);
  assert.equal(jointsInfo.joints.length, 1);
  const jKey = jointsInfo.joints[0].key;
  const direct90Doc = setInstanceJoints(addedSub.doc, { part: addedSub.id, joints: { [jKey]: 90 } }).doc;

  const baseEval = evaluateDoc(parentPlate, 0);
  assert.ok(baseEval.ok);

  const rep0 = computeAssemblyPhysicalReport(addedSub.doc, baseEval.bodies);
  const repDirect90 = computeAssemblyPhysicalReport(direct90Doc, baseEval.bodies);
  const comShiftDirect = Math.hypot(
    repDirect90.centerOfMassMm[0] - rep0.centerOfMassMm[0],
    repDirect90.centerOfMassMm[1] - rep0.centerOfMassMm[1],
  );
  assert.ok(comShiftDirect > 25, `expected setInstanceJoints(90°) CoM shift > 25 mm, got ${comShiftDirect} mm`);

  // 2) Parent-mate driven flexible articulation (`angle` mate 0° -> 90°) vs flat rigid-instance Steiner oracle:
  const angleMate = addMate(addedSub.doc, {
    kind: 'angle',
    a: { part: BASE, face: 'origin:xz' },
    b: { part: `${addedSub.id}/${addedArm.id}`, face: armFrontY },
    angle: 0,
    flip: true,
  });
  assert.deepEqual(angleMate.problems, []);
  const doc90 = editMate(angleMate.doc, { id: angleMate.mate.id, angle: 90 }).doc;
  const rep90 = computeAssemblyPhysicalReport(doc90, baseEval.bodies);

  const armItem90 = rep90.items.find(it => it.id.startsWith(`${addedSub.id}/${addedArm.id}`))!;
  const armAngleSign = armItem90.centerOfMassWorldMm[1] > 20 ? 90 : -90;
  let flatOracle = parentPlate;
  flatOracle = addPart(flatOracle, { name: 'FlatSubBase', doc: subBaseDoc, position: [40, 20, 5], grounded: true }).doc;
  flatOracle = addPart(flatOracle, { name: 'FlatArm', doc: armDoc, position: [40, 20, 15], rotation: [0, 0, armAngleSign], grounded: true }).doc;
  const oracle90 = computeAssemblyPhysicalReport(flatOracle, baseEval.bodies);

  near(rep90.totalMassKg, oracle90.totalMassKg, 1e-8);
  vecNear(rep90.centerOfMassMm, oracle90.centerOfMassMm, 1e-4);
  vecNear(rep90.inertiaWorldKgM2, oracle90.inertiaWorldKgM2, 1e-7);

  // 3) Mass-only `setInstancePhysicalOverride` fallback on articulated flexible sub-assembly scales articulated 90° CoM & inertia!
  const ov0 = computeAssemblyPhysicalReport(
    setInstancePhysicalOverride(addedSub.doc, addedSub.id, { massKg: 3.2, provenance: 'measured' }),
    baseEval.bodies,
  );
  const ov90 = computeAssemblyPhysicalReport(
    setInstancePhysicalOverride(direct90Doc, addedSub.id, { massKg: 3.2, provenance: 'measured' }),
    baseEval.bodies,
  );
  const ovShift = Math.hypot(
    ov90.centerOfMassMm[0] - ov0.centerOfMassMm[0],
    ov90.centerOfMassMm[1] - ov0.centerOfMassMm[1],
  );
  assert.ok(ovShift > 20, `expected overridden flexible sub-assembly CoM fallback to shift > 20 mm, got ${ovShift} mm`);
});

test('Stepped-boss blind-hole internal floor at Z=20 is rejected while genuine Z=20 coplanar blind holes match cleanly', () => {
  // Base plate: 120 x 60 x 20 (Z = 0..20) unioned with raised stepped boss at X = 36..60, Y = 18..42, Z = 20..32.
  let doc = rectanglePart(120, 60, 20);
  const sBoss = doc.nodes.length;
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [36, 18],
    max: [60, 42],
    plane: { origin: [0, 0, 20], normal: [0, 0, 1], xAxis: [1, 0, 0] },
  });
  const eBoss = doc.nodes.length;
  doc = withNode(doc, { kind: 'extrude', sketch: sBoss, height: 12 });
  let parentNode = doc.nodes.length;
  doc = withNode(doc, {
    kind: 'union',
    left: { node: 1, side: 'solid' },
    right: { node: eBoss, side: 'solid' },
  });

  // 3 genuine Z=20 entry blind holes (radius = 3, depth = 12, Z = 8..20) at X = 18, 82, 104:
  for (const hx of [18, 82, 104]) {
    const cut = cutBlindHoleFromTop(doc, parentNode, 20, hx, 30, 3, 12);
    doc = cut.doc;
    parentNode = cut.node;
  }
  // 1 stepped-boss blind hole of IDENTICAL radius = 3 & depth = 12 from boss top Z = 32 down to Z = 20 at X = 48!
  // Its internal blind floor sits at Z = 20, coplanar with the main plate top face at Z = 20!
  doc = cutBlindHoleFromTop(doc, parentNode, 32, 48, 30, 3, 12).doc;

  const baseTbl = tablesFor(doc)(BASE)!;
  const seedKey = Object.entries(baseTbl).find(
    ([, f]) => f.kind === 'cylinder' && !f.outer && Math.abs(f.point[0] - 18) < 0.5,
  )![0];

  const matched = matchHomogeneousCylindricalHoles(doc, {
    targetPartId: BASE,
    seedHoleFaceKey: seedKey,
  });
  // Must match ONLY X = 82 and X = 104 (2 holes), NEVER X = 48 (the stepped-boss internal blind floor)!
  assert.equal(matched.matchedHoles.length, 2);
  const matchedXs = matched.matchedHoles.map(h => h.entryPointWorld[0]);
  near(matchedXs[0], 82, 1e-3);
  near(matchedXs[1], 104, 1e-3);
});

test('Hole pattern replication succeeds across nested sub-assembly occurrence paths (sub1/flange) and 135° / 180° inverted flanges', () => {
  let flangeDoc = rectanglePart(80, 50, 14);
  let parentNode = 1;
  for (const [hx, hy] of [[16, 15], [64, 15], [16, 35], [64, 35]] as [number, number][]) {
    const cut = cutBlindHoleFromTop(flangeDoc, parentNode, 14, hx, hy, 3, 10);
    flangeDoc = cut.doc;
    parentNode = cut.node;
  }

  // Cap-screw component: shank r=3 (z=0..10), head r=6 (z=10..15); under-head seating plane at z=10 with normal [0, 0, -1].
  const boltDoc = part('bolt')
    .cylinder({ r: 3, h: 10, x: 0, y: 0, z: 0 })
    .cylinder({ r: 6, h: 5, x: 0, y: 0, z: 10 })
    .doc;
  const boltFaces = Object.entries(tablesFor(boltDoc)(BASE)!);
  const boltShank = boltFaces.find(([, f]) => f.kind === 'cylinder' && Math.abs(f.radius - 3) < 0.1)![0];
  const boltUnderHead = boltFaces.find(
    ([, f]) => f.kind === 'plane' && f.normal[2] < -0.9 && Math.abs(f.point[2] - 10) < 0.1,
  )![0];

  // Put `flangeDoc` inside a sub-assembly `subDoc` tilted at [135, 25, -30], then place `subDoc` rotated in top-level assembly!
  const subCarrier = part('carrier').box({ w: 10, d: 10, h: 10, x: -20, y: -20, z: -20 }).doc;
  const subFlange = addPart(subCarrier, {
    name: 'TiltedFlange',
    doc: flangeDoc,
    position: [25, -15, 30],
    rotation: [135, 25, -30],
    grounded: true,
  });

  let rootDoc = part('rootFrame').box({ w: 10, d: 10, h: 10, x: -50, y: -50, z: -50 }).doc;
  const subOcc = addPart(rootDoc, {
    name: 'SubModule',
    doc: subFlange.doc,
    position: [60, 40, 20],
    rotation: [15, -20, 40],
    grounded: true,
  });
  rootDoc = subOcc.doc;

  // Also add an upside-down 180° inverted top-level flange (`rotation: [180, 0, 0]`)!
  const invFlange = addPart(rootDoc, {
    name: 'InvertedFlange',
    doc: flangeDoc,
    position: [-80, 20, 50],
    rotation: [180, 0, 0],
    grounded: true,
  });
  rootDoc = invFlange.doc;

  const nestedTargetId = `${subOcc.id}/${subFlange.id}`;
  const nestedTbl = tablesFor(rootDoc)(nestedTargetId)!;
  const nestedSeedHole = Object.entries(nestedTbl).find(([, f]) => f.kind === 'cylinder' && !f.outer)![0];

  const repNested = replicateComponentOnHolePattern(rootDoc, {
    targetPartId: nestedTargetId,
    seedHoleFaceKey: nestedSeedHole,
    includeSeedHole: true,
    componentDoc: boltDoc,
    componentCylinderFaceKey: boltShank,
    componentSeatingFaceKey: boltUnderHead,
    componentNamePrefix: 'TiltedBolt',
  });
  assert.deepEqual(repNested.problems, []);
  assert.equal(repNested.createdPartIds.length, 4);

  for (let i = 0; i < 4; i++) {
    const boltInst = repNested.doc.instances!.find(inst => inst.id === repNested.createdPartIds[i])!;
    const hole = repNested.matchedHoles[i];
    const Rb = rotationMatrix(boltInst.rotation);
    const boltAxisW: Vec3 = [Rb[2], Rb[5], Rb[8]];
    const alignDot =
      boltAxisW[0] * hole.seatingNormalWorld[0] +
      boltAxisW[1] * hole.seatingNormalWorld[1] +
      boltAxisW[2] * hole.seatingNormalWorld[2];
    near(alignDot, 1, 1e-5);
    const underHeadW: Vec3 = [
      boltInst.position[0] + Rb[2] * 10,
      boltInst.position[1] + Rb[5] * 10,
      boltInst.position[2] + Rb[8] * 10,
    ];
    vecNear(underHeadW, hole.entryPointWorld, 1e-4);
  }

  // Replicate on the 180° inverted flange too!
  const invTbl = tablesFor(repNested.doc)(invFlange.id)!;
  const invSeedHole = Object.entries(invTbl).find(([, f]) => f.kind === 'cylinder' && !f.outer)![0];
  const repInv = replicateComponentOnHolePattern(repNested.doc, {
    targetPartId: invFlange.id,
    seedHoleFaceKey: invSeedHole,
    includeSeedHole: true,
    componentDoc: boltDoc,
    componentCylinderFaceKey: boltShank,
    componentSeatingFaceKey: boltUnderHead,
    componentNamePrefix: 'InvertedBolt',
  });
  assert.deepEqual(repInv.problems, []);
  assert.equal(repInv.createdPartIds.length, 4);
  for (let i = 0; i < 4; i++) {
    const boltInst = repInv.doc.instances!.find(inst => inst.id === repInv.createdPartIds[i])!;
    const Rb = rotationMatrix(boltInst.rotation);
    near(Rb[8], -1, 1e-5);
  }
});
