import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, rectanglePart, type PartInstance, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, evaluatePart } from '../src/engine/evaluate';
import { BarocssError } from '../src/engine/refusal';
import type { Mate } from '../src/assembly/mates';
import { dispatchTool, type ChatState } from '../src/chat/tools';
import {
  FORWARD_DYNAMICS_REPORT_SCHEMA,
  FORWARD_DYNAMICS_TOOL_SCHEMA,
  OUTCOME_LEDGER_SCHEMA,
  Robot,
  buildForwardDynamicsScene,
  forwardDynamicsOutcomeMetrics,
  recordForwardDynamicsOutcome,
  runForwardDynamicsVerificationTool,
  verifyForwardDynamics,
  verifyForwardDynamicsAsync,
  verifyOutcomeLedgerRecord,
} from '../src/api';

const evaluate = async (doc: StudioDoc) => evaluatePart(doc, 1);

async function buildDoc(calls: [string, object][]): Promise<StudioDoc> {
  let state: ChatState = { doc: emptyDoc(), bodies: [] };
  for (const [tool, args] of calls) {
    const res = await dispatchTool(state, tool, args, evaluate);
    assert.ok(!res.isError, res.content);
    state = res.state;
  }
  return state.doc;
}

/** 20x20x80 mm link block with Y-axis pivot holes at z=20 and z=60 (same kinematics as robot-dynamics.test.ts). */
const makeLinkBlock = () =>
  buildDoc([
    ['run_command', { command: 'box', values: { w: 20, d: 20, h: 80, x: 0, y: 0, z: 0 } }],
    ['run_command', { command: 'hole', faces: ['n1.top'], values: { type: 'blind', d: 8, depth: 8, x: 10, y: 10 } }],
    ['run_command', { command: 'hole', faces: ['n1.bottom'], values: { type: 'blind', d: 8, depth: 8, x: 10, y: 10 } }],
    ['run_command', { command: 'hole', faces: ['n1.side2'], values: { d: 8, x: 10, y: 20 } }],
    ['run_command', { command: 'hole', faces: ['n1.side2'], values: { d: 8, x: 10, y: 60 } }],
  ]);

/** n-link planar arm in XZ plane: upright base block + n hinged links on Y-axis joints. */
async function makePlanarArm(n: number, overrides?: { readonly massKg?: number }): Promise<StudioDoc> {
  const block = await makeLinkBlock();
  const ids = Array.from({ length: n }, (_, k) => `l${k + 1}`);
  const mates: Mate[] = [];
  const instances: PartInstance[] = ids.map((id, k) => ({
    id,
    name: id,
    doc: block,
    position: [0, 20 * (k + 1), 40 * (k + 1)],
    rotation: [0, 0, 0],
    ...(overrides?.massKg !== undefined
      ? {
          physicalOverride: {
            massKg: overrides.massKg,
            provenance: 'measured' as const,
          },
        }
      : {}),
  }));
  ids.forEach((id, k) => {
    const parent = k ? ids[k - 1] : 'base';
    mates.push(
      { id: `c${k + 1}`, kind: 'concentric', a: { part: parent, face: 'n5.side0' }, b: { part: id, face: 'n4.side0' } },
      { id: `f${k + 1}`, kind: 'coincident', a: { part: parent, face: 'n1.side2' }, b: { part: id, face: 'n1.side0' } },
    );
  });
  return { ...block, instances, mates };
}

