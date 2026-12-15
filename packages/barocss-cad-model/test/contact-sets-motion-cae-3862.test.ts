import test from 'node:test';
import assert from 'node:assert/strict';
import {
  type Brep,
} from '@barocss/cad';
import {
  booleanAnalytic,
  faceGeometry,
} from '@barocss/cad/brep';
import {
  generateHexBoxFeaMesh,
  parseMotionLoadCaseJson,
  serializeMotionLoadCaseJson,
  solveMotionLoadCaseStaticFea,
  evaluateMotionStudyFatigue,
} from '@barocss/cad-cae';
import {
  addContactPair,
  disableContactSets,
  enableContactSets,
  listContactSets,
  removeContactPair,
  resolveActiveContactPairs,
} from '../src/assembly/contactSets';
import {
  buildMotionLoadCaseFromContactStudy,
  extractDocContactBodies,
  solveCamFollowerContactSweep,
  solveContactStopSweep,
} from '../src/assembly/contactSolver';
import type { MechanismBody, MechanismJoint } from '../src/assembly/mechanismSolver';
import { cadCommandRegistry } from '../src/commands/commandRegistry';
import { validateDocumentContactSets } from '../src/doc/contactSets';
import { withNode } from '../src/doc/graph';
import { emptyDoc, type StudioDoc } from '../src/doc/types';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { partBreps } from '../src/engine/evaluate';

function buildRectBrep(x0: number, x1: number, y0: number, y1: number, height: number, id = 'rect'): Brep {
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [x0, y0], max: [x1, y1] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height });
  const breps = partBreps(doc);
  assert.ok(breps.length >= 1, `Failed to build rect brep ${id}`);
  return breps[0].brep;
}

function buildCylinderBrep(cx: number, cy: number, radius: number, height: number): Brep {
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [cx, cy], radius });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height });
  const breps = partBreps(doc);
  assert.ok(breps.length >= 1, 'Failed to build cylinder brep');
  return breps[0].brep;
}

function buildSlottedPlateBrep(
  plateW: number,
  plateD: number,
  slotHalfLen: number,
  slotRadius: number,
  height: number,
): Brep {
  const hw = plateW / 2;
  const hd = plateD / 2;
  const plate = buildRectBrep(-hw, hw, -hd, hd, height, 'plate');
  const midSlot = buildRectBrep(-slotHalfLen, slotHalfLen, -slotRadius, slotRadius, height + 2, 'slot_mid');
  const rightEnd = buildCylinderBrep(slotHalfLen, 0, slotRadius, height + 2);
  const leftEnd = buildCylinderBrep(-slotHalfLen, 0, slotRadius, height + 2);
  const slot1 = booleanAnalytic(midSlot, rightEnd, 'union', { id: 'slot_u1' });
  const slotTool = booleanAnalytic(slot1, leftEnd, 'union', { id: 'slot_tool' });
  return booleanAnalytic(plate, slotTool, 'difference', { id: 'slotted_plate' });
}

/**
 * Build a true 3D B-Rep solid for a smooth harmonic-lift cam via parametric equation-curve sketch:
 *   r(phi) = baseRadius + 0.5 * lift * (1 - cos(phi))
 * Convex whenever baseRadius >= lift (here baseRadius=20, lift=10 => r + r'' = 25 > 0 everywhere).
 */
function buildHarmonicNurbsCamBrep(baseRadius: number, lift: number, height: number): Brep {
  let doc = emptyDoc();
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'equation-curve',
    mode: 'parametric',
    xExpr: `(${baseRadius} + ${0.5 * lift} * (1 - cos(t))) * cos(t)`,
    yExpr: `(${baseRadius} + ${0.5 * lift} * (1 - cos(t))) * sin(t)`,
    tMin: 0,
    tMax: 2 * Math.PI,
    rangeUnit: 'rad',
    samples: 64,
    close: 'none',
  });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height });
  const breps = partBreps(doc);
  assert.ok(breps.length >= 1, 'Failed to build harmonic NURBS cam brep');
  return breps[0].brep;
}

function makeSimplePartDoc(kind: 'box' | 'cyl'): StudioDoc {
  let d = emptyDoc();
  if (kind === 'box') {
    d = withNode(d, { kind: 'sketch', profile: 'rectangle', min: [-10, -5], max: [10, 5] });
  } else {
    d = withNode(d, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 5 });
  }
  d = withNode(d, { kind: 'extrude', sketch: 0, height: 10 });
  return d;
}

