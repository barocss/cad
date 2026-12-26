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
  evaluateBrepContactPair,
  extractDocContactBodies,
  prepareContactBody,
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
import { rotationMatrix } from '../src/engine/placement';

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

test('#3862 [8] peer-review hardening: endpoint inertial accel (360° & partial), NURBS near-side normal filter, cam doc pair filter, friction+cylindrical equilibrium, stale disable & cyclic WeakSet', () => {
  const idMat = [1, 0, 0, 0, 1, 0, 0, 0, 1] as const;

  // 1. Inertial force at 0° & 360° on periodic 360° sweep (must NOT be 4x too large!) AND partial [0, 90]° sweep (no wrap spike!)
  const makeCamJoint = (): MechanismJoint => ({
    id: 'j_cam',
    kind: 'revolute',
    bodyA: 'frame',
    bodyB: 'cam',
    frameA: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
    frameB: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
  });
  const makeFolJoint = (): MechanismJoint => ({
    id: 'j_fol',
    kind: 'slider',
    bodyA: 'frame',
    bodyB: 'follower',
    frameA: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 1, 0] },
    frameB: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 1, 0] },
  });
  const mkPoses = (y: number) => [
    { id: 'frame', position: [0, 0, 0] as [number, number, number], rotation: [0, 0, 0] as [number, number, number], matrix: idMat },
    { id: 'cam', position: [0, 0, 0] as [number, number, number], rotation: [0, 0, 0] as [number, number, number], matrix: idMat },
    { id: 'follower', position: [0, y, 0] as [number, number, number], rotation: [0, 0, 0] as [number, number, number], matrix: idMat },
  ];

  // s(theta) = 20 + 5 * (1 - cos(theta)) => s''(theta) = 5 * cos(theta) mm/rad^2
  // At m = 2 kg, omega = 10 rad/s => F_inertial(0°) = 2 * (5 * 100 * 1e-3) = 1.0 N (spring = 10 N => total = 11.0 N)
  const buildHarmonicSweep = (degStart: number, degEnd: number, stepsCount: number) => {
    const steps = [];
    for (let i = 0; i <= stepsCount; i++) {
      const deg = degStart + ((degEnd - degStart) * i) / stepsCount;
      const rad = (deg * Math.PI) / 180;
      const y = 20 + 5 * (1 - Math.cos(rad));
      steps.push({
        stepIndex: i,
        camAngleDeg: deg,
        followerValue: y,
        contactPoint: [0, y, 5] as [number, number, number],
        contactNormal: [0, 1, 0] as [number, number, number],
        pressureAngleDeg: 0,
        signedClearanceMm: 0,
        poses: mkPoses(y),
      });
    }
    return {
      ok: true,
      status: 'solved' as const,
      steps,
      minFollowerValue: Math.min(...steps.map(s => s.followerValue)),
      maxFollowerValue: Math.max(...steps.map(s => s.followerValue)),
      totalLift: Math.max(...steps.map(s => s.followerValue)) - Math.min(...steps.map(s => s.followerValue)),
      maxPressureAngleDeg: 0,
      maxInterferenceVolumeMm3: 0,
      diagnostics: [],
    };
  };

  const fullSweep = buildHarmonicSweep(0, 360, 72);
  const fullLc = buildMotionLoadCaseFromContactStudy({
    kind: 'cam-follower',
    sweep: fullSweep,
    targetBodyId: 'follower',
    camBodyId: 'cam',
    followerBodyId: 'follower',
    camJoint: makeCamJoint(),
    followerJoint: makeFolJoint(),
    springPreloadN: 10,
    springStiffnessNPerMm: 0,
    followerMassKg: 2,
    camAngularSpeedRadPerS: 10,
  });
  assert.equal(fullLc.ok, true);
  // Exact at 0° and 360°: 10 + 1.0 = 11.0 N (previously 10 + 4.0 = 14.0 N!)
  assert.ok(Math.abs(fullLc.contactForceHistoryN[0] - 11.0) < 0.02, `0° force expected ~11.0 N, got ${fullLc.contactForceHistoryN[0]}`);
  assert.ok(Math.abs(fullLc.contactForceHistoryN[72] - 11.0) < 0.02, `360° force expected ~11.0 N, got ${fullLc.contactForceHistoryN[72]}`);

  // Partial [0, 90]° sweep: at 90°, s''(90°) = 0 => force = 10.0 N (no bogus wrap spike from 90°->0°!)
  const partialSweep = buildHarmonicSweep(0, 90, 18);
  const partialLc = buildMotionLoadCaseFromContactStudy({
    kind: 'cam-follower',
    sweep: partialSweep,
    targetBodyId: 'follower',
    camBodyId: 'cam',
    followerBodyId: 'follower',
    camJoint: makeCamJoint(),
    followerJoint: makeFolJoint(),
    springPreloadN: 10,
    springStiffnessNPerMm: 0,
    followerMassKg: 2,
    camAngularSpeedRadPerS: 10,
  });
  assert.equal(partialLc.ok, true);
  assert.ok(Math.abs(partialLc.contactForceHistoryN[0] - 11.0) < 0.05, `partial 0° expected ~11.0 N, got ${partialLc.contactForceHistoryN[0]}`);
  assert.ok(Math.abs(partialLc.contactForceHistoryN[18] - 10.0) < 0.15, `partial 90° expected ~10.0 N (no wrap spike), got ${partialLc.contactForceHistoryN[18]}`);

  // 2. evalNurbsVsPlane opposing-normal filter: penetrating flat follower MUST hit near top wall, NOT far bottom wall!
  // Analytic max Y of r(t) = 25 - 5*cos(t) is y_max = (25 - 5*c)*sqrt(1 - c^2) ≈ 25.4775 mm at c = (25 - sqrt(825))/20.
  const cMax = (25 - Math.sqrt(825)) / 20;
  const yMaxCam = (25 - 5 * cMax) * Math.sqrt(1 - cMax * cMax);
  const nurbsCamBrep = buildHarmonicNurbsCamBrep(20, 10, 10);
  const flatPlateBrep = buildRectBrep(-25, 25, 0, 8, 10, 'flat_fol');
  const prepCam = prepareContactBody('cam', nurbsCamBrep)!;
  const prepFlat = prepareContactBody('fol', flatPlateBrep)!;
  // Place flat follower bottom face (y_local = 0, normal -Y) 1.5 mm inside top of cam (~48+ mm above far bottom wall)
  const penEval = evaluateBrepContactPair(
    prepCam,
    { position: [0, 0, 0], matrix: idMat },
    prepFlat,
    { position: [0, yMaxCam - 1.5, 0], matrix: idMat },
  );
  assert.equal(penEval.penetrating, true);
  assert.ok(penEval.contactPoint[1] > 15, `must pick NEAR top NURBS cam wall (y>15), got y=${penEval.contactPoint[1]}`);
  assert.ok(Math.abs(penEval.signedClearanceMm - (-1.5)) < 0.15, `expected penetration ~-1.5 mm (not -2*R_cam), got ${penEval.signedClearanceMm}`);

  // 3. solveCamFollowerContactSweep respects doc.contactSets.pairs when allComponents === false
  const camCylBrep = buildCylinderBrep(0, 6, 18, 10);
  const rollerBrep = buildCylinderBrep(0, 0, 5, 10);
  const camBodies: MechanismBody[] = [
    { id: 'frame', grounded: true, position: [0, 0, 0], rotation: [0, 0, 0] },
    { id: 'cam', position: [0, 0, 0], rotation: [0, 0, 0] },
    { id: 'follower', position: [0, 35, 0], rotation: [0, 0, 0] },
  ];
  const camJoints: MechanismJoint[] = [makeCamJoint(), makeFolJoint()];
  const excludedDoc: StudioDoc = {
    ...emptyDoc(),
    contactSets: { enabled: true, allComponents: false, pairs: [['otherA', 'otherB']] },
  };
  const excludedRes = solveCamFollowerContactSweep({
    doc: excludedDoc,
    bodies: camBodies,
    joints: camJoints,
    geometries: [{ id: 'cam', brep: camCylBrep }, { id: 'follower', brep: rollerBrep }],
    camJointId: 'j_cam',
    followerJointId: 'j_fol',
    followerParameter: 'positionMm',
    camBodyId: 'cam',
    followerBodyId: 'follower',
    followerRange: [15, 45],
    steps: 4,
  });
  assert.equal(excludedRes.status, 'no-contact');
  assert.equal(excludedRes.diagnostics[0]?.code, 'NO_CONTACT');

  // 4. Contact-stop static torque equilibrium holds to < 1e-9 with friction mu=0.25 for BOTH revolute & cylindrical joints!
  const armBrep = buildRectBrep(0, 80, -4, 4, 10, 'arm_eq');
  const pinBrep = buildCylinderBrep(0, 0, 5, 10);
  const stopBodies: MechanismBody[] = [
    { id: 'frame', grounded: true, position: [0, 0, 0], rotation: [0, 0, 0] },
    { id: 'arm', position: [0, 0, 0], rotation: [0, 0, 0] },
    { id: 'pin', grounded: true, position: [50, 25, 0], rotation: [0, 0, 0] },
  ];
  const revJoint: MechanismJoint = {
    id: 'j_rev',
    kind: 'revolute',
    bodyA: 'frame',
    bodyB: 'arm',
    frameA: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
    frameB: { origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
  };
  const stopSweep = solveContactStopSweep({
    bodies: stopBodies,
    joints: [revJoint],
    geometries: [{ id: 'arm', brep: armBrep }, { id: 'pin', brep: pinBrep }],
    contactPairs: [['arm', 'pin']],
    driver: { jointId: 'j_rev', parameter: 'angleDeg', start: 0, end: 45 },
    steps: 18,
  });
  assert.equal(stopSweep.stopped, true);

  for (const jointKind of ['revolute', 'cylindrical'] as const) {
    const torqueNmm = 1200;
    const lcRes = buildMotionLoadCaseFromContactStudy({
      kind: 'contact-stop',
      sweep: stopSweep,
      targetBodyId: 'arm',
      supportJoint: { ...revJoint, kind: jointKind },
      actuatorLoad: torqueNmm,
      frictionCoefficient: 0.25,
    });
    assert.equal(lcRes.ok, true, `${jointKind} equilibrium must succeed`);
    const lc = lcRes.loadCase!;
    assert.ok(lc.netForceImbalanceN < 1e-9);
    const contactLoad = lc.worldLoads.find(l => l.kind === 'contact')!;
    const r = contactLoad.applicationPointMM;
    const f = contactLoad.forceN;
    // Z-axis torque = rx * fy - ry * fx must match actuatorLoad EXACTLY even with mu = 0.25!
    const resistingTorqueZ = Math.abs(r[0] * f[1] - r[1] * f[0]);
    assert.ok(
      Math.abs(resistingTorqueZ - torqueNmm) < 1e-6,
      `${jointKind} with mu=0.25 torque equilibrium mismatch: expected ${torqueNmm}, got ${resistingTorqueZ}`,
    );
  }

  // 5. disableContactSets succeeds even with stale deleted-instance pair & validateDocumentContactSets handles cyclic inst.doc
  const staleDoc: StudioDoc = {
    ...makeAssemblyDoc(),
    contactSets: { enabled: true, pairs: [['arm', 'deleted_part']] },
  };
  const disabledStale = disableContactSets(staleDoc);
  assert.equal(disabledStale.contactSets?.enabled, false);

  const cyclicDoc = { ...emptyDoc(), instances: [] as unknown[] } as unknown as Record<string, unknown>;
  (cyclicDoc.instances as unknown[]).push({ id: 'self', name: 'Self', doc: cyclicDoc, position: [0, 0, 0], rotation: [0, 0, 0] });
  assert.doesNotThrow(() => validateDocumentContactSets(cyclicDoc));
});