test('free-fall CAD box onto floor runs directly on @barocss/physics createPhysicsWorld with exact contact reporting and determinism', () => {
  // 40x40x40 mm box spanning z in [0, 40], dropped onto a floor at z = -60 mm (60 mm drop).
  const doc = rectanglePart(40, 40, 40);
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok && ev.bodies.length === 1);

  const opts = {
    dtSec: 1 / 120,
    durationSec: 0.5,
    floorZMm: -60,
    restitution: 0.15,
    frictionStatic: 0.5,
    frictionDynamic: 0.4,
  } as const;

  const scene = buildForwardDynamicsScene(doc, ev.bodies, opts);
  assert.equal(scene.engine, 'barocss-physics-world');
  assert.ok(scene.model && scene.worldOptions);
  assert.equal(scene.model.format, 'barocss-physics-model');
  assert.equal(scene.model.bodies.length, 2); // base + floor

  const reportA = verifyForwardDynamics(doc, ev.bodies, opts);
  const reportB = verifyForwardDynamics(doc, ev.bodies, opts);

  // Strict bit-exact determinism
  assert.equal(reportA.schema, FORWARD_DYNAMICS_REPORT_SCHEMA);
  assert.equal(reportA.engine, 'barocss-physics-world');
  assert.equal(reportA.stepsSimulated, 60);
  assert.equal(reportA.evidenceHash, reportB.evidenceHash);
  assert.match(reportA.evidenceHash, /^[a-f0-9]{64}$/);
  assert.deepEqual(reportA, reportB);

  // Contact with floor occurs near closed-form t_hit = sqrt(2 * 0.06 / 9.80665) ≈ 0.1106 s
  const analyticHitSec = Math.sqrt((2 * 0.06) / 9.80665);
  assert.equal(reportA.passed, true);
  assert.ok(reportA.contacts.totalEvents > 0, 'expected floor impact contacts');
  assert.ok(reportA.contacts.peakContactForceN > 0, `expected positive peak contact force, got ${reportA.contacts.peakContactForceN}`);
  assert.ok(reportA.contacts.peakContactTimeSec !== null && reportA.contacts.peakContactTimeSec > 0.05);
  assert.deepEqual(reportA.contacts.peakContactPair, ['base', 'floor']);
  assert.equal(reportA.contacts.pairSummaries.length, 1);
  assert.ok(
    Math.abs(reportA.contacts.pairSummaries[0].firstContactTimeSec - analyticHitSec) < 0.025,
    `expected first floor impact near ${analyticHitSec.toFixed(4)} s, got ${reportA.contacts.pairSummaries[0].firstContactTimeSec} s`,
  );

  const boxSummary = reportA.bodies.find(b => b.id === 'base');
  assert.ok(boxSummary);
  // Box center starts at z = +20 mm and falls to rest near z = -60 + 20 = -40 mm
  assert.ok(boxSummary.finalPositionMm[2] < -35, `expected box to settle near z=-40 mm, got ${boxSummary.finalPositionMm[2]}`);
  assert.ok(boxSummary.finalPositionMm[2] >= -45, `box must not tunnel through floor at -60 mm (got center z=${boxSummary.finalPositionMm[2]})`);

  // Enforcing maxContactForceN below the observed impact fails cleanly with CONTACT_FORCE_EXCEEDED
  const failForce = verifyForwardDynamics(doc, ev.bodies, {
    ...opts,
    maxContactForceN: reportA.contacts.peakContactForceN * 0.25,
  });
  assert.equal(failForce.passed, false);
  assert.ok(failForce.violations.some(v => v.kind === 'CONTACT_FORCE_EXCEEDED'));

  // Disallowing unwhitelisted contacts catches floor impact; whitelisting ['base', 'floor'] passes
  const failContact = verifyForwardDynamics(doc, ev.bodies, { ...opts, disallowContacts: true });
  assert.equal(failContact.passed, false);
  assert.ok(failContact.violations.some(v => v.kind === 'DISALLOWED_CONTACT'));

  const allowFloor = verifyForwardDynamics(doc, ev.bodies, {
    ...opts,
    disallowContacts: true,
    allowedContactPairs: [['base', 'floor']],
  });
  assert.equal(allowFloor.passed, true);
});

