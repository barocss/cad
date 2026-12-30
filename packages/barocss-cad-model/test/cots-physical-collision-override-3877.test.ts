import assert from 'node:assert/strict';
import test from 'node:test';
import { symmetricEigen3 } from '@barocss/cad';
import {
  normalizeInertiaTensorLocal,
  validateCollisionOverride,
  validatePhysicalOverride,
  type PhysicalOverride,
} from '../src/doc/physicalOverride';
import type { StudioDoc } from '../src/doc/types';
import { encodeStudioFile } from '../src/engine/container';
import { emptyDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { readStudioDoc } from '../src/engine/migrate';
import { rotationMatrix } from '../src/engine/placement';
import {
  buildBoundingCylinderMeshMm,
  buildLinkVisualAndCollision,
  decomposeMeshToMultiConvex,
  isPointInsideConvexHull,
} from '../src/robot/collisionProxy';
import {
  clearBodyCollisionOverride,
  clearBodyPhysicalOverride,
  combineRigidBodyInertias,
  computeAssemblyPhysicalReport,
  listPhysicalOverrides,
  setBodyCollisionOverride,
  setBodyPhysicalOverride,
  setInstanceCollisionOverride,
  setInstancePhysicalOverride,
  transformInertiaLocalToWorld,
} from '../src/assembly/physicalProperties';
import { massProperties } from '../src/analysis/analysis';
import { evaluateDocDropSettle, evaluateDocMotionClearance, evaluateDocStability } from '../src/analysis/engineeringPhysics';
import { bomViewOf, deriveBom } from '../src/bom/core';
import { linkInertia, treeInertia } from '../src/robot/inertia';
import { exportUrdf } from '../src/robot/urdf';
import { readUrdf } from '../src/robot/urdfCheck';
import { exportMjcf } from '../src/robot/mjcf';
import { readMjcf } from '../src/robot/mjcfCheck';
import { exportUsd } from '../src/robot/usd';
import { exportSdf } from '../src/robot/sdf';
import { partsOf, robotViewOf, treeOf } from '../src/robot/verbs';

function makeBoxDoc(w: number, d: number, h: number, material = 'aluminium'): StudioDoc {
  return {
    ...emptyDoc(),
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [w, d] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: h },
    ],
    outputs: { body: { node: 1, side: 'solid' } },
    bodies: { b1: { material } },
  };
}