test('#4041: contactSets caps untrusted pat.count (CPU/OOM DoS guard) and filters hidden instances & hidden pattern copies in explicit pairs mode', async () => {
  const baseDoc = makeAssemblyDoc();

  // 1. Untrusted pat.count values (1e9, Infinity, NaN, 65, 0, -3) MUST NOT hang or OOM
  const badCounts = [1e9, Number.POSITIVE_INFINITY, Number.NaN, 65, 0, -3, 2.5];
  for (const badCount of badCounts) {
    const poisonedDoc: StudioDoc = {
      ...baseDoc,
      instancePatterns: [
        {
          id: 'dos_pat',
          kind: 'linear',
          seed: 'arm',
          count: badCount,
          direction: [1, 0, 0],
          spacing: 10,
        },
      ],
      contactSets: {
        enabled: true,
        allComponents: false,
        pairs: [['arm', 'stop_pin']],
      },
    };

    const t0 = performance.now();
    const findings = validateDocumentContactSets(poisonedDoc);
    const explicitPairs = resolveActiveContactPairs(poisonedDoc);
    const allCompPairs = resolveActiveContactPairs({
      ...poisonedDoc,
      contactSets: { enabled: true, allComponents: true, pairs: [] },
    });
    const elapsedMs = performance.now() - t0;

    assert.ok(elapsedMs < 200, `pat.count=${String(badCount)} took too long (${elapsedMs.toFixed(1)}ms)`);
    assert.ok(
      findings.some(f => f.code === 'CONTACT_SET_INVALID' && f.reason.includes('instancePatterns[0].count')),
      `Expected CONTACT_SET_INVALID for pat.count=${String(badCount)}, got ${JSON.stringify(findings)}`,
    );
    assert.deepEqual(explicitPairs, [['arm', 'stop_pin']]);
    assert.ok(!allCompPairs.some(([a, b]) => a.startsWith('dos_pat-') || b.startsWith('dos_pat-')));

    // Untrusted JSON .bcad read path must also fail fast without hanging
    const jsonBytes = new TextEncoder().encode(JSON.stringify(poisonedDoc));
    const tRead = performance.now();
    const readRes = await readStudioFile(jsonBytes);
    const readMs = performance.now() - tRead;
    assert.ok(readMs < 200, `readStudioFile with pat.count=${String(badCount)} took too long (${readMs.toFixed(1)}ms)`);
    assert.ok('error' in readRes, `readStudioFile must reject pat.count=${String(badCount)}`);
  }

  // 2. Valid boundary pattern (count = 64 with skip) still resolves cleanly
  const validBoundaryDoc: StudioDoc = {
    ...baseDoc,
    instancePatterns: [
      {
        id: 'ok_pat',
        kind: 'linear',
        seed: 'arm',
        count: 64,
        direction: [1, 0, 0],
        spacing: 5,
        skip: [2],
      },
    ],
    contactSets: {
      enabled: true,
      allComponents: false,
      pairs: [['ok_pat-1', 'stop_pin'], ['ok_pat-63', 'stop_pin']],
    },
  };
  assert.deepEqual(validateDocumentContactSets(validBoundaryDoc), []);
  assert.deepEqual(resolveActiveContactPairs(validBoundaryDoc), [
    ['ok_pat-1', 'stop_pin'],
    ['ok_pat-63', 'stop_pin'],
  ]);

  // 3. Explicit pairs mode MUST filter out hidden instances AND pattern copies derived from hidden seeds (including chained patterns)
  const hiddenDoc: StudioDoc = {
    ...baseDoc,
    instances: [
      ...(baseDoc.instances ?? []).map(inst => (inst.id === 'stop_pin' ? { ...inst, hidden: true } : inst)),
      { id: 'housing', name: 'Housing', doc: emptyDoc(), position: [0, 0, 0], rotation: [0, 0, 0] },
    ],
    instancePatterns: [
      // Chained pattern declared BEFORE its parent pattern to verify order-independence
      {
        id: 'pin_chain',
        kind: 'linear',
        seed: 'pin_pat-1',
        count: 3,
        direction: [0, 1, 0],
        spacing: 10,
      },
      {
        id: 'pin_pat',
        kind: 'linear',
        seed: 'stop_pin',
        count: 3,
        direction: [1, 0, 0],
        spacing: 10,
      },
      {
        id: 'arm_pat',
        kind: 'linear',
        seed: 'arm',
        count: 3,
        direction: [1, 0, 0],
        spacing: 10,
      },
    ],
    contactSets: {
      enabled: true,
      allComponents: false,
      pairs: [
        ['arm', 'stop_pin'],
        ['arm', 'pin_pat-1'],
        ['arm', 'pin_chain-1'],
        ['arm', 'housing'],
        ['arm_pat-1', 'housing'],
      ],
    },
  };

  assert.deepEqual(validateDocumentContactSets(hiddenDoc), []);
  const resolvedExplicit = resolveActiveContactPairs(hiddenDoc);
  assert.deepEqual(resolvedExplicit, [
    ['arm', 'housing'],
    ['arm_pat-1', 'housing'],
  ]);

  const summary = listContactSets(hiddenDoc);
  assert.equal(summary.pairs.length, 5);
  assert.deepEqual(summary.resolvedPairs, [
    ['arm', 'housing'],
    ['arm_pat-1', 'housing'],
  ]);

  // Verify parity with allComponents: true (neither hidden seed nor derived copies appear)
  const resolvedAll = resolveActiveContactPairs({
    ...hiddenDoc,
    contactSets: { enabled: true, allComponents: true, pairs: [] },
  });
  for (const [a, b] of resolvedAll) {
    assert.ok(a !== 'stop_pin' && b !== 'stop_pin', 'hidden seed must not appear in allComponents');
    assert.ok(!a.startsWith('pin_pat-') && !b.startsWith('pin_pat-'), 'hidden pattern copy must not appear in allComponents');
    assert.ok(!a.startsWith('pin_chain-') && !b.startsWith('pin_chain-'), 'chained hidden pattern copy must not appear in allComponents');
  }
});