function makeAssemblyDoc(): StudioDoc {
  const armDoc = makeSimplePartDoc('box');
  const pinDoc = makeSimplePartDoc('cyl');
  const baseDoc = makeSimplePartDoc('box');
  return {
    ...emptyDoc(),
    instances: [
      { id: 'arm', name: 'Arm', doc: armDoc, position: [0, 0, 0], rotation: [0, 0, 0] },
      { id: 'stop_pin', name: 'Stop Pin', doc: pinDoc, position: [50, 25, 0], rotation: [0, 0, 0], grounded: true },
      { id: 'frame', name: 'Frame', doc: baseDoc, position: [0, -30, 0], rotation: [0, 0, 0], grounded: true },
    ],
  };
}

test('#3862 Part 1: Contact Sets schema, CRUD, allComponents, Safe Save round-trip, validation & command registry', async () => {
  const asm = makeAssemblyDoc();

  // Enable & add explicit pair
  const enabledRes = enableContactSets(asm, { enabled: true, clearanceMm: 0.05, frictionCoefficient: 0.12 });
  assert.equal(enabledRes.ok, true);
  if (!enabledRes.ok) return;

  const added1 = addContactPair(enabledRes.doc, 'stop_pin', 'arm');
  assert.equal(added1.ok, true);
  if (!added1.ok) return;
  assert.equal(added1.added, true);
  assert.deepEqual(added1.pair, ['arm', 'stop_pin']);

  // Symmetric duplicate is idempotent (added: false)
  const addedDup = addContactPair(added1.doc, 'arm', 'stop_pin');
  assert.equal(addedDup.ok, true);
  if (!addedDup.ok) return;
  assert.equal(addedDup.added, false);
  assert.equal(addedDup.summary.pairs.length, 1);

  // Self-pair & unknown occurrence are refused deterministically
  const selfRes = addContactPair(added1.doc, 'arm', 'arm');
  assert.equal(selfRes.ok, false);
  if (!selfRes.ok) assert.equal(selfRes.code, 'CONTACT_SET_SELF_PAIR');

  const unknownRes = addContactPair(added1.doc, 'arm', 'ghost_part');
  assert.equal(unknownRes.ok, false);
  if (!unknownRes.ok) assert.equal(unknownRes.code, 'CONTACT_SET_UNKNOWN_OCCURRENCE');

  // Prototype-pollution guard
  const protoRes = addContactPair(added1.doc, '__proto__', 'arm');
  assert.equal(protoRes.ok, false);
  if (!protoRes.ok) assert.equal(protoRes.code, 'CONTACT_SET_INVALID');

  // Safe Save round-trip preserves contactSets
  const encoded = encodeStudioFile(added1.doc);
  const parsed = await readStudioFile(encoded);
  assert.ok('doc' in parsed, `Safe Save reload failed: ${'error' in parsed ? parsed.error : ''}`);
  assert.deepEqual(parsed.doc.contactSets, added1.doc.contactSets);

  // Corrupt contactSets rejected by Layer-0 validator & Safe Save
  const corruptDoc: StudioDoc = {
    ...asm,
    contactSets: { enabled: true, pairs: [['arm', 'arm']] },
  };
  assert.ok(validateDocumentContactSets(corruptDoc).some(f => f.code === 'CONTACT_SET_SELF_PAIR'));
  assert.throws(() => encodeStudioFile(corruptDoc));

  // allComponents mode resolves all C(3, 2) = 3 unordered pairs
  const allRes = enableContactSets(added1.doc, { enabled: true, allComponents: true });
  assert.equal(allRes.ok, true);
  if (!allRes.ok) return;
  assert.deepEqual(resolveActiveContactPairs(allRes.doc), [
    ['arm', 'frame'],
    ['arm', 'stop_pin'],
    ['frame', 'stop_pin'],
  ]);

  // Disabled contactSets returns zero active pairs while preserving saved pairs
  const disabledDoc = disableContactSets(added1.doc);
  assert.deepEqual(resolveActiveContactPairs(disabledDoc), []);
  assert.equal(listContactSets(disabledDoc).pairs.length, 1);

  // Remove pair
  const removed = removeContactPair(added1.doc, 'stop_pin', 'arm');
  assert.equal(removed.ok, true);
  if (!removed.ok) return;
  assert.equal(removed.removed, true);
  assert.equal(removed.summary.pairs.length, 0);

  // Extract contact bodies from assembly doc
  const bodies = extractDocContactBodies(asm);
  assert.deepEqual(bodies.map(b => b.id).sort(), ['arm', 'frame', 'stop_pin']);

  // Unified command registry: contact.enable_sets, contact.add_pair, contact.list
  const cmdEnable = cadCommandRegistry.execute({ doc: asm }, 'contact.enable_sets', { enabled: true, clearanceMm: 0.02 });
  assert.equal(cmdEnable.ok, true);
  if (!cmdEnable.ok) return;
  const cmdAdd = cadCommandRegistry.execute({ doc: cmdEnable.doc }, 'contact.add_pair', { occurrenceA: 'arm', occurrenceB: 'stop_pin' });
  assert.equal(cmdAdd.ok, true);
  if (!cmdAdd.ok) return;
  const cmdList = cadCommandRegistry.execute({ doc: cmdAdd.doc }, 'contact.list', {});
  assert.equal(cmdList.ok, true);
  if (!cmdList.ok) return;
  assert.equal(cmdList.receipt?.enabled, true);
  assert.deepEqual(cmdList.receipt?.resolvedPairs, [['arm', 'stop_pin']]);
});