function assertNear(actual: number, expected: number, tol: number, label: string): void {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${label}: expected ${expected}, got ${actual} (diff ${Math.abs(actual - expected)} > ${tol})`,
  );
}

test('#3877 AC1: COTS physicalOverride (massKg, eccentric CoM, rotated principal inertia) matches analytical Steiner Parallel Axis Theorem within 1e-9 + BOM & stability integration', () => {
  // Base calculated structural steel plate: 60 x 30 x 10 mm at origin -> volume = 18,000 mm³
  const baseDoc = makeBoxDoc(60, 30, 10, 'steel');
  // COTS 10 x 10 x 10 mm aluminium outer block representing a heavy eccentric motor/actuator
  const cotsMotorDoc = makeBoxDoc(10, 10, 10, 'aluminium');

  const theta = Math.PI / 6; // 30 deg rotation of principal axes in local frame
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  const principalAxes: readonly [number, number, number, number, number, number, number, number, number] = [
    c, -s, 0,
    s, c, 0,
    0, 0, 1,
  ];
  const motorOverride: PhysicalOverride = {
    massKg: 0.45,
    centerOfMassLocal: [18, -6, 12],
    inertiaTensorLocal: {
      moments: [2.5e-4, 3.5e-4, 4.5e-4],
      axes: principalAxes,
    },
    provenance: 'vendor_datasheet',
    sourceNote: 'NEMA17-42HS40 Motor Datasheet Rev.2',
    documentRef: 'SKU-MTR-42HS40',
  };

  // Place the COTS motor at position [40, 10, 10] with 90° Z rotation ([0, 0, 90] deg)
  const instPos: [number, number, number] = [40, 10, 10];
  const instRot: [number, number, number] = [0, 0, 90];
  const asmDoc: StudioDoc = {
    ...baseDoc,
    instances: [
      {
        id: 'motor1',
        name: 'COTS Motor',
        doc: cotsMotorDoc,
        position: instPos,
        rotation: instRot,
        physicalOverride: motorOverride,
      },
    ],
  };

  const baseEval = evaluateDoc(asmDoc, 0);
  assert.equal(baseEval.ok, true);
  if (!baseEval.ok) return;

  const report = computeAssemblyPhysicalReport(asmDoc, baseEval.bodies, { solveMates: false });
  assert.equal(report.items.length, 2);
  assert.equal(report.missing.length, 0);

  // Analytical reference via Steiner's Parallel Axis Theorem
  const baseBody = baseEval.bodies[0];
  // steel density in materials.json = 7.85 g/cm³
  const mBase = baseBody.volume! * 7.85 * 1e-6;
  const cBase: [number, number, number] = [baseBody.centroid![0], baseBody.centroid![1], baseBody.centroid![2]];
  const iBase = baseBody.inertia!.flat().map(x => x * (7.85 / 2.7) * 1e-9);

  const normMotor = normalizeInertiaTensorLocal(motorOverride.inertiaTensorLocal);
  assert.equal(normMotor.ok, true);
  if (!normMotor.ok) return;
  const Rinst = rotationMatrix(instRot);
  const cLocal = motorOverride.centerOfMassLocal!;
  const cMotorWorld: [number, number, number] = [
    Rinst[0] * cLocal[0] + Rinst[1] * cLocal[1] + Rinst[2] * cLocal[2] + instPos[0],
    Rinst[3] * cLocal[0] + Rinst[4] * cLocal[1] + Rinst[5] * cLocal[2] + instPos[1],
    Rinst[6] * cLocal[0] + Rinst[7] * cLocal[1] + Rinst[8] * cLocal[2] + instPos[2],
  ];
  const iMotorWorld = transformInertiaLocalToWorld(normMotor.value.matrix, Rinst);

  const expected = combineRigidBodyInertias([
    { massKg: mBase, comMm: cBase, inertiaKgM2: iBase },
    { massKg: 0.45, comMm: cMotorWorld, inertiaKgM2: iMotorWorld },
  ]);

  assertNear(report.totalMassKg, mBase + 0.45, 1e-12, 'totalMassKg');
  for (let k = 0; k < 3; k++) {
    assertNear(report.centerOfMassMm[k], expected.centerOfMassMm[k], 1e-9, `centerOfMassMm[${k}]`);
  }
  for (let idx = 0; idx < 9; idx++) {
    assertNear(report.inertiaWorldKgM2[idx], expected.inertiaKgM2[idx], 1e-9, `inertiaWorldKgM2[${idx}]`);
  }

  // Provenance summary check
  assert.equal(report.provenanceSummary.totalCount, 2);
  assert.equal(report.provenanceSummary.calculatedCount, 1);
  assert.equal(report.provenanceSummary.overriddenCount, 1);
  assert.equal(report.provenanceSummary.vendorDatasheetCount, 1);
  assertNear(report.provenanceSummary.overriddenMassKg, 0.45, 1e-12, 'overriddenMassKg');
  assertNear(report.provenanceSummary.overrideMassRatio, 0.45 / (mBase + 0.45), 1e-12, 'overrideMassRatio');

  // BOM must report overridden mass (450 g) and vendor_datasheet provenance + source note
  const bomView = bomViewOf(asmDoc, d => evaluateDoc(d, 0));
  const bom = deriveBom(bomView);
  const motorLine = bom.lines.find(l => l.item === 'COTS Motor');
  assert.ok(motorLine, 'expected COTS Motor BOM line');
  assertNear(motorLine.mass, 450, 1e-6, 'BOM motor mass (g)');
  assert.equal(motorLine.physicalProvenance, 'vendor_datasheet');
  assert.equal(motorLine.physicalOverrideSource, 'NEMA17-42HS40 Motor Datasheet Rev.2');

  // Stability check must reflect eccentric COTS override mass & CoM
  const stab = evaluateDocStability(asmDoc, baseEval.bodies);
  assert.ok(stab, 'expected stability result');
  assertNear(stab.totalMassKg, mBase + 0.45, 1e-5, 'stability totalMassKg');
  assertNear(stab.centerOfMassMm[0], expected.centerOfMassMm[0], 1e-2, 'stability CoM X');
  assertNear(stab.centerOfMassMm[1], expected.centerOfMassMm[1], 1e-2, 'stability CoM Y');

  // Drop-settle must honor body-level physicalOverride massKg
  const overriddenSingleDoc = setBodyPhysicalOverride(cotsMotorDoc, 'b1', motorOverride);
  const motorEval = evaluateDoc(overriddenSingleDoc, 0);
  assert.equal(motorEval.ok, true);
  if (motorEval.ok) {
    const settled = evaluateDocDropSettle(overriddenSingleDoc, motorEval.bodies, { dropHeightMm: 5, durationSec: 1.5 });
    assertNear(settled.massKg, 0.45, 1e-5, 'drop-settle massKg honors physicalOverride');
  }
});

test('#3877 AC2: unphysical inertia tensors (negative eigenvalue, triangle inequality violation, non-orthonormal axes) and invalid overrides are strictly refused', () => {
  // 1. Negative diagonal / non-SPD eigenvalue
  const negDiag = validatePhysicalOverride({
    massKg: 0.5,
    inertiaTensorLocal: [-0.001, 0.002, 0.003, 0, 0, 0],
    provenance: 'measured',
  });
  assert.ok(negDiag.some(i => i.code === 'PHYSICAL_OVERRIDE_INERTIA_NOT_SPD'));

  // 2. Large off-diagonal product of inertia breaking positive definiteness
  const badOffDiag = validatePhysicalOverride({
    massKg: 0.5,
    inertiaTensorLocal: [0.001, 0.001, 0.001, 0.002, 0, 0],
    provenance: 'measured',
  });
  assert.ok(badOffDiag.some(i => i.code === 'PHYSICAL_OVERRIDE_INERTIA_NOT_SPD'));

  // 3. Triangle inequality violation: I1 + I2 < I3 (both 6-tuple and principal-moments forms)
  const triTuple = validatePhysicalOverride({
    massKg: 0.5,
    inertiaTensorLocal: [0.001, 0.001, 0.005, 0, 0, 0],
    provenance: 'vendor_datasheet',
  });
  assert.ok(triTuple.some(i => i.code === 'PHYSICAL_OVERRIDE_INERTIA_TRIANGLE'));

  const triPrincipal = validatePhysicalOverride({
    massKg: 0.5,
    inertiaTensorLocal: { moments: [1e-4, 1e-4, 5e-4] },
    provenance: 'vendor_datasheet',
  });
  assert.ok(triPrincipal.some(i => i.code === 'PHYSICAL_OVERRIDE_INERTIA_TRIANGLE'));

  // 4. Left-handed / non-orthonormal principal axes
  const leftHanded = validatePhysicalOverride({
    massKg: 0.5,
    inertiaTensorLocal: { moments: [2e-4, 3e-4, 4e-4], axes: [-1, 0, 0, 0, 1, 0, 0, 0, 1] },
    provenance: 'measured',
  });
  assert.ok(leftHanded.some(i => i.code === 'PHYSICAL_OVERRIDE_INERTIA_AXES'));

  // 5. Invalid mass, provenance, CoM, and collisionOverride fields
  assert.ok(validatePhysicalOverride({ massKg: 0, provenance: 'measured' }).some(i => i.code === 'PHYSICAL_OVERRIDE_MASS'));
  assert.ok(validatePhysicalOverride({ massKg: Number.NaN, provenance: 'measured' }).some(i => i.code === 'PHYSICAL_OVERRIDE_MASS'));
  assert.ok(validatePhysicalOverride({ massKg: 1, provenance: 'guessed' }).some(i => i.code === 'PHYSICAL_OVERRIDE_PROVENANCE'));
  assert.ok(validatePhysicalOverride({ massKg: 1, centerOfMassLocal: [0, Number.POSITIVE_INFINITY, 0], provenance: 'measured' }).some(i => i.code === 'PHYSICAL_OVERRIDE_COM'));
  assert.ok(validateCollisionOverride({ enabled: true, mode: 'custom_body' }).some(i => i.code === 'COLLISION_OVERRIDE_INVALID'));
  assert.ok(validateCollisionOverride({ enabled: true, mode: 'box', marginMm: -1 }).some(i => i.code === 'COLLISION_OVERRIDE_INVALID'));

  // 6. Mutators and .bcad loader (readStudioDoc) refuse invalid tensors upfront
  const doc = makeBoxDoc(20, 20, 20);
  assert.throws(
    () => setBodyPhysicalOverride(doc, 'b1', {
      massKg: 0.5,
      inertiaTensorLocal: [0.001, 0.001, 0.005, 0, 0, 0],
      provenance: 'measured',
    }),
    /PHYSICAL_OVERRIDE_INERTIA_TRIANGLE/,
  );

  const badSaved = {
    ...doc,
    bodies: {
      b1: {
        material: 'aluminium',
        physicalOverride: {
          massKg: 0.5,
          inertiaTensorLocal: [-0.001, 0.002, 0.003, 0, 0, 0],
          provenance: 'measured',
        },
      },
    },
  };
  const loaded = readStudioDoc(JSON.stringify(badSaved));
  assert.ok('error' in loaded && /PHYSICAL_OVERRIDE_INERTIA_NOT_SPD/.test(loaded.error));
});

test('#3877 AC3: collisionOverride (box/cylinder/sphere/enabled=false) decouples collision proxies in URDF/MJCF/USD/SDF & motion clearance without altering mass/CoM/inertia', async () => {
  const basePart: StudioDoc = {
    ...emptyDoc(),
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 20 },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 10 },
    ],
    outputs: { body: { node: 1, side: 'solid' } },
    bodies: { b1: { material: 'steel' } },
  };
  const armPart: StudioDoc = {
    ...emptyDoc(),
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 6 },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 80 },
    ],
    outputs: { body: { node: 1, side: 'solid' } },
    bodies: { b1: { material: 'aluminium' } },
  };
  const cotsOverride: PhysicalOverride = {
    massKg: 0.45,
    centerOfMassLocal: [5, 5, 45],
    inertiaTensorLocal: [3.2e-4, 3.2e-4, 1.5e-4, 0, 0, 0],
    provenance: 'measured',
    sourceNote: 'Scale + trifilar pendulum test #12',
  };

  const makeRobotDoc = (armCollision?: StudioDoc['instances'] extends (infer T)[] | undefined ? T extends { collisionOverride?: infer C } ? C : never : never): StudioDoc => ({
    ...basePart,
    instances: [
      {
        id: 'arm',
        name: 'ArmLink',
        doc: armPart,
        position: [0, 0, 10],
        rotation: [0, 0, 0],
        physicalOverride: cotsOverride,
        ...(armCollision ? { collisionOverride: armCollision } : {}),
      },
    ],
    mates: [
      {
        id: 'm_coax',
        kind: 'concentric',
        a: { part: 'base', face: 'n1.side0' },
        b: { part: 'arm', face: 'n1.side0' },
      },
      {
        id: 'm_seat',
        kind: 'coincident',
        a: { part: 'base', face: 'n1.top' },
        b: { part: 'arm', face: 'n1.bottom' },
        flip: true,
      },
    ],
    robot: {
      version: 1,
      joints: {
        'base/arm': { lower: -90, upper: 90, effort: 12, velocity: 180 },
      },
    },
  });

  const evalSync = async (d: StudioDoc) => evaluateDoc(d, 0);

  // Baseline (default convex_hull) vs box vs cylinder vs sphere vs disabled
  const docDefault = makeRobotDoc(undefined);
  const docBox = makeRobotDoc({ enabled: true, mode: 'box', marginMm: 1 });
  const docCyl = makeRobotDoc({ enabled: true, mode: 'cylinder' });
  const docSph = makeRobotDoc({ enabled: true, mode: 'sphere' });
  const docDisabled = makeRobotDoc({ enabled: false, mode: 'box' });

  const baseBodies = evaluateDoc(docDefault, 0);
  assert.equal(baseBodies.ok, true);
  if (!baseBodies.ok) return;

  // 1. Invariant: physical report & link inertia are BIT-FOR-BIT IDENTICAL across all collision modes!
  const repDefault = computeAssemblyPhysicalReport(docDefault, baseBodies.bodies, { solveMates: false });
  for (const [label, d] of [['box', docBox], ['cylinder', docCyl], ['sphere', docSph], ['disabled', docDisabled]] as const) {
    const rep = computeAssemblyPhysicalReport(d, baseBodies.bodies, { solveMates: false });
    assert.equal(rep.totalMassKg, repDefault.totalMassKg, `${label}: totalMassKg must not change`);
    assert.deepEqual(rep.centerOfMassMm, repDefault.centerOfMassMm, `${label}: centerOfMassMm must not change`);
    assert.deepEqual(rep.inertiaWorldKgM2, repDefault.inertiaWorldKgM2, `${label}: inertiaWorldKgM2 must not change`);
  }

  // Body-level massProperties invariant when toggling collisionOverride
  const singleWithPhys = setBodyPhysicalOverride(armPart, 'b1', cotsOverride);
  const singleWithCol = setBodyCollisionOverride(singleWithPhys, 'b1', { enabled: false, mode: 'box' });
  const armEval = evaluateDoc(armPart, 0);
  assert.equal(armEval.ok, true);
  if (armEval.ok) {
    assert.deepEqual(massProperties(singleWithPhys, armEval.bodies), massProperties(singleWithCol, armEval.bodies));
  }

  // 2. URDF / MJCF / USD / SDF exports for mode = 'box'
  const viewBox = await robotViewOf(docBox, baseBodies.bodies, evalSync);
  const treeBox = treeOf(viewBox);
  const urdfBox = exportUrdf(treeBox, partsOf(viewBox), 'cots_bot');
  assert.equal(urdfBox.ok, true, `URDF box export failed: ${!urdfBox.ok ? JSON.stringify(urdfBox.refusals) : ''}`);
  if (urdfBox.ok) {
    const checked = readUrdf(urdfBox.urdf, new Set(urdfBox.files.map(f => f.path)));
    assert.deepEqual(checked.issues, [], `URDF box issues: ${checked.issues.join('; ')}`);
    assert.match(urdfBox.urdf, /<box size="/, 'URDF must emit analytic <box> collision for mode="box"');
    const armLink = checked.model.links.find(l => l.name === urdfBox.names.links.arm);
    assert.ok(armLink?.inertial);
    assertNear(armLink.inertial.mass, 0.45, 1e-9, 'URDF arm inertial mass');
    assertNear(armLink.inertial.I[0], 3.2e-4, 1e-9, 'URDF arm inertial ixx');
    assertNear(armLink.inertial.I[5], 1.5e-4, 1e-9, 'URDF arm inertial izz');
    // Visual mesh STL is still emitted while arm_collision.stl is omitted for primitive box
    assert.ok(urdfBox.files.some(f => f.path === `meshes/${urdfBox.names.links.arm}.stl`));
    assert.ok(!urdfBox.files.some(f => f.path === `meshes/${urdfBox.names.links.arm}_collision.stl`));
  }

  const mjcfBox = exportMjcf(treeBox, partsOf(viewBox), 'cots_bot');
  assert.equal(mjcfBox.ok, true);
  if (mjcfBox.ok) {
    const checked = readMjcf(mjcfBox.xml, new Set(mjcfBox.files.map(f => f.path)));
    assert.deepEqual(checked.issues, [], `MJCF box issues: ${checked.issues.join('; ')}`);
    assert.match(mjcfBox.xml, /type="box"/, 'MJCF must emit analytic box collision geom');
    const armBody = checked.model.bodies.find(b => b.name === mjcfBox.names.links.arm);
    assertNear(armBody?.inertial?.mass ?? 0, 0.45, 1e-9, 'MJCF arm inertial mass');
  }

  const usdBox = exportUsd(treeBox, partsOf(viewBox), 'cots_bot');
  assert.equal(usdBox.ok, true);
  if (usdBox.ok) {
    assert.match(usdBox.usda, /def Cube "collision"/);
    assert.match(usdBox.usda, /float physics:mass = 0\.45/);
  }

  const sdfBox = exportSdf(treeBox, partsOf(viewBox), 'cots_bot');
  assert.equal(sdfBox.ok, true);
  if (sdfBox.ok) {
    assert.match(sdfBox.sdf, /<box><size>/);
    assert.match(sdfBox.sdf, /<mass>0\.45<\/mass>/);
  }

  // 3. URDF / MJCF / USD exports for enabled = false (collision omitted, visual + inertial preserved!)
  const viewDis = await robotViewOf(docDisabled, baseBodies.bodies, evalSync);
  const treeDis = treeOf(viewDis);
  const urdfDis = exportUrdf(treeDis, partsOf(viewDis), 'cots_bot_disabled');
  assert.equal(urdfDis.ok, true);
  if (urdfDis.ok) {
    const checked = readUrdf(urdfDis.urdf, new Set(urdfDis.files.map(f => f.path)));
    assert.deepEqual(checked.issues, [], `URDF disabled issues: ${checked.issues.join('; ')}`);
    const armXmlMatch = urdfDis.urdf.match(new RegExp(`<link name="${urdfDis.names.links.arm}">[\\s\\S]*?<\\/link>`));
    assert.ok(armXmlMatch, 'arm link must exist');
    assert.ok(armXmlMatch[0].includes('<visual>'), 'visual must stay present when collision disabled');
    assert.ok(armXmlMatch[0].includes('<inertial>'), 'inertial must stay present when collision disabled');
    assert.ok(!armXmlMatch[0].includes('<collision>'), '<collision> must be omitted when enabled=false');
    const armLink = checked.model.links.find(l => l.name === urdfDis.names.links.arm);
    assertNear(armLink?.inertial?.mass ?? 0, 0.45, 1e-9, 'URDF disabled-collision link keeps exact overridden mass');
  }

  const mjcfDis = exportMjcf(treeDis, partsOf(viewDis), 'cots_bot_disabled');
  assert.equal(mjcfDis.ok, true);
  if (mjcfDis.ok) {
    const checked = readMjcf(mjcfDis.xml, new Set(mjcfDis.files.map(f => f.path)));
    assert.deepEqual(checked.issues, [], `MJCF disabled issues: ${checked.issues.join('; ')}`);
    assert.ok(!mjcfDis.xml.includes(`name="${mjcfDis.names.links.arm}_collision"`));
  }

  // 4. Cylinder & sphere primitive exports pass readUrdf & readMjcf cleanly
  for (const [tag, d, urdfPattern, mjcfPattern] of [
    ['cylinder', docCyl, /<cylinder radius="/, /type="cylinder"/],
    ['sphere', docSph, /<sphere radius="/, /type="sphere"/],
  ] as const) {
    const view = await robotViewOf(d, baseBodies.bodies, evalSync);
    const tree = treeOf(view);
    const u = exportUrdf(tree, partsOf(view), `cots_${tag}`);
    assert.equal(u.ok, true);
    if (u.ok) {
      assert.deepEqual(readUrdf(u.urdf, new Set(u.files.map(f => f.path))).issues, []);
      assert.match(u.urdf, urdfPattern);
    }
    const m = exportMjcf(tree, partsOf(view), `cots_${tag}`);
    assert.equal(m.ok, true);
    if (m.ok) {
      assert.deepEqual(readMjcf(m.xml, new Set(m.files.map(f => f.path))).issues, []);
      assert.match(m.xml, mjcfPattern);
    }
  }

  // 5. treeInertia / linkInertia directly matches exact overridden mass & principal inertia
  const inertias = treeInertia(treeBox, partsOf(viewBox));
  const armInr = inertias.find(i => i.link === 'arm');
  assert.ok(armInr);
  assertNear(armInr.massKg, 0.45, 1e-12, 'treeInertia arm massKg');
  assert.equal(armInr.bodies[0]?.provenance, 'measured');
  assert.equal(armInr.bodies[0]?.overridden, true);

  // 6. Motion clearance excludes disabled collision parts cleanly
  const clearanceDis = await evaluateDocMotionClearance(docDisabled, baseBodies.bodies, evalSync, {
    to: { [treeDis.joints[0].key]: 45 },
    steps: 4,
  });
  assert.ok(!clearanceDis.partsChecked.includes('arm'), 'collision-disabled arm must be excluded from motion clearance');

  // 7. Mutator round-trip (set, list, clear)
  let mDoc = setInstancePhysicalOverride(docDefault, 'arm', cotsOverride);
  mDoc = setInstanceCollisionOverride(mDoc, 'arm', { enabled: true, mode: 'box' });
  assert.equal(listPhysicalOverrides(mDoc).length, 1);
  let bDoc = setBodyPhysicalOverride(armPart, 'b1', cotsOverride);
  bDoc = setBodyCollisionOverride(bDoc, 'b1', { enabled: false });
  assert.equal(listPhysicalOverrides(bDoc).length, 1);
  bDoc = clearBodyPhysicalOverride(clearBodyCollisionOverride(bDoc, 'b1'), 'b1');
  assert.equal(listPhysicalOverrides(bDoc).length, 0);
  // Direct linkInertia check with invalid body override emits NOT_SPD issue
  const badLink = linkInertia('bad', 'bad', {
    ...armPart,
    bodies: { b1: { physicalOverride: { massKg: 1, inertiaTensorLocal: [-1, 2, 3, 0, 0, 0], provenance: 'measured' } } },
  }, armEval.ok ? armEval.bodies : [], { origin: [0, 0, 0], R: [1, 0, 0, 0, 1, 0, 0, 0, 1] });
  assert.ok(badLink.issues.some(i => i.code === 'NOT_SPD'));
});

test('#3877 hardening: partial multi-body collision disable, multi-body stability/custom_body, Safe Save symmetry, prototype-key guard, and sub-assembly BOM override', async () => {
  // 1. Multi-body link with body0 collision disabled and body1 enabled keeps collision active on body1 only
  const twoBodyPart: StudioDoc = {
    ...emptyDoc(),
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 10 },
      { id: 'n2', kind: 'sketch', profile: 'rectangle', min: [30, 0], max: [40, 10] },
      { id: 'n3', kind: 'extrude', sketch: 2, height: 10 },
    ],
    outputs: {
      bA: { node: 1, side: 'solid' },
      bB: { node: 3, side: 'solid' },
    },
    bodies: {
      b1: { material: 'aluminium', collisionOverride: { enabled: false } },
      b3: { material: 'aluminium' },
    },
  };
  const twoEval = evaluateDoc(twoBodyPart, 0);
  assert.equal(twoEval.ok, true);
  assert.equal(twoEval.bodies.length, 2);

  const built = buildLinkVisualAndCollision(
    'dual_link',
    twoBodyPart,
    twoEval.bodies,
    { origin: [0, 0, 0], R: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
  );
  assert.equal(built.ok, true);
  assert.ok(built.data);
  assert.equal(built.data.collision.kind, 'mesh', 'body1 must remain collidable when only body0 disables collision');
  if (built.data.collision.kind === 'mesh') {
    let minX = Infinity;
    for (let i = 0; i < built.data.collision.positions.length; i += 3) {
      if (built.data.collision.positions[i] < minX) minX = built.data.collision.positions[i];
    }
    // body1 sits at x = [30, 40] mm = [0.03, 0.04] m, so collision mesh must exclude body0 at x = [0, 0.01] m
    assert.ok(minX >= 0.029, `expected collision mesh strictly from body1 (x >= 0.03m), got minX=${minX}`);
  }

  // 2a. Multi-body instance with mass-only inst.physicalOverride uses combined mass-weighted CoM & all bodies' supportPoints
  const multiBodyAsm: StudioDoc = {
    ...emptyDoc(),
    instances: [
      {
        id: 'dual',
        name: 'Dual Foot Assembly',
        doc: {
          ...twoBodyPart,
          bodies: { b1: { material: 'aluminium' }, b3: { material: 'aluminium' } },
        },
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        physicalOverride: { massKg: 2.0, provenance: 'measured' },
      },
    ],
  };
  const report = computeAssemblyPhysicalReport(multiBodyAsm, []);
  // Equal-volume boxes at x=[0,10] (cx=5) and x=[30,40] (cx=35) -> combined CoM x = 20 mm
  assertNear(report.centerOfMassMm[0], 20, 1e-6, 'report multi-body CoM x');
  const stab = evaluateDocStability(multiBodyAsm, [], { datumZ: 0 });
  assert.ok(stab);
  assertNear(stab.totalMassKg, 2.0, 1e-6, 'stability totalMassKg');
  assertNear(stab.centerOfMassMm[0], 20, 1e-6, 'stability multi-body combined CoM x');
  assert.equal(stab.stable, true, 'both feet span x=[0,40], so CoM at x=20 must be stable');

  // 2b. Motion clearance refuses missing customBodyKey with COLLISION_BODY_MISSING
  const basePlate = makeBoxDoc(40, 40, 10);
  const armPart = makeBoxDoc(20, 10, 10);
  const badClearanceDoc: StudioDoc = {
    ...emptyDoc(),
    instances: [
      { id: 'base', name: 'Base', doc: basePlate, position: [0, 0, 0], rotation: [0, 0, 0], grounded: true },
      {
        id: 'arm',
        name: 'Arm',
        doc: armPart,
        position: [0, 0, 10],
        rotation: [0, 0, 0],
        collisionOverride: { enabled: true, mode: 'custom_body', customBodyKey: 'nonexistent_body' },
      },
    ],
  };
  await assert.rejects(
    () => evaluateDocMotionClearance(badClearanceDoc, [], async d => evaluateDoc(d, 0), { to: {}, steps: 2 }),
    (err: unknown) => (err as { code?: string })?.code === 'COLLISION_BODY_MISSING',
  );

  // 3a. Safe Save symmetry: encodeStudioFile refuses invalid physicalOverride before writing .bcad
  const badSaveDoc: StudioDoc = {
    ...armPart,
    bodies: {
      b1: {
        physicalOverride: {
          massKg: -0.5,
          provenance: 'measured',
        },
      },
    },
  };
  assert.throws(
    () => encodeStudioFile(badSaveDoc),
    (err: unknown) => (err as { code?: string })?.code === 'PHYSICAL_OVERRIDE_MASS',
  );

  // 3b. Prototype-key guard on setBodyPhysicalOverride / setBodyCollisionOverride
  for (const forbidden of ['__proto__', 'constructor', 'prototype']) {
    assert.throws(
      () => setBodyPhysicalOverride(armPart, forbidden, { massKg: 0.2, provenance: 'measured' }),
      (err: unknown) => (err as { code?: string })?.code === 'INPUT_TARGET',
    );
    assert.throws(
      () => setBodyCollisionOverride(armPart, forbidden, { enabled: false }),
      (err: unknown) => (err as { code?: string })?.code === 'INPUT_TARGET',
    );
  }

  // 4. Sub-assembly with instance-level physicalOverride supersedes child masses in BOM (matching computeAssemblyPhysicalReport)
  const childPart = makeBoxDoc(20, 20, 20); // 8000 mm³ -> 21.6 g Al
  const subAsmDoc: StudioDoc = {
    ...emptyDoc(),
    instances: [
      { id: 'c1', name: 'Child 1', doc: childPart, position: [0, 0, 0], rotation: [0, 0, 0] },
      { id: 'c2', name: 'Child 2', doc: childPart, position: [30, 0, 0], rotation: [0, 0, 0] },
    ],
  };
  const topAsmDoc: StudioDoc = {
    ...emptyDoc(),
    instances: [
      {
        id: 'sub',
        name: 'COTS Motor Subassembly',
        doc: subAsmDoc,
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        physicalOverride: { massKg: 0.65, provenance: 'vendor_datasheet', sourceNote: 'Sealed COTS actuator' },
      },
    ],
  };
  const bomView = bomViewOf(topAsmDoc, d => evaluateDoc(d, 0), []);
  const bom = deriveBom(bomView);
  const subLine = bom.lines.find(l => l.item === 'COTS Motor Subassembly');
  assert.ok(subLine);
  assertNear(subLine.mass, 650, 1e-6, 'sub-assembly BOM mass must equal COTS override 650g without double-counting children');
  assert.equal(subLine.physicalProvenance, 'vendor_datasheet');

  // 5. #4028: Sub-assembly mass-only physicalOverride SSOT parity across computeAssemblyPhysicalReport & evaluateDocStability
  const subReport = computeAssemblyPhysicalReport(topAsmDoc, []);
  assertNear(subReport.totalMassKg, 0.65, 1e-9, '#4028 sub-assembly report totalMassKg');
  assert.equal(subReport.missing.length, 0, '#4028 sub-assembly report must have zero missing items');
  assert.equal(subReport.items.length, 1);
  // c1 at [0..20, 0..20, 0..20] (com=[10,10,10]) and c2 at [30..50, 0..20, 0..20] (com=[40,10,10]) -> combined CoM = [25, 10, 10]
  assertNear(subReport.centerOfMassMm[0], 25, 1e-6, '#4028 sub-assembly CoM X');
  assertNear(subReport.centerOfMassMm[1], 10, 1e-6, '#4028 sub-assembly CoM Y');
  assertNear(subReport.centerOfMassMm[2], 10, 1e-6, '#4028 sub-assembly CoM Z');
  assert.ok(subReport.items[0].inertiaWorldKgM2 !== null, '#4028 sub-assembly inertiaWorldKgM2 must be derived from children, not null');
  const subEig = symmetricEigen3(subReport.items[0].inertiaWorldKgM2!);
  assert.ok(
    subEig.values.every(v => v > 0),
    `#4028 sub-assembly derived inertiaWorldKgM2 must be SPD (eigenvalues: ${subEig.values.join(', ')})`,
  );

  const subStab = evaluateDocStability(topAsmDoc, [], { datumZ: 0 });
  assert.ok(subStab !== null, '#4028 evaluateDocStability must not return null for pure sub-assembly with mass-only physicalOverride');
  assertNear(subStab.totalMassKg, 0.65, 1e-6, '#4028 sub-assembly stability totalMassKg');
  assertNear(subStab.centerOfMassMm[0], 25, 1e-6, '#4028 sub-assembly stability CoM X');
  assert.equal(subStab.stable, true, '#4028 sub-assembly supported by both c1 and c2 feet must be stable');
});