test('single-link hinged robot arm drives @barocss/physics hinge joint, detects torque limit & obstacle collision, and closes the design-fix + outcome ledger loop', async () => {
  const baselineDoc = await makePlanarArm(1, { massKg: 1.5 });
  const baseEv = await evaluate(baselineDoc);
  assert.ok(baseEv.ok);

  // Baseline run: strong torque drive against a tight 0.4 N·m actuator limit + obstacle in swing path
  const baselineReport = await verifyForwardDynamicsAsync(baselineDoc, baseEv.bodies, evaluate, {
    dtSec: 1 / 120,
    steps: 60,
    solver: 'physics-world',
    jointTorqueLimitsNm: { 'base~l1': 0.4 },
    jointDrives: {
      'base~l1': { mode: 'torque', torqueNm: 0.85 },
    },
    obstacles: [
      {
        id: 'guard_post',
        shape: 'box',
        positionMm: [45, 20, 80],
        halfExtentsMm: [12, 18, 25],
      },
    ],
    disallowContacts: true,
  });

  assert.equal(baselineReport.engine, 'barocss-physics-world');
  assert.equal(baselineReport.passed, false);
  assert.equal(baselineReport.joints.length, 1);
  const j0 = baselineReport.joints[0];
  assert.equal(j0.jointKey, 'base~l1');
  assert.equal(j0.torqueLimitExceeded, true);
  assert.ok(j0.peakTorqueNm >= 0.84, `expected peak torque >= 0.84 N·m, got ${j0.peakTorqueNm}`);
  assert.ok(j0.maxLimitRatio !== null && j0.maxLimitRatio > 2.0);
  assert.ok(j0.firstExceedanceTimeSec !== null);
  assert.ok(j0.timeSeries.length > 0);
  assert.ok(baselineReport.violations.some(v => v.kind === 'TORQUE_LIMIT_EXCEEDED' && v.entityId === 'base~l1'));
  assert.ok(baselineReport.contacts.totalEvents > 0, 'expected swinging arm to collide with guard_post obstacle');
  assert.ok(baselineReport.violations.some(v => v.kind === 'DISALLOWED_CONTACT'));

  // Design revision: lighten link mass to 0.4 kg, upgrade actuator to 1.0 N·m, reduce drive torque, and move obstacle clear
  const revisedDoc = await makePlanarArm(1, { massKg: 0.4 });
  const revEv = await evaluate(revisedDoc);
  assert.ok(revEv.ok);

  const revisedReport = await verifyForwardDynamicsAsync(revisedDoc, revEv.bodies, evaluate, {
    dtSec: 1 / 120,
    steps: 60,
    solver: 'physics-world',
    jointTorqueLimitsNm: { 'base~l1': 1.0 },
    jointDrives: {
      'base~l1': {
        mode: 'trajectory',
        waypoints: [
          { tSec: 0, valueRad: 0 },
          { tSec: 0.5, valueRad: 0.4 },
        ],
        kp: 4,
        kd: 0.8,
        maxTorqueNm: 0.5,
      },
    },
    obstacles: [
      {
        id: 'guard_post',
        shape: 'box',
        positionMm: [250, 20, 80],
        halfExtentsMm: [12, 18, 25],
      },
    ],
    disallowContacts: true,
  });

  assert.equal(revisedReport.engine, 'barocss-physics-world');
  assert.equal(revisedReport.passed, true, JSON.stringify(revisedReport.violations));
  assert.equal(revisedReport.joints[0].torqueLimitExceeded, false);
  assert.equal(revisedReport.contacts.totalEvents, 0);

  // Outcome ledger linkage with deterministic evidenceHash and verifiable SHA-256 digest
  const recorded = recordForwardDynamicsOutcome({
    actor: { kind: 'agent', id: 'dynamics-verifier-agent', model: 'barocss-cad-agent' },
    recordedAt: '2026-12-30T00:00:00.000Z',
    baseline: { revision: 'rev_baseline_001', report: baselineReport },
    result: { revision: 'rev_revised_002', report: revisedReport },
  });

  assert.equal(recorded.record.schema, OUTCOME_LEDGER_SCHEMA);
  assert.equal(recorded.record.evidenceHash, revisedReport.evidenceHash);
  assert.equal(recorded.verification.valid, true);
  assert.equal(verifyOutcomeLedgerRecord(recorded.record).valid, true);
  assert.equal(recorded.record.deltas.passed.baseline, 0);
  assert.equal(recorded.record.deltas.passed.result, 1);
  assert.equal(recorded.record.deltas.passed.absolute, 1);
  assert.ok((recorded.record.deltas.violationCount.absolute ?? 0) < 0);
  assert.ok((recorded.record.deltas.peakJointTorqueNm.absolute ?? 0) < 0);

  const metrics = forwardDynamicsOutcomeMetrics(revisedReport);
  assert.equal(metrics.passed, 1);
  assert.equal(metrics.violationCount, 0);
});