test('#3862 AC1a: Rotating arm + fixed cylindrical stop pin matches exact analytic stop angle (< 1e-4 rad) with zero penetration (<= 1e-6 mm^3)', () => {
  // Arm spans x in [0, 80], y in [-5, +5], z in [0, 10], hinged at origin (0, 0, 0) about +Z.
  // Stop pin is a fixed cylinder centered at (50, 25), radius r_p = 5, z in [0, 10].
  const halfH = 5;
  const pinX = 50;
  const pinY = 25;
  const pinR = 5;
  const armBrep = buildRectBrep(0, 80, -halfH, halfH, 10, 'arm');
  const pinBrep = buildCylinderBrep(pinX, pinY, pinR, 10);

  // Analytic exact stop angle: -pinX * sin(theta) + pinY * cos(theta) = halfH + pinR
  const distToPin = Math.hypot(pinX, pinY);
  const expectedStopRad = Math.atan2(pinY, pinX) - Math.asin((halfH + pinR) / distToPin);

  const bodies: MechanismBody[] = [
    { id: 'pin', grounded: true, position: [0, 0, 0], rotation: [0, 0, 0] },
    { id: 'arm', position: [0, 0, 0], rotation: [0, 0, 0] },
  ];
  const joints: MechanismJoint[] = [
    {
      id: 'hinge',
      kind: 'revolute',
      bodyA: 'pin',
      bodyB: 'arm',
      frameA: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
      frameB: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
      angleDeg: 0,
    },
  ];

  const res = solveContactStopSweep({
    bodies,
    joints,
    geometries: [
      { id: 'arm', brep: armBrep },
      { id: 'pin', brep: pinBrep },
    ],
    contactPairs: [['arm', 'pin']],
    driver: { jointId: 'hinge', parameter: 'angleDeg', start: 0, end: 60 },
    steps: 60,
    verifyInterferenceVolume: true,
  });

  assert.equal(res.ok, true);
  assert.equal(res.status, 'stopped');
  assert.equal(res.stopped, true);
  assert.ok(res.stopAngleRad !== undefined);

  const angularErrRad = Math.abs(res.stopAngleRad! - expectedStopRad);
  assert.ok(
    angularErrRad < 1e-4,
    `Expected stop angle ${expectedStopRad.toFixed(7)} rad within 1e-4 rad, got ${res.stopAngleRad!.toFixed(7)} rad (err=${angularErrRad.toExponential(3)})`,
  );
  assert.ok(
    res.interferenceVolumeMm3 <= 1e-6,
    `Expected zero penetration (<= 1e-6 mm^3), got ${res.interferenceVolumeMm3} mm^3`,
  );
  assert.ok(res.signedClearanceMm >= -1e-7);

  // Verify exact contact normal aligns with arm top face outward normal (-sin(theta), cos(theta), 0)
  assert.ok(res.contactNormal !== null);
  const expectedNormal: [number, number, number] = [-Math.sin(expectedStopRad), Math.cos(expectedStopRad), 0];
  const normalDot =
    res.contactNormal![0] * expectedNormal[0]
    + res.contactNormal![1] * expectedNormal[1]
    + res.contactNormal![2] * expectedNormal[2];
  assert.ok(Math.abs(normalDot - 1) < 1e-4, `Contact normal misalignment: dot=${normalDot}`);

  // Also verify flush-height Plane <-> Plane contact: rotating arm tip corner (80, +5) hits fixed flat stop block (y >= 30, x in [50, 90])
  const stopBlockBrep = buildRectBrep(50, 90, 30, 45, 10, 'stop_block');
  // Tip corner (L=80, h=5) reaches y = 30 when 80*sin(theta) + 5*cos(theta) = 30
  const rCorner = Math.hypot(80, 5);
  const expectedBlockStopRad = Math.asin(30 / rCorner) - Math.atan2(5, 80);
  const blockRes = solveContactStopSweep({
    bodies: [
      { id: 'block', grounded: true, position: [0, 0, 0], rotation: [0, 0, 0] },
      { id: 'arm', position: [0, 0, 0], rotation: [0, 0, 0] },
    ],
    joints: [
      {
        id: 'hinge',
        kind: 'revolute',
        bodyA: 'block',
        bodyB: 'arm',
        frameA: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
        frameB: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
        angleDeg: 0,
      },
    ],
    geometries: [
      { id: 'arm', brep: armBrep },
      { id: 'block', brep: stopBlockBrep },
    ],
    contactPairs: [['arm', 'block']],
    driver: { jointId: 'hinge', parameter: 'angleDeg', start: 0, end: 60 },
    steps: 60,
    verifyInterferenceVolume: true,
  });
  assert.equal(blockRes.ok, true);
  assert.equal(blockRes.status, 'stopped');
  const blockAngErr = Math.abs(blockRes.stopAngleRad! - expectedBlockStopRad);
  assert.ok(blockAngErr < 1e-4, `Plane-plane stop angle error ${blockAngErr.toExponential(3)} >= 1e-4 rad`);
  assert.ok(blockRes.interferenceVolumeMm3 <= 1e-6, `Expected zero interference, got ${blockRes.interferenceVolumeMm3}`);
});