test('#4028: buildBoundingCylinderMeshMm produces positive signed volume and outward cap normals along all 3 axes (X, Y, Z)', () => {
  const boxVerts = (w: number, d: number, h: number): Float64Array => new Float64Array([
    0, 0, 0, w, 0, 0, w, d, 0, 0, d, 0,
    0, 0, h, w, 0, h, w, d, h, 0, d, h,
  ]);
  const cases: { label: string; dims: [number, number, number]; axisVec: [number, number, number] }[] = [
    { label: 'X-elongated (80x10x10)', dims: [80, 10, 10], axisVec: [1, 0, 0] },
    { label: 'Y-elongated (10x80x10)', dims: [10, 80, 10], axisVec: [0, 1, 0] },
    { label: 'Z-elongated (10x10x80)', dims: [10, 10, 80], axisVec: [0, 0, 1] },
  ];

  for (const { label, dims, axisVec } of cases) {
    const segments = 24;
    const mesh = buildBoundingCylinderMeshMm(boxVerts(...dims), 0, segments);
    const { positions: p, indices: idx } = mesh;

    // 1. Compute signed volume = (1/6) Σ v0 · (v1 × v2) -> must be strictly positive!
    let signedVol6 = 0;
    for (let t = 0; t < idx.length; t += 3) {
      const i0 = idx[t] * 3, i1 = idx[t + 1] * 3, i2 = idx[t + 2] * 3;
      const ax = p[i0], ay = p[i0 + 1], az = p[i0 + 2];
      const bx = p[i1], by = p[i1 + 1], bz = p[i1 + 2];
      const cx = p[i2], cy = p[i2 + 1], cz = p[i2 + 2];
      signedVol6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
    }
    const signedVol = signedVol6 / 6;
    assert.ok(signedVol > 0, `${label}: expected strictly positive signed volume, got ${signedVol}`);

    // 2. Verify bottom-cap triangles (touching center vertex 0) point along -axisVec,
    //    and top-cap triangles (touching center vertex 1) point along +axisVec!
    let bottomCapCount = 0;
    let topCapCount = 0;
    for (let t = 0; t < idx.length; t += 3) {
      const a = idx[t], b = idx[t + 1], c = idx[t + 2];
      if (a !== 0 && a !== 1) continue;
      const e1x = p[b * 3] - p[a * 3], e1y = p[b * 3 + 1] - p[a * 3 + 1], e1z = p[b * 3 + 2] - p[a * 3 + 2];
      const e2x = p[c * 3] - p[a * 3], e2y = p[c * 3 + 1] - p[a * 3 + 1], e2z = p[c * 3 + 2] - p[a * 3 + 2];
      const nx = e1y * e2z - e1z * e2y;
      const ny = e1z * e2x - e1x * e2z;
      const nz = e1x * e2y - e1y * e2x;
      const dot = nx * axisVec[0] + ny * axisVec[1] + nz * axisVec[2];
      if (a === 0) {
        bottomCapCount++;
        assert.ok(dot < 0, `${label}: bottom cap normal must point along -axis (dot=${dot})`);
      } else {
        topCapCount++;
        assert.ok(dot > 0, `${label}: top cap normal must point along +axis (dot=${dot})`);
      }
    }
    assert.equal(bottomCapCount, segments);
    assert.equal(topCapCount, segments);
  }
});