test('multi-link 2R serial robot arm routes automatically to articulated RNEA+contact dynamics with floor contact and torque limit detection', async () => {
  const arm2 = await makePlanarArm(2);
  const ev = await evaluate(arm2);
  assert.ok(ev.ok);

  const opts = {
    dtSec: 1 / 120,
    steps: 60,
    floorZMm: 40,
    jointTorqueLimitsNm: { 'base~l1': 0.5, 'l1~l2': 0.2 },
    jointDrives: {
      'base~l1': { mode: 'position', targetRad: 0.7, kp: 12, kd: 1.5 },
      'l1~l2': { mode: 'position', targetRad: 0.6, kp: 6, kd: 0.8 },
    },
  } as const;

  const r1 = await verifyForwardDynamicsAsync(arm2, ev.bodies, evaluate, opts);
  const r2 = await verifyForwardDynamicsAsync(arm2, ev.bodies, evaluate, opts);

  assert.equal(r1.engine, 'articulated-rnea-contact');
  assert.equal(r1.joints.length, 2);
  assert.deepEqual(r1.joints.map(j => j.jointKey), ['base~l1', 'l1~l2']);
  assert.ok(r1.joints[0].peakTorqueNm > 0.5, `expected base~l1 peak torque > 0.5 N·m, got ${r1.joints[0].peakTorqueNm}`);
  assert.ok(r1.joints[1].peakTorqueNm > 0.2, `expected l1~l2 peak torque > 0.2 N·m, got ${r1.joints[1].peakTorqueNm}`);
  assert.equal(r1.joints[0].torqueLimitExceeded, true);
  assert.equal(r1.passed, false);
  assert.ok(r1.violations.some(v => v.kind === 'TORQUE_LIMIT_EXCEEDED' && v.entityId === 'base~l1'));
  assert.ok(r1.contacts.totalEvents > 0, 'expected articulated arm to register floor contact events');
  assert.ok(r1.joints[0].maxPosition > 0.1, `expected base~l1 to swing toward target, got maxPosition=${r1.joints[0].maxPosition}`);
  // Quantitative articulated finalOrientationXYZW check: link world rotation must match final FK joint angles
  const q1End = r1.joints[0].timeSeries[r1.joints[0].timeSeries.length - 1].position;
  const q2End = r1.joints[1].timeSeries[r1.joints[1].timeSeries.length - 1].position;
  const quatAngleRad = (q: readonly [number, number, number, number]) => 2 * Math.acos(Math.min(1, Math.abs(q[3])));
  const l1Body = r1.bodies.find(b => b.id === 'l1')!;
  const l2Body = r1.bodies.find(b => b.id === 'l2')!;
  assert.ok(Math.abs(quatAngleRad(l1Body.finalOrientationXYZW) - Math.abs(q1End)) < 1e-4,
    `expected l1 orientation angle ≈ ${Math.abs(q1End)}, got ${quatAngleRad(l1Body.finalOrientationXYZW)}`);
  assert.ok(Math.abs(quatAngleRad(l2Body.finalOrientationXYZW) - Math.abs(q1End + q2End)) < 1e-4,
    `expected l2 orientation angle ≈ ${Math.abs(q1End + q2End)}, got ${quatAngleRad(l2Body.finalOrientationXYZW)}`);
  assert.equal(r1.evidenceHash, r2.evidenceHash);
  assert.deepEqual(r1, r2);

  // Lower joint limit exceedance must report lower limit (not upper limit) + tilted/sphere obstacle contact
  const limReport = await verifyForwardDynamicsAsync(arm2, ev.bodies, evaluate, {
    dtSec: 1 / 120,
    steps: 45,
    jointLimitsRad: { 'base~l1': [-0.15, 0.5] },
    jointDrives: { 'base~l1': { mode: 'position', targetRad: -0.6, kp: 8, kd: 0.6 } },
    obstacles: [
      { id: 'tilted_stop', shape: 'box', positionMm: [-35, 20, 90], orientationXYZW: [0, Math.sin(Math.PI / 8), 0, Math.cos(Math.PI / 8)], halfExtentsMm: [15, 25, 25] },
      { id: 'sphere_guard', shape: 'sphere', positionMm: [-60, 40, 120], radiusMm: 30 },
    ],
    failOnJointLimit: true,
    failOnTorqueLimit: false,
  });
  assert.equal(limReport.passed, false);
  const limViol = limReport.violations.find(v => v.kind === 'JOINT_LIMIT_EXCEEDED' && v.entityId === 'base~l1');
  assert.ok(limViol, 'expected JOINT_LIMIT_EXCEEDED violation on lower limit');
  assert.equal(limViol.limit, -0.15);
  assert.ok(limViol.measured < -0.15, `expected measured < -0.15, got ${limViol.measured}`);

  // Strict physics-world mode must refuse multi-link serial chains transparently with FORWARD_DYNAMICS_ADMISSION
  await assert.rejects(
    () => verifyForwardDynamicsAsync(arm2, ev.bodies, evaluate, { ...opts, solver: 'physics-world' }),
    err => err instanceof BarocssError && err.code === 'FORWARD_DYNAMICS_ADMISSION',
  );
});