test('#3862 AC1b: Pin-in-slot assembly (strictly inside plate AABB) stops at exact semicircular slot end-cap (< 1e-4 mm) with zero penetration', () => {
  // Slotted plate: 80 x 40 x 10 plate with through-slot centered at origin, half-length 20 mm, end radius 6 mm.
  // Moving pin: radius 4 mm, height 10 mm, starts centered at (0, 0) INSIDE the plate's AABB!
  // Exact analytic stop displacement along +X: x* = 20 + (6 - 4) = 22.0 mm.
  const plateBrep = buildSlottedPlateBrep(80, 40, 20, 6, 10);
  const pinBrep = buildCylinderBrep(0, 0, 4, 10);

  // Confirm plate actually has internal cylindrical slot end-cap faces (analytic B-Rep, not polygonized!)
  const internalCyls = plateBrep.faces.filter((f) => {
    const g = faceGeometry(f);
    return g.kind === 'cylinder' && g.out === -1;
  });
  assert.ok(internalCyls.length >= 2, 'Expected at least 2 analytic internal cylindrical slot end-caps');

  const bodies: MechanismBody[] = [
    { id: 'plate', grounded: true, position: [0, 0, 0], rotation: [0, 0, 0] },
    { id: 'pin', position: [0, 0, 0], rotation: [0, 0, 0] },
  ];
  const joints: MechanismJoint[] = [
    {
      id: 'slot_slide',
      kind: 'slider',
      bodyA: 'plate',
      bodyB: 'pin',
      frameA: { origin: [0, 0, 0], xAxis: [0, 1, 0], zAxis: [1, 0, 0] },
      frameB: { origin: [0, 0, 0], xAxis: [0, 1, 0], zAxis: [1, 0, 0] },
      positionMm: 0,
    },
  ];

  const res = solveContactStopSweep({
    bodies,
    joints,
    geometries: [
      { id: 'plate', brep: plateBrep },
      { id: 'pin', brep: pinBrep },
    ],
    contactPairs: [['pin', 'plate']],
    driver: { jointId: 'slot_slide', parameter: 'positionMm', start: 0, end: 35 },
    steps: 35,
    verifyInterferenceVolume: true,
  });

  assert.equal(res.ok, true);
  assert.equal(res.status, 'stopped');
  assert.equal(res.stopped, true);
  const posErrMm = Math.abs(res.stopValue - 22.0);
  assert.ok(posErrMm < 1e-4, `Expected pin-slot stop at 22.0 mm within 1e-4 mm, got ${res.stopValue} mm (err=${posErrMm})`);
  assert.ok(res.interferenceVolumeMm3 <= 1e-6, `Expected zero interference, got ${res.interferenceVolumeMm3} mm^3`);
});