function makePolygonExtrudeDoc(points: readonly [number, number][], height: number, material = 'aluminium'): StudioDoc {
  return {
    ...emptyDoc(),
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'polygon', points: points.map(([x, y]) => [x, y]) },
      { id: 'n1', kind: 'extrude', sketch: 0, height },
    ],
    outputs: { body: { node: 1, side: 'solid' } },
    bodies: { b1: { material } },
  };
}

test('#3459: multi_convex decomposes L-bracket, U-clevis, tilted off-origin concave links, and CW meshes with <= 5% volume over-estimation and empty cavities', () => {
  const idFrame = { origin: [0, 0, 0] as [number, number, number], R: [1, 0, 0, 0, 1, 0, 0, 0, 1] as [number, number, number, number, number, number, number, number, number] };

  // 1. L-bracket: 100x20 + 20x80 = 3600 mm^2 * 30 mm = 108,000 mm^3 (1.08e-4 m^3)
  const lDoc = makePolygonExtrudeDoc(
    [[0, 0], [100, 0], [100, 20], [20, 20], [20, 100], [0, 100]],
    30,
  );
  const lEval = evaluateDoc(lDoc, 0);
  assert.equal(lEval.ok, true);
  if (!lEval.ok) return;
  const lMesh = lEval.bodies[0].mesh;
  const lDecomp = decomposeMeshToMultiConvex(lMesh.positions, lMesh.indices, { maxHulls: 8, concavityThreshold: 0.02 });
  const lTrueVol = 3600 * 30;
  const lSingleOver = (lDecomp.singleHullVolume - lTrueVol) / lTrueVol;
  assert.ok(lSingleOver > 0.30, `single convex hull must over-estimate L-bracket by >30% (got ${(lSingleOver * 100).toFixed(1)}%)`);
  assert.ok(lDecomp.hulls.length >= 2 && lDecomp.hulls.length <= 8, `expected 2..8 hulls, got ${lDecomp.hulls.length}`);
  assert.ok(
    lDecomp.volumeOverestimation <= 0.05,
    `L-bracket multi_convex over-estimation must be <= 5% (got ${(lDecomp.volumeOverestimation * 100).toFixed(2)}%)`,
  );
  assert.ok(lDecomp.totalHullVolume < lDecomp.singleHullVolume * 0.75);
  // Cavity point (60, 60, 15) must lie strictly outside ALL hulls
  const lCavity: [number, number, number] = [60, 60, 15];
  for (let i = 0; i < lDecomp.hulls.length; i++) {
    assert.equal(
      isPointInsideConvexHull(lCavity, lDecomp.hulls[i], 1e-4),
      false,
      `L-bracket cavity point (60,60,15) must lie outside hull #${i}`,
    );
  }
  // Solid interior points in both legs must lie inside at least one hull
  assert.ok(lDecomp.hulls.some(h => isPointInsideConvexHull([80, 10, 15], h, 1e-4)));
  assert.ok(lDecomp.hulls.some(h => isPointInsideConvexHull([10, 80, 15], h, 1e-4)));

  // 2. U-clevis: 80x20 base + two 20x60 arms = 4000 mm^2 * 25 mm = 100,000 mm^3 (single hull = 80x80x25 = 160,000 -> +60%)
  const uDoc = makePolygonExtrudeDoc(
    [[0, 0], [80, 0], [80, 80], [60, 80], [60, 20], [20, 20], [20, 80], [0, 80]],
    25,
  );
  const uEval = evaluateDoc(uDoc, 0);
  assert.equal(uEval.ok, true);
  if (!uEval.ok) return;
  const uMesh = uEval.bodies[0].mesh;
  const uDecomp = decomposeMeshToMultiConvex(uMesh.positions, uMesh.indices, { maxHulls: 8, concavityThreshold: 0.02 });
  const uTrueVol = 4000 * 25;
  const uSingleOver = (uDecomp.singleHullVolume - uTrueVol) / uTrueVol;
  assert.ok(uSingleOver > 0.50, `single convex hull must over-estimate U-clevis by >50% (got ${(uSingleOver * 100).toFixed(1)}%)`);
  assert.ok(uDecomp.hulls.length >= 3 && uDecomp.hulls.length <= 8, `expected 3..8 hulls for U-clevis, got ${uDecomp.hulls.length}`);
  assert.ok(
    uDecomp.volumeOverestimation <= 0.05,
    `U-clevis multi_convex over-estimation must be <= 5% (got ${(uDecomp.volumeOverestimation * 100).toFixed(2)}%)`,
  );
  // Central slot cavity point (40, 50, 12.5) must lie outside ALL hulls
  const uCavity: [number, number, number] = [40, 50, 12.5];
  for (let i = 0; i < uDecomp.hulls.length; i++) {
    assert.equal(
      isPointInsideConvexHull(uCavity, uDecomp.hulls[i], 1e-4),
      false,
      `U-clevis cavity point (40,50,12.5) must lie outside hull #${i}`,
    );
  }
  assert.ok(uDecomp.hulls.some(h => isPointInsideConvexHull([40, 10, 12.5], h, 1e-4)));
  assert.ok(uDecomp.hulls.some(h => isPointInsideConvexHull([10, 60, 12.5], h, 1e-4)));
  assert.ok(uDecomp.hulls.some(h => isPointInsideConvexHull([70, 60, 12.5], h, 1e-4)));

  // 3. Tilted & translated off-origin L-bracket (rotation-invariant reflex planes)
  const R = rotationMatrix([37, -19, 23]);
  const T: [number, number, number] = [55, -30, 18];
  const tiltedPos = new Float64Array(lMesh.positions.length);
  for (let i = 0; i < lMesh.positions.length; i += 3) {
    const x = lMesh.positions[i], y = lMesh.positions[i + 1], z = lMesh.positions[i + 2];
    tiltedPos[i] = R[0] * x + R[1] * y + R[2] * z + T[0];
    tiltedPos[i + 1] = R[3] * x + R[4] * y + R[5] * z + T[1];
    tiltedPos[i + 2] = R[6] * x + R[7] * y + R[8] * z + T[2];
  }
  const tiltedDecomp = decomposeMeshToMultiConvex(tiltedPos, lMesh.indices, { maxHulls: 8, concavityThreshold: 0.02 });
  assert.ok(tiltedDecomp.hulls.length >= 2 && tiltedDecomp.volumeOverestimation <= 0.05);
  const tiltedCavity: [number, number, number] = [
    R[0] * 60 + R[1] * 60 + R[2] * 15 + T[0],
    R[3] * 60 + R[4] * 60 + R[5] * 15 + T[1],
    R[6] * 60 + R[7] * 60 + R[8] * 15 + T[2],
  ];
  assert.equal(tiltedDecomp.hulls.some(h => isPointInsideConvexHull(tiltedCavity, h, 1e-3)), false);

  // 4. CW-reversed winding mesh produces identical tightness
  const cwIdx = new Uint32Array(lMesh.indices.length);
  for (let i = 0; i < lMesh.indices.length; i += 3) {
    cwIdx[i] = lMesh.indices[i];
    cwIdx[i + 1] = lMesh.indices[i + 2];
    cwIdx[i + 2] = lMesh.indices[i + 1];
  }
  const cwDecomp = decomposeMeshToMultiConvex(lMesh.positions, cwIdx, { maxHulls: 8, concavityThreshold: 0.02 });
  assert.equal(cwDecomp.hulls.length, lDecomp.hulls.length);
  assert.ok(cwDecomp.volumeOverestimation <= 0.05);

  // 5. Convex box fast path stays 1 hull
  const boxDoc = makeBoxDoc(40, 20, 15);
  const boxEval = evaluateDoc(boxDoc, 0);
  assert.equal(boxEval.ok, true);
  if (!boxEval.ok) return;
  const boxDecomp = decomposeMeshToMultiConvex(boxEval.bodies[0].mesh.positions, boxEval.bodies[0].mesh.indices);
  assert.equal(boxDecomp.hulls.length, 1);

  // 6. Wire multi_convex into URDF, MJCF, USD, and SDF exporters + fail-closed admission guards
  const built = buildLinkVisualAndCollision('l_bracket', lDoc, lEval.bodies, idFrame, undefined, {
    collisionMode: 'multi_convex',
    multiConvex: { maxHulls: 8, concavityThreshold: 0.02 },
  });
  assert.equal(built.ok, true);
  if (!built.ok || !built.data) return;
  assert.equal(built.data.collision.kind, 'multi_convex');
  if (built.data.collision.kind !== 'multi_convex') return;
  assert.ok(built.data.collision.hulls.length >= 2);
  assert.ok(built.data.collision.volumeOverestimation <= 0.05);

  const singleLinkTree = {
    version: 1 as const,
    base: 'l_link',
    links: [{ id: 'l_link', part: 'l_link', name: 'l_link' }],
    joints: [],
    loops: [],
    couplings: [],
    problems: [],
    notes: [],
  };
  const partMap = (p: string) => p === 'l_link'
    ? { doc: lDoc, bodies: lEval.bodies, position: [0, 0, 0], rotation: [0, 0, 0] }
    : null;

  const urdfRes = exportUrdf(singleLinkTree, partMap, 'clevis_bot', { collisionMode: 'multi_convex' });
  assert.equal(urdfRes.ok, true, urdfRes.ok ? '' : urdfRes.refusals.map(r => r.message).join('; '));
  if (urdfRes.ok) {
    const colMatches = urdfRes.urdf.match(/<collision name="l_link_collision_\d+">/g) ?? [];
    assert.equal(colMatches.length, built.data.collision.hulls.length);
    for (let hi = 0; hi < colMatches.length; hi++) {
      assert.ok(urdfRes.files.some(f => f.path === `meshes/l_link_collision_${hi}.stl`));
    }
    const checked = readUrdf(urdfRes.urdf, new Set(urdfRes.files.map(f => f.path)));
    assert.deepEqual(checked.issues, []);
    assert.equal(checked.model.links.length, 1);
  }

  const mjcfRes = exportMjcf(singleLinkTree, partMap, 'clevis_bot', [], { collisionMode: 'multi_convex' });
  assert.equal(mjcfRes.ok, true, mjcfRes.ok ? '' : mjcfRes.refusals.map(r => r.message).join('; '));
  if (mjcfRes.ok) {
    const geomMatches = mjcfRes.xml.match(/<geom name="l_link_collision_\d+" type="mesh" mesh="l_link_collision_\d+" group="3"\/>/g) ?? [];
    assert.equal(geomMatches.length, built.data.collision.hulls.length);
    const checkedMjcf = readMjcf(mjcfRes.xml, new Set(mjcfRes.files.map(f => f.path)));
    assert.deepEqual(checkedMjcf.issues, []);
    assert.equal(checkedMjcf.model.bodies.length, 1);
  }

  const usdRes = exportUsd(singleLinkTree, partMap, 'clevis_bot', [], { collisionMode: 'multi_convex' });
  assert.equal(usdRes.ok, true, usdRes.ok ? '' : usdRes.refusals.map(r => r.message).join('; '));
  if (usdRes.ok) {
    const primMatches = usdRes.usda.match(/def Mesh "collision_\d+"/g) ?? [];
    assert.equal(primMatches.length, built.data.collision.hulls.length);
  }

  const sdfRes = exportSdf(singleLinkTree, partMap, 'clevis_bot', [], { collisionMode: 'multi_convex' });
  assert.equal(sdfRes.ok, true, sdfRes.ok ? '' : sdfRes.refusals.map(r => r.message).join('; '));
  if (sdfRes.ok) {
    const sdfMatches = sdfRes.sdf.match(/<collision name="collision_\d+">/g) ?? [];
    assert.equal(sdfMatches.length, built.data.collision.hulls.length);
  }

  // Fail-closed admission guards
  assert.throws(() => decomposeMeshToMultiConvex(new Float64Array([NaN, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]), new Uint32Array([0, 1, 2, 0, 1, 3, 1, 2, 3, 2, 0, 3])));
  assert.throws(() => decomposeMeshToMultiConvex(lMesh.positions, new Uint32Array([0, 1, 99999, 0, 1, 2, 1, 2, 3, 2, 0, 3])));
  assert.throws(() => decomposeMeshToMultiConvex(lMesh.positions, lMesh.indices, { maxHulls: 0 }));
  assert.throws(() => decomposeMeshToMultiConvex(lMesh.positions, lMesh.indices, { maxHulls: 1.5 }));
  assert.throws(() => decomposeMeshToMultiConvex(lMesh.positions, lMesh.indices, { concavityThreshold: -0.01 }));
  assert.throws(() => decomposeMeshToMultiConvex(lMesh.positions, lMesh.indices, { concavityThreshold: 1.0 }));
  const badExport = exportUrdf(singleLinkTree, partMap, 'clevis_bot', { collisionMode: 'bogus' as never });
  assert.equal(badExport.ok, false);
});