test('multi-body unjointed CAD assembly detects body-to-body impact and enforces allowedContactPairs', () => {
  const plateDoc = rectanglePart(100, 100, 10);
  const dropCubeDoc = rectanglePart(20, 20, 20);
  const asmDoc: StudioDoc = {
    ...plateDoc,
    instances: [
      {
        id: 'anvil',
        name: 'anvil',
        doc: plateDoc,
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        grounded: true,
      },
      {
        id: 'dropper',
        name: 'dropper',
        doc: dropCubeDoc,
        position: [40, 40, 45],
        rotation: [0, 0, 0],
        physicalOverride: { massKg: 0.5, provenance: 'measured' },
      },
    ],
    mates: [],
  };
  const baseEv = evaluateDoc(plateDoc, 1);
  assert.ok(baseEv.ok);

  const report = verifyForwardDynamics(asmDoc, baseEv.bodies, {
    dtSec: 1 / 120,
    steps: 48,
    bodyRoles: { base: 'static', anvil: 'static', dropper: 'dynamic' },
    disallowContacts: true,
  });
  assert.equal(report.engine, 'barocss-physics-world');
  assert.equal(report.passed, false);
  assert.ok(report.contacts.pairSummaries.some(p => p.pair[0] === 'anvil' && p.pair[1] === 'dropper'));
  assert.ok(report.violations.some(v => v.kind === 'DISALLOWED_CONTACT' && v.entityId === 'anvil~dropper'));

  const allowed = verifyForwardDynamics(asmDoc, baseEv.bodies, {
    dtSec: 1 / 120,
    steps: 48,
    bodyRoles: { base: 'static', anvil: 'static', dropper: 'dynamic' },
    disallowContacts: true,
    allowedContactPairs: [['anvil', 'dropper'], ['base', 'dropper']],
  });
  assert.equal(allowed.passed, true);
});

test('Robot facade and structured agent verification runner work end-to-end without mutating the document', async () => {
  const arm1 = await makePlanarArm(1);
  const docBefore = JSON.stringify(arm1);

  const robot = new Robot(arm1);
  const facadeReport = robot.forwardDynamics({
    dtSec: 1 / 120,
    steps: 24,
    jointTorqueLimitsNm: { 'base~l1': 2.0 },
    jointDrives: { 'base~l1': { mode: 'velocity', targetSpeedRadps: 0.5, kd: 1.5, maxTorqueNm: 1.0 } },
  });
  assert.equal(facadeReport.engine, 'barocss-physics-world');
  assert.equal(facadeReport.passed, true);
  assert.equal(JSON.stringify(arm1), docBefore, 'forwardDynamics must be strictly read-only');

  // Structured agent verification tool wrapper (boundary-clean for #4787)
  assert.equal(FORWARD_DYNAMICS_TOOL_SCHEMA.name, 'verify_forward_dynamics');
  const ev = await evaluate(arm1);
  assert.ok(ev.ok);
  const toolOk = await runForwardDynamicsVerificationTool({
    doc: arm1,
    bodies: ev.bodies,
    evaluate,
    args: { dtSec: 1 / 120, steps: 24, jointTorqueLimitsNm: { 'base~l1': 2.0 } },
  });
  assert.equal(toolOk.ok, true);
  if (toolOk.ok) {
    assert.equal(toolOk.report.passed, true);
    assert.match(toolOk.summary, /^PASS /);
  }

  // Invalid args through agent runner return structured { ok: false, code, message } without throwing
  const toolBad = await runForwardDynamicsVerificationTool({
    doc: arm1,
    bodies: ev.bodies,
    evaluate,
    args: { dtSec: Number.NaN },
  });
  assert.equal(toolBad.ok, false);
  if (!toolBad.ok) {
    assert.equal(toolBad.code, 'FORWARD_DYNAMICS_INPUT');
  }
});