test('#3862 AC2a: Eccentric circular cam + inline roller follower 1-revolution sweep matches exact analytic lift curve with zero penetration', () => {
  // Cam: cylinder of radius Rc = 25 mm offset by eccentricity e = 8 mm along +Y in cam-local coordinates.
  // Roller follower: cylinder of radius Rf = 6 mm sliding along +Y (x = 0).
  // Exact analytic follower roller center height: y*(theta) = e*cos(theta) + sqrt((Rc + Rf)^2 - (e*sin(theta))^2).
  const Rc = 25;
  const e = 8;
  const Rf = 6;
  const camBrep = buildCylinderBrep(0, e, Rc, 10);
  const rollerBrep = buildCylinderBrep(0, 0, Rf, 10);

  const bodies: MechanismBody[] = [
    { id: 'ground', grounded: true, position: [0, 0, 0], rotation: [0, 0, 0] },
    { id: 'cam', position: [0, 0, 0], rotation: [0, 0, 0] },
    { id: 'follower', position: [0, 45, 0], rotation: [0, 0, 0] },
  ];
  const joints: MechanismJoint[] = [
    {
      id: 'cam_rev',
      kind: 'revolute',
      bodyA: 'ground',
      bodyB: 'cam',
      frameA: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
      frameB: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
      angleDeg: 0,
    },
    {
      id: 'fol_slide',
      kind: 'slider',
      bodyA: 'ground',
      bodyB: 'follower',
      frameA: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 1, 0] },
      frameB: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 1, 0] },
      positionMm: 45,
    },
  ];

  const sweep = solveCamFollowerContactSweep({
    bodies,
    joints,
    geometries: [
      { id: 'cam', brep: camBrep },
      { id: 'follower', brep: rollerBrep },
    ],
    camBodyId: 'cam',
    followerBodyId: 'follower',
    camJointId: 'cam_rev',
    followerJointId: 'fol_slide',
    followerParameter: 'positionMm',
    followerRange: [15, 50],
    camAngleRangeDeg: [0, 360],
    steps: 72,
    verifyInterferenceVolume: true,
  });

  assert.equal(sweep.ok, true);
  assert.equal(sweep.status, 'solved');
  assert.equal(sweep.steps.length, 73);
  assert.ok(sweep.maxInterferenceVolumeMm3 <= 1e-6, `Expected zero interference, got ${sweep.maxInterferenceVolumeMm3}`);

  let maxErrMm = 0;
  for (const st of sweep.steps) {
    const th = (st.camAngleDeg * Math.PI) / 180;
    const expectedY = e * Math.cos(th) + Math.sqrt((Rc + Rf) ** 2 - (e * Math.sin(th)) ** 2);
    const err = Math.abs(st.followerValue - expectedY);
    if (err > maxErrMm) maxErrMm = err;
  }
  assert.ok(maxErrMm < 1e-4, `Expected cam-follower lift curve error < 1e-4 mm, got ${maxErrMm} mm`);
  assert.ok(Math.abs(sweep.totalLift - 2 * e) < 1e-4, `Expected total lift ${2 * e} mm, got ${sweep.totalLift}`);
});

test('#3862 AC2b: Smooth NURBS harmonic-lift cam B-Rep + flat-faced follower 1-revolution sweep matches exact analytic support lift curve', () => {
  // Smooth convex NURBS cam: r(phi) = 20 + 5 * (1 - cos(phi)) (base=20, lift=10).
  // Flat-faced follower: 60 x 8 x 10 block with bottom contact face at local y = 0, sliding along +Y.
  const baseR = 20;
  const lift = 10;
  const camBrep = buildHarmonicNurbsCamBrep(baseR, lift, 10);
  const flatFollowerBrep = buildRectBrep(-30, 30, 0, 8, 10, 'flat_follower');

  // Exact analytic support height along +Y for convex harmonic cam rotated CCW by theta:
  // max_{phi in [0, 2pi]} (baseR + 0.5*lift*(1 - cos(phi))) * sin(phi + theta)
  const exactSupportHeight = (thetaRad: number): number => {
    let bestPhi = Math.PI / 2 - thetaRad;
    let bestVal = -Infinity;
    for (let k = 0; k < 720; k++) {
      const phi = (2 * Math.PI * k) / 720;
      const val = (baseR + 0.5 * lift * (1 - Math.cos(phi))) * Math.sin(phi + thetaRad);
      if (val > bestVal) {
        bestVal = val;
        bestPhi = phi;
      }
    }
    // Refine via 1D Newton on f'(phi) = 0
    let phi = bestPhi;
    for (let it = 0; it < 12; it++) {
      const r = baseR + 0.5 * lift * (1 - Math.cos(phi));
      const rp = 0.5 * lift * Math.sin(phi);
      const rpp = 0.5 * lift * Math.cos(phi);
      const s = Math.sin(phi + thetaRad);
      const c = Math.cos(phi + thetaRad);
      const fp = rp * s + r * c;
      const fpp = (rpp - r) * s + 2 * rp * c;
      if (Math.abs(fpp) < 1e-12) break;
      phi -= fp / fpp;
    }
    return (baseR + 0.5 * lift * (1 - Math.cos(phi))) * Math.sin(phi + thetaRad);
  };

  const bodies: MechanismBody[] = [
    { id: 'ground', grounded: true, position: [0, 0, 0], rotation: [0, 0, 0] },
    { id: 'cam', position: [0, 0, 0], rotation: [0, 0, 0] },
    { id: 'follower', position: [0, 40, 0], rotation: [0, 0, 0] },
  ];
  const joints: MechanismJoint[] = [
    {
      id: 'cam_rev',
      kind: 'revolute',
      bodyA: 'ground',
      bodyB: 'cam',
      frameA: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
      frameB: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
      angleDeg: 0,
    },
    {
      id: 'fol_slide',
      kind: 'slider',
      bodyA: 'ground',
      bodyB: 'follower',
      frameA: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 1, 0] },
      frameB: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 1, 0] },
      positionMm: 40,
    },
  ];

  const sweep = solveCamFollowerContactSweep({
    bodies,
    joints,
    geometries: [
      { id: 'cam', brep: camBrep },
      { id: 'follower', brep: flatFollowerBrep },
    ],
    camBodyId: 'cam',
    followerBodyId: 'follower',
    camJointId: 'cam_rev',
    followerJointId: 'fol_slide',
    followerParameter: 'positionMm',
    followerRange: [10, 45],
    camAngleRangeDeg: [0, 360],
    steps: 36,
  });

  assert.equal(sweep.ok, true);
  assert.equal(sweep.status, 'solved');

  let maxErrMm = 0;
  for (const st of sweep.steps) {
    const expected = exactSupportHeight((st.camAngleDeg * Math.PI) / 180);
    const err = Math.abs(st.followerValue - expected);
    if (err > maxErrMm) maxErrMm = err;
  }
  assert.ok(maxErrMm < 0.02, `Expected NURBS cam lift error < 0.02 mm across 360 deg, got ${maxErrMm} mm`);
  assert.ok(Math.abs(sweep.totalLift - lift) < 0.02, `Expected total lift ${lift} mm, got ${sweep.totalLift}`);
});