test('#3459 R2 regression: multi_convex normalizes mixed-winding disjoint shells independently and excludes enclosed negative-volume void cavities', () => {
  // CE-2a: Big CCW L-bracket (+108,000 mm^3) + disjoint small CW L-bracket (-13,500 mm^3 at x+150)
  const bigL = evaluateDoc(
    makePolygonExtrudeDoc([[0, 0], [100, 0], [100, 20], [20, 20], [20, 100], [0, 100]], 30),
    0,
  );
  const smallL = evaluateDoc(
    makePolygonExtrudeDoc([[0, 0], [50, 0], [50, 10], [10, 10], [10, 50], [0, 50]], 15),
    0,
  );
  assert.equal(bigL.ok, true);
  assert.equal(smallL.ok, true);
  if (!bigL.ok || !smallL.ok) return;

  const pA = bigL.bodies[0].mesh.positions;
  const iA = bigL.bodies[0].mesh.indices;
  const pB = smallL.bodies[0].mesh.positions;
  const iB = smallL.bodies[0].mesh.indices;
  const nvA = pA.length / 3;
  const mixedPos = new Float64Array(pA.length + pB.length);
  mixedPos.set(pA, 0);
  for (let i = 0; i < pB.length; i += 3) {
    mixedPos[pA.length + i] = pB[i] + 150;
    mixedPos[pA.length + i + 1] = pB[i + 1];
    mixedPos[pA.length + i + 2] = pB[i + 2];
  }
  // Reverse winding on small L so it is CW (-13,500 mm^3) while big L is CCW (+108,000 mm^3)
  const mixedIdx = new Uint32Array(iA.length + iB.length);
  mixedIdx.set(iA, 0);
  for (let i = 0; i < iB.length; i += 3) {
    mixedIdx[iA.length + i] = iB[i] + nvA;
    mixedIdx[iA.length + i + 1] = iB[i + 2] + nvA;
    mixedIdx[iA.length + i + 2] = iB[i + 1] + nvA;
  }
  const mixedDecomp = decomposeMeshToMultiConvex(mixedPos, mixedIdx, { maxHulls: 8, concavityThreshold: 0.02 });
  assertNear(mixedDecomp.sourceVolume, 108000 + 13500, 1e-2, 'mixed-winding sourceVolume');
  assert.equal(mixedDecomp.hulls.length, 4, `expected 4 hulls (2 per L-bracket), got ${mixedDecomp.hulls.length}`);
  assert.ok(
    mixedDecomp.volumeOverestimation <= 0.05,
    `mixed-winding multi_convex over-estimation must be <= 5% (got ${(mixedDecomp.volumeOverestimation * 100).toFixed(2)}%)`,
  );
  // Both cavities must stay strictly outside all 4 hulls
  assert.equal(mixedDecomp.hulls.some(h => isPointInsideConvexHull([60, 60, 15], h, 1e-4)), false);
  assert.equal(mixedDecomp.hulls.some(h => isPointInsideConvexHull([180, 30, 7.5], h, 1e-4)), false);

  // CE-2b: Hollow box with enclosed void (outer 100^3 CCW + inner 60^3 CW centered at [20..80]^3)
  const outerBox = evaluateDoc(makeBoxDoc(100, 100, 100), 0);
  const innerBox = evaluateDoc(makeBoxDoc(60, 60, 60), 0);
  assert.equal(outerBox.ok, true);
  assert.equal(innerBox.ok, true);
  if (!outerBox.ok || !innerBox.ok) return;

  const pOut = outerBox.bodies[0].mesh.positions;
  const iOut = outerBox.bodies[0].mesh.indices;
  const pIn = innerBox.bodies[0].mesh.positions;
  const iIn = innerBox.bodies[0].mesh.indices;
  const nvOut = pOut.length / 3;
  const hollowPos = new Float64Array(pOut.length + pIn.length);
  hollowPos.set(pOut, 0);
  for (let i = 0; i < pIn.length; i += 3) {
    hollowPos[pOut.length + i] = pIn[i] + 20;
    hollowPos[pOut.length + i + 1] = pIn[i + 1] + 20;
    hollowPos[pOut.length + i + 2] = pIn[i + 2] + 20;
  }
  // Flip inner box winding to CW (negative volume enclosed void)
  const hollowIdx = new Uint32Array(iOut.length + iIn.length);
  hollowIdx.set(iOut, 0);
  for (let i = 0; i < iIn.length; i += 3) {
    hollowIdx[iOut.length + i] = iIn[i] + nvOut;
    hollowIdx[iOut.length + i + 1] = iIn[i + 2] + nvOut;
    hollowIdx[iOut.length + i + 2] = iIn[i + 1] + nvOut;
  }
  const hollowDecomp = decomposeMeshToMultiConvex(hollowPos, hollowIdx, { maxHulls: 8, concavityThreshold: 0.02 });
  assert.equal(hollowDecomp.hulls.length, 1, 'enclosed negative-volume void shell must NOT be emitted as a separate solid hull');
  assert.ok(
    hollowDecomp.totalHullVolume <= hollowDecomp.singleHullVolume * (1 + 1e-9),
    `totalHullVolume (${hollowDecomp.totalHullVolume}) must never exceed singleHullVolume (${hollowDecomp.singleHullVolume})`,
  );
  assertNear(hollowDecomp.sourceVolume, 1000000 - 216000, 1e-1, 'hollow box net solid volume');
});