test('numerical and structural input guards reject NaN, Infinity, non-positive dt/duration/limits, and unknown references', () => {
  const doc = rectanglePart(30, 30, 30);
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok);

  const expectInputErr = (fn: () => unknown, label: string) => {
    assert.throws(
      fn,
      err => err instanceof BarocssError && (err.code === 'FORWARD_DYNAMICS_INPUT' || err.code === 'FORWARD_DYNAMICS_SCENE'),
      `expected structured refusal for ${label}`,
    );
  };

  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -0.01]) {
    expectInputErr(() => verifyForwardDynamics(doc, ev.bodies, { dtSec: bad }), `dtSec=${bad}`);
    expectInputErr(() => verifyForwardDynamics(doc, ev.bodies, { durationSec: bad }), `durationSec=${bad}`);
  }
  expectInputErr(() => verifyForwardDynamics(doc, ev.bodies, { dtSec: 0.5 }), 'dtSec above 1/30');
  expectInputErr(() => verifyForwardDynamics(doc, ev.bodies, { dtSec: 1e-4 }), 'dtSec below 1/240');
  expectInputErr(() => verifyForwardDynamics(doc, ev.bodies, { steps: 0 }), 'steps=0');
  expectInputErr(() => verifyForwardDynamics(doc, ev.bodies, { steps: 1.5 }), 'non-integer steps');
  expectInputErr(() => verifyForwardDynamics(doc, ev.bodies, { steps: 9999 }), 'steps > 3600');
  expectInputErr(() => verifyForwardDynamics(doc, ev.bodies, { gravityMps2: [0, Number.NaN, -9.81] }), 'NaN gravity');
  expectInputErr(() => verifyForwardDynamics(doc, ev.bodies, { floorZMm: Number.POSITIVE_INFINITY }), 'Infinity floorZMm');
  expectInputErr(() => verifyForwardDynamics(doc, ev.bodies, { restitution: 1.5 }), 'restitution > 1');
  expectInputErr(() => verifyForwardDynamics(doc, ev.bodies, { frictionStatic: 0.3, frictionDynamic: 0.6 }), 'frictionDynamic > frictionStatic');
  expectInputErr(() => verifyForwardDynamics(doc, ev.bodies, { maxContactForceN: -5 }), 'negative maxContactForceN');
  expectInputErr(() => verifyForwardDynamics(doc, ev.bodies, { bodyRoles: { missing_body: 'dynamic' } }), 'unknown bodyRoles');
  const wallObs = [{ id: 'wall', shape: 'box' as const, positionMm: [100, 0, 0] as const, halfExtentsMm: [10, 10, 10] as const }];
  expectInputErr(() => verifyForwardDynamics(doc, ev.bodies, { obstacles: wallObs, bodyRoles: { wall: 'dynamic' } }), 'bodyRoles targeting static obstacle');
  expectInputErr(() => verifyForwardDynamics(doc, ev.bodies, { obstacles: wallObs, colliderShapes: { wall: 'sphere' } }), 'colliderShapes targeting static obstacle');
  expectInputErr(() => verifyForwardDynamics(doc, ev.bodies, { obstacles: wallObs, initialVelocities: { wall: { linearMps: [1, 0, 0] } } }), 'initialVelocities targeting static obstacle');
  expectInputErr(() => verifyForwardDynamics(doc, ev.bodies, { colliderShapes: { missing_body: 'box' } }), 'unknown colliderShapes');
  expectInputErr(() => verifyForwardDynamics(doc, ev.bodies, { colliderShapes: { base: 'mesh' as 'box' } }), 'invalid colliderShape');
  expectInputErr(() => verifyForwardDynamics(doc, ev.bodies, { jointDrives: { missing_joint: { mode: 'torque', torqueNm: 1 } } }), 'unknown jointDrives');
  expectInputErr(() => verifyForwardDynamics(doc, ev.bodies, { jointTorqueLimitsNm: { missing_joint: 1 } }), 'unknown jointTorqueLimitsNm');
  expectInputErr(() => verifyForwardDynamics(doc, ev.bodies, { externalLoads: [{ bodyId: 'ghost', forceN: [1, 0, 0] }] }), 'unknown externalLoads body');
  expectInputErr(() => verifyForwardDynamics(doc, ev.bodies, { bodyRoles: { base: 'static' } }), 'zero dynamic bodies');
  expectInputErr(() => verifyForwardDynamics(emptyDoc(), []), 'empty doc');
});