test('#3862 AC3: Motion Load Case CAE serialization -> static 3D FEA & variable-amplitude Rainflow fatigue', () => {
  // Part A: Contact-stop rotating arm -> static equilibrium reaction -> @barocss/cad-cae 3D static FEA
  const armBrep = buildRectBrep(0, 80, -5, 5, 10, 'arm');
  const pinBrep = buildCylinderBrep(50, 25, 5, 10);
  const hingeJoint: MechanismJoint = {
    id: 'hinge',
    kind: 'revolute',
    bodyA: 'pin',
    bodyB: 'arm',
    frameA: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
    frameB: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
    angleDeg: 0,
  };
  const stopSweep = solveContactStopSweep({
    bodies: [
      { id: 'pin', grounded: true, position: [0, 0, 0], rotation: [0, 0, 0] },
      { id: 'arm', position: [0, 0, 0], rotation: [0, 0, 0] },
    ],
    joints: [hingeJoint],
    geometries: [
      { id: 'arm', brep: armBrep },
      { id: 'pin', brep: pinBrep },
    ],
    contactPairs: [['arm', 'pin']],
    driver: { jointId: 'hinge', parameter: 'angleDeg', start: 0, end: 60 },
    steps: 48,
  });
  assert.equal(stopSweep.ok, true);

  const builtStopCase = buildMotionLoadCaseFromContactStudy({
    kind: 'contact-stop',
    sweep: stopSweep,
    targetBodyId: 'arm',
    supportJoint: hingeJoint,
    actuatorLoad: 5000, // 5000 N*mm driving torque
    frictionCoefficient: 0.05,
  });
  assert.equal(builtStopCase.ok, true);
  assert.ok(builtStopCase.loadCase !== null);
  assert.ok(builtStopCase.loadCase!.peakContactForceN > 50, 'Expected substantial contact normal force');
  assert.ok(builtStopCase.loadCase!.netForceImbalanceN < 1e-6, 'Expected exact static equilibrium');

  // JSON serialization round-trip into @barocss/cad-cae
  const serialized = serializeMotionLoadCaseJson(builtStopCase.loadCase!);
  const reloaded = parseMotionLoadCaseJson(serialized);
  assert.equal(reloaded.ok, true);
  if (!reloaded.ok) return;

  // Solve 3D static structural FEA on the arm's local-frame hexahedral mesh (hinge face minX fixed)
  const boxMesh = generateHexBoxFeaMesh([[0, -5, 0], [80, 5, 10]], [8, 2, 2]);
  const feaRes = solveMotionLoadCaseStaticFea(reloaded.loadCase, boxMesh.mesh, {
    material: 'aluminum-6061',
    constraints: boxMesh.boundaryNodes.minX.map(nodeIndex => ({ nodeIndex })),
    loadSelection: 'contact-only',
    distributionRadiusMM: 6,
    formulation: 'sri',
  });
  assert.equal(feaRes.ok, true, `Static FEA failed: ${feaRes.ok ? '' : feaRes.error}`);
  if (!feaRes.ok) return;
  assert.equal(feaRes.fea.converged, true);
  assert.ok(feaRes.fea.maxVonMisesMPa > 0);
  assert.ok(feaRes.fea.maxDisplacementMM > 0);

  // Part B: Cam-follower 1-rev peak reaction -> Rainflow / Palmgren-Miner variable-amplitude fatigue
  const camBrep = buildCylinderBrep(0, 8, 25, 10);
  const rollerBrep = buildCylinderBrep(0, 0, 6, 10);
  const camJoint: MechanismJoint = {
    id: 'cam_rev',
    kind: 'revolute',
    bodyA: 'ground',
    bodyB: 'cam',
    frameA: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
    frameB: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
    angleDeg: 0,
  };
  const folJoint: MechanismJoint = {
    id: 'fol_slide',
    kind: 'slider',
    bodyA: 'ground',
    bodyB: 'follower',
    frameA: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 1, 0] },
    frameB: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 1, 0] },
    positionMm: 45,
  };
  const camSweep = solveCamFollowerContactSweep({
    bodies: [
      { id: 'ground', grounded: true, position: [0, 0, 0], rotation: [0, 0, 0] },
      { id: 'cam', position: [0, 0, 0], rotation: [0, 0, 0] },
      { id: 'follower', position: [0, 45, 0], rotation: [0, 0, 0] },
    ],
    joints: [camJoint, folJoint],
    geometries: [
      { id: 'cam', brep: camBrep },
      { id: 'follower', brep: rollerBrep },
    ],
    camBodyId: 'cam',
    followerBodyId: 'follower',
    camJointId: 'cam_rev',
    followerJointId: 'fol_slide',
    followerParameter: 'positionMm',
    followerRange: [15, 50],
    steps: 36,
  });
  assert.equal(camSweep.ok, true);

  const camLoads = buildMotionLoadCaseFromContactStudy(
    {
      kind: 'cam-follower',
      sweep: camSweep,
      targetBodyId: 'follower',
      camBodyId: 'cam',
      followerBodyId: 'follower',
      camJoint,
      followerJoint: folJoint,
      springPreloadN: 120,
      springStiffnessNPerMm: 20,
      followerMassKg: 0.25,
      camAngularSpeedRadPerS: 25,
      frictionCoefficient: 0.05,
    },
    { selectionMode: 'peak-contact' },
  );
  assert.equal(camLoads.ok, true);
  assert.ok(camLoads.loadCase !== null);
  assert.equal(camLoads.contactForceHistoryN.length, 37);
  assert.ok(camLoads.loadCase!.netForceImbalanceN < 1e-6);
  const maxHist = Math.max(...camLoads.contactForceHistoryN);
  assert.ok(Math.abs(camLoads.loadCase!.peakContactForceN - maxHist) < 1e-9);

  // Feed cyclic contact force history directly into @barocss/cad-cae Rainflow fatigue engine
  const fatigueRes = evaluateMotionStudyFatigue({
    targetBodyId: 'follower',
    loadHistoryN: camLoads.contactForceHistoryN,
    stressPerNewtonMPa: 0.35,
    stressConcentrationKt: 1.4,
    ultimateStrengthMPa: 550,
    basquinStrengthCoeffMPa: 900,
    basquinExponentB: -0.09,
    enduranceLimitMPa: 40,
    meanStressCorrection: 'goodman',
  });
  assert.equal(fatigueRes.ok, true);
  if (!fatigueRes.ok) return;
  assert.ok(fatigueRes.fatigue.rainflow.cycles.length > 0);
  assert.ok(fatigueRes.fatigue.damagePerBlock > 0 && Number.isFinite(fatigueRes.fatigue.damagePerBlock));
  assert.ok(fatigueRes.fatigue.blocksToFailure > 0 && Number.isFinite(fatigueRes.fatigue.blocksToFailure));
});