test('#5258: Tilted cylinder-plane rim contact, edge overhang, deep penetration & 10-deg slotted C-ring collar bounds', () => {
  // 1. 45-deg tilted R=20mm cylinder touching top plane (z=0) of a 200x200x100 solid block (z in [-100, 0]).
  // Axis pitched +45 deg around Y: axisW = [sin(45), 0, cos(45)], rimOffset = [-R*cos(45), 0, -R*sin(45)] = [-14.1421, 0, -14.1421].
  // Placing cylinder origin at [0, 0, +14.1421356] makes the lowest rim point touch z=0 at [-14.1421356, 0, 0] with gap = 0!
  const blockBrep = buildRectBrep(-100, 100, -100, 100, 100, 'block');
  const cylBrep = buildCylinderBrep(0, 0, 20, 60);
  const blockPrep = prepareContactBody('block', blockBrep);
  const cylPrep = prepareContactBody('cyl', cylBrep);
  const idMat = rotationMatrix([0, 0, 0]);
  const rotY45 = rotationMatrix([0, 45, 0]);
  const blockPose = { position: [0, 0, -100] as [number, number, number], matrix: idMat };
  const s45 = Math.SQRT1_2;

  const touchEval = evaluateBrepContactPair(
    cylPrep,
    { position: [0, 0, 20 * s45], matrix: rotY45 },
    blockPrep,
    blockPose,
  );
  assert.ok(Math.abs(touchEval.signedClearanceMm) < 1e-4, `expected 0 gap, got ${touchEval.signedClearanceMm}`);
  assert.ok(
    Math.abs(touchEval.contactPoint[0] - 20 * s45) < 1e-3 && Math.abs(touchEval.contactPoint[2]) < 1e-3,
    `expected rim contact at [+14.1421, 0, 0], got ${JSON.stringify(touchEval.contactPoint)}`,
  );

  // 2. Edge overhang: cylinder axis at X = -105 (outside block X >= -100), while rim at X = -105 + 14.1421 = -90.858 touches inside!
  const overhangEval = evaluateBrepContactPair(
    cylPrep,
    { position: [-105, 0, 20 * s45], matrix: rotY45 },
    blockPrep,
    blockPose,
  );
  assert.ok(Math.abs(overhangEval.signedClearanceMm) < 1e-4, `overhang gap=${overhangEval.signedClearanceMm}`);
  assert.ok(Math.abs(overhangEval.contactPoint[0] - (-105 + 20 * s45)) < 1e-3);

  // 3. Deep penetration: push tilted cylinder 25mm into solid block (p0.z = 14.1421 - 25 = -10.8579, rimPt.z = -25.0 inside block)
  const deepEval = evaluateBrepContactPair(
    cylPrep,
    { position: [0, 0, 20 * s45 - 25], matrix: rotY45 },
    blockPrep,
    blockPose,
  );
  assert.equal(deepEval.penetrating, true);
  assert.ok(
    Math.abs(deepEval.signedClearanceMm - -25.0) < 1e-3,
    `expected exact -25.0 mm deep penetration, got ${deepEval.signedClearanceMm}`,
  );

  // 4. Slotted C-ring collar with ~9.3-deg radial open slot centered at +X:
  // Build hollow tube (rOut=30, rIn=22, h=12) minus a thin slot box along +X (y in [-2.1, +2.1], x in [18, 35]) using exact analytic boolean.
  const outerCyl = buildCylinderBrep(0, 0, 30, 12);
  const innerCyl = buildCylinderBrep(0, 0, 22, 12);
  const tubeBrep = booleanAnalytic(outerCyl, innerCyl, 'difference')!;
  assert.ok(tubeBrep, 'hollow tube B-Rep built');
  const slotBox = buildRectBrep(18, 35, -2.1, 2.1, 12, 'slot_cut');
  const collarBrep = booleanAnalytic(tubeBrep, slotBox, 'difference')!;
  assert.ok(collarBrep, 'slotted collar B-Rep built');
  const collarPrep = prepareContactBody('collar', collarBrep)!;
  assert.ok(collarPrep && collarPrep.cylinders.length >= 2, 'slotted collar has inner and outer cylindrical faces');
  for (const cylFace of collarPrep.cylinders) {
    assert.equal(cylFace.fullCircle, false, 'narrow slotted collar cylinder must NOT be promoted to fullCircle=true');
  }
  // Thin pin (R=1.0mm) centered right in the 10-deg open slot at [26, 0, 0] (slot width at r=26 is 2*26*sin(5 deg) = 4.53mm > 2mm dia!)
  const slotPinPrep = prepareContactBody('pin', buildCylinderBrep(0, 0, 1.0, 12));
  const slotEval = evaluateBrepContactPair(
    slotPinPrep,
    { position: [26, 0, 0], matrix: idMat },
    collarPrep,
    { position: [0, 0, 0], matrix: idMat },
  );
  assert.equal(slotEval.penetrating, false, `pin in open slot must not falsely penetrate (dist=${slotEval.signedClearanceMm})`);
  assert.ok(slotEval.signedClearanceMm > 0.5, `expected positive clearance in open slot, got ${slotEval.signedClearanceMm}`);
});