test('#3862 AC4: Non-finite/degenerate inputs, initial penetration & non-contacting pairs return deterministic diagnostics with zero uncaught exceptions', () => {
  const armBrep = buildRectBrep(0, 40, -5, 5, 10, 'arm');
  const farPinBrep = buildCylinderBrep(200, 200, 5, 10);
  const overlappingPinBrep = buildCylinderBrep(20, 0, 5, 10);

  const bodies: MechanismBody[] = [
    { id: 'pin', grounded: true, position: [0, 0, 0], rotation: [0, 0, 0] },
    { id: 'arm', position: [0, 0, 0], rotation: [0, 0, 0] },
  ];
  const joints: MechanismJoint[] = [
    {
      id: 'hinge',
      kind: 'revolute',
      bodyA: 'pin',
      bodyB: 'arm',
      frameA: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
      frameB: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
      angleDeg: 0,
    },
  ];

  // 1. Non-finite driver range
  const nanRes = solveContactStopSweep({
    bodies,
    joints,
    geometries: [
      { id: 'arm', brep: armBrep },
      { id: 'pin', brep: farPinBrep },
    ],
    contactPairs: [['arm', 'pin']],
    driver: { jointId: 'hinge', parameter: 'angleDeg', start: Number.NaN, end: 45 },
  });
  assert.equal(nanRes.ok, false);
  assert.equal(nanRes.status, 'invalid');
  assert.ok(nanRes.diagnostics.some(d => d.code === 'NON_FINITE_INPUT'));

  // 2. Degenerate empty B-Rep
  const emptyBrep = { bodies: [], shells: [], faces: [], loops: [], coedges: [], edges: [], vertices: [] } as unknown as Brep;
  const degRes = solveContactStopSweep({
    bodies,
    joints,
    geometries: [
      { id: 'arm', brep: emptyBrep },
      { id: 'pin', brep: farPinBrep },
    ],
    contactPairs: [['arm', 'pin']],
    driver: { jointId: 'hinge', parameter: 'angleDeg', start: 0, end: 45 },
  });
  assert.equal(degRes.ok, false);
  assert.equal(degRes.status, 'invalid');
  assert.ok(degRes.diagnostics.some(d => d.code === 'DEGENERATE_GEOMETRY'));

  // 3. Non-contacting pair -> ok: true, status: 'no-contact', NO_CONTACT diagnostic
  const noContact = solveContactStopSweep({
    bodies,
    joints,
    geometries: [
      { id: 'arm', brep: armBrep },
      { id: 'pin', brep: farPinBrep },
    ],
    contactPairs: [['arm', 'pin']],
    driver: { jointId: 'hinge', parameter: 'angleDeg', start: 0, end: 90 },
    steps: 18,
  });
  assert.equal(noContact.ok, true);
  assert.equal(noContact.status, 'no-contact');
  assert.equal(noContact.stopped, false);
  assert.ok(noContact.signedClearanceMm > 100);
  assert.ok(noContact.diagnostics.some(d => d.code === 'NO_CONTACT'));

  // 4. Initial penetration -> ok: false, status: 'initial-penetration', INITIAL_PENETRATION diagnostic
  const initPen = solveContactStopSweep({
    bodies,
    joints,
    geometries: [
      { id: 'arm', brep: armBrep },
      { id: 'pin', brep: overlappingPinBrep },
    ],
    contactPairs: [['arm', 'pin']],
    driver: { jointId: 'hinge', parameter: 'angleDeg', start: 0, end: 45 },
  });
  assert.equal(initPen.ok, false);
  assert.equal(initPen.status, 'initial-penetration');
  assert.ok(initPen.diagnostics.some(d => d.code === 'INITIAL_PENETRATION'));

  // 5. Disabled document contactSets -> deterministic CONTACT_SETS_DISABLED diagnostic
  const disabledDoc = disableContactSets(makeAssemblyDoc());
  const disRes = solveContactStopSweep({
    bodies,
    joints,
    geometries: [
      { id: 'arm', brep: armBrep },
      { id: 'pin', brep: farPinBrep },
    ],
    doc: disabledDoc,
    driver: { jointId: 'hinge', parameter: 'angleDeg', start: 0, end: 45 },
  });
  assert.equal(disRes.ok, true);
  assert.equal(disRes.status, 'disabled');
  assert.ok(disRes.diagnostics.some(d => d.code === 'CONTACT_SETS_DISABLED'));

  // 6. Non-finite cam-follower & CAE bridge inputs return deterministic errors without throwing
  const badCam = solveCamFollowerContactSweep({
    bodies,
    joints,
    geometries: [
      { id: 'arm', brep: armBrep },
      { id: 'pin', brep: farPinBrep },
    ],
    camBodyId: 'arm',
    followerBodyId: 'pin',
    camJointId: 'hinge',
    followerJointId: 'hinge',
    followerParameter: 'positionMm',
    followerRange: [Number.NEGATIVE_INFINITY, 10],
  });
  assert.equal(badCam.ok, false);
  assert.equal(badCam.status, 'invalid');

  const badJson = parseMotionLoadCaseJson('{"schemaVersion": 1, "targetBodyId": "arm"}');
  assert.equal(badJson.ok, false);

  const badFatigue = evaluateMotionStudyFatigue({
    targetBodyId: 'arm',
    loadHistoryN: [100, Number.NaN, 50],
    stressPerNewtonMPa: 0.2,
    ultimateStrengthMPa: 500,
    basquinStrengthCoeffMPa: 800,
    basquinExponentB: -0.09,
  });
  assert.equal(badFatigue.ok, false);
});
