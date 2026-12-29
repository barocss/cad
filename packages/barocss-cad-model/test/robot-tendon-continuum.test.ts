import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import {
  auditContinuumExportHonesty,
  checkContinuumInterference,
  CONTINUUM_REFUSAL_CODES,
  deriveFlexureStiffnessNmm2,
  evaluateContinuumFk,
  exportContinuumMjcf,
  solveContinuumIk,
  validateContinuumMechanism,
  type ContinuumMechanismSpec,
} from '../src/robot/continuum';
import { part, Robot } from '../src/api';
import { emptyDoc, type StudioDoc } from '../src/doc';
import { evaluateDoc } from '../src/engine/evaluate';

function makeTwoSectionPlanarArm(overrides?: {
  coupled?: boolean;
  maxCurvature1?: number;
  maxCurvature2?: number;
  maxTension?: number;
  outerRadius?: number;
}): ContinuumMechanismSpec {
  const coupled = overrides?.coupled ?? false;
  const maxK1 = overrides?.maxCurvature1 ?? 0.015;
  const maxK2 = overrides?.maxCurvature2 ?? 0.015;
  const maxT = overrides?.maxTension ?? 20;
  const rOut = overrides?.outerRadius ?? 5;
  return {
    version: 1,
    sections: [
      {
        id: 'sec1',
        lengthMm: 60,
        bendingAxes: ['x'],
        maxCurvaturePerMm: maxK1,
        stiffnessNmm2: 5000,
        outerRadiusMm: rOut,
        sampleCount: 16,
      },
      {
        id: 'sec2',
        lengthMm: 50,
        bendingAxes: ['x'],
        maxCurvaturePerMm: maxK2,
        // Flexure-derived stiffness:
        // I = b * t^3 / 12 = 12 * 1.2^3 / 12 = 1.728 mm^4
        // EI_eff = 2400 * 1.728 * (50 / (6 * 4)) = 4147.2 * (50 / 24) = 8640 N·mm²
        flexure: {
          hingeCount: 6,
          thicknessMm: 1.2,
          widthMm: 12,
          modulusMPa: 2400,
          hingeLengthMm: 4,
        },
        outerRadiusMm: rOut,
        sampleCount: 16,
      },
    ],
    tendons: [
      {
        id: 't1_pos',
        waypoints: [{ sectionId: 'sec1', offsetMm: [8, 0] }],
        spoolRadiusMm: 5,
        maxTensionN: maxT,
        driveId: 'm1_pos',
      },
      {
        id: 't1_neg',
        waypoints: [{ sectionId: 'sec1', offsetMm: [-8, 0] }],
        spoolRadiusMm: 5,
        maxTensionN: maxT,
        driveId: 'm1_neg',
      },
      {
        id: 't2_pos',
        waypoints: [
          ...(coupled ? [{ sectionId: 'sec1', offsetMm: [4, 0] as const }] : []),
          { sectionId: 'sec2', offsetMm: [8, 0] as const },
        ],
        spoolRadiusMm: 5,
        maxTensionN: maxT,
        driveId: 'm2_pos',
      },
      {
        id: 't2_neg',
        waypoints: [
          ...(coupled ? [{ sectionId: 'sec1', offsetMm: [-4, 0] as const }] : []),
          { sectionId: 'sec2', offsetMm: [-8, 0] as const },
        ],
        spoolRadiusMm: 5,
        maxTensionN: maxT,
        driveId: 'm2_neg',
      },
    ],
  };
}

function makeSpatialThreeTendonArm(): ContinuumMechanismSpec {
  const R = 8;
  const deg120 = (120 * Math.PI) / 180;
  const deg240 = (240 * Math.PI) / 180;
  return {
    version: 1,
    baseFrame: { position: [10, -20, 30], rotation: [15, -20, 35] },
    sections: [
      {
        id: 'trunk',
        lengthMm: 80,
        bendingAxes: ['x', 'y'],
        maxCurvaturePerMm: 0.014,
        stiffnessNmm2: 6000,
        outerRadiusMm: 6,
      },
    ],
    tendons: [
      { id: 'c0', waypoints: [{ sectionId: 'trunk', offsetMm: [R, 0] }], spoolRadiusMm: 6, maxTensionN: 25 },
      { id: 'c1', waypoints: [{ sectionId: 'trunk', offsetMm: [R * Math.cos(deg120), R * Math.sin(deg120)] }], spoolRadiusMm: 6, maxTensionN: 25 },
      { id: 'c2', waypoints: [{ sectionId: 'trunk', offsetMm: [R * Math.cos(deg240), R * Math.sin(deg240)] }], spoolRadiusMm: 6, maxTensionN: 25 },
    ],
  };
}

test('2-section tendon & flexure continuum arm: exact stiffness derivation, FK closed-form parity, and FK->IK round-trip', () => {
  const spec = makeTwoSectionPlanarArm({ coupled: true });
  const compiled = validateContinuumMechanism(spec);
  assert.equal(compiled.ok, true);
  if (!compiled.ok) return;

  // Verify exact closed-form flexure stiffness derivation for sec2
  const expectedEI2 = deriveFlexureStiffnessNmm2(spec.sections[1].flexure!, 50);
  assert.ok(Math.abs(expectedEI2 - 8640) < 1e-9, `expected EI2=8640, got ${expectedEI2}`);
  assert.equal(compiled.model.sections[1].stiffnessSource, 'flexure');
  assert.ok(Math.abs(compiled.model.sections[1].stiffnessNmm2 - 8640) < 1e-9);

  // FK from tensions (coupled routing: t2_pos exerts 4*T on sec1 and 8*T on sec2)
  const fk = evaluateContinuumFk(spec, { tensionsN: { t1_pos: 3, t2_pos: 6 } });
  assert.equal(fk.ok, true);
  if (!fk.ok) return;

  // Exact analytical check:
  // M1 = 3*8 + 6*4 = 48 N·mm -> k1 = 48 / 5000 = 0.0096 rad/mm
  // M2 = 6*8 = 48 N·mm -> k2 = 48 / 8640 = 0.0055555556 rad/mm
  const k1 = 48 / 5000;
  const k2 = 48 / 8640;
  assert.ok(Math.abs(fk.sections[0].kappaXPerMm - k1) < 1e-6);
  assert.ok(Math.abs(fk.sections[1].kappaXPerMm - k2) < 1e-6);

  const th1 = k1 * 60;
  const th2 = k2 * 50;
  const p1x = (1 - Math.cos(th1)) / k1;
  const p1z = Math.sin(th1) / k1;
  const p2LocalX = (1 - Math.cos(th2)) / k2;
  const p2LocalZ = Math.sin(th2) / k2;
  // Local frame of sec2 is rotated by +th1 about +Y:
  const tipX = p1x + Math.cos(th1) * p2LocalX + Math.sin(th1) * p2LocalZ;
  const tipZ = p1z - Math.sin(th1) * p2LocalX + Math.cos(th1) * p2LocalZ;
  assert.ok(Math.abs(fk.tipPose.positionMm[0] - tipX) < 1e-4, `tipX=${fk.tipPose.positionMm[0]} vs ${tipX}`);
  assert.ok(Math.abs(fk.tipPose.positionMm[1]) < 1e-6);
  assert.ok(Math.abs(fk.tipPose.positionMm[2] - tipZ) < 1e-4, `tipZ=${fk.tipPose.positionMm[2]} vs ${tipZ}`);

  // Exact virtual-work tendon pulls & spool angles
  const dl1Pos = 60 * 8 * k1;
  const dl2Pos = 60 * 4 * k1 + 50 * 8 * k2;
  assert.ok(Math.abs(fk.displacementsMm.t1_pos - dl1Pos) < 1e-5);
  assert.ok(Math.abs(fk.displacementsMm.t1_neg + dl1Pos) < 1e-5);
  assert.ok(Math.abs(fk.displacementsMm.t2_pos - dl2Pos) < 1e-5);
  assert.ok(Math.abs(fk.spoolAnglesDeg.t2_pos - (dl2Pos / 5) * (180 / Math.PI)) < 1e-4);

  // FK from displacements and from spool angles reproduce the exact same tip pose
  const fkFromDisp = evaluateContinuumFk(spec, { displacementsMm: fk.displacementsMm });
  assert.equal(fkFromDisp.ok, true);
  if (!fkFromDisp.ok) return;
  assert.ok(Math.hypot(
    fkFromDisp.tipPose.positionMm[0] - fk.tipPose.positionMm[0],
    fkFromDisp.tipPose.positionMm[1] - fk.tipPose.positionMm[1],
    fkFromDisp.tipPose.positionMm[2] - fk.tipPose.positionMm[2],
  ) < 1e-4);

  const fkFromSpool = evaluateContinuumFk(spec, { spoolAnglesDeg: fk.spoolAnglesDeg });
  assert.equal(fkFromSpool.ok, true);
  if (!fkFromSpool.ok) return;
  assert.ok(Math.hypot(
    fkFromSpool.tipPose.positionMm[0] - fk.tipPose.positionMm[0],
    fkFromSpool.tipPose.positionMm[1] - fk.tipPose.positionMm[1],
    fkFromSpool.tipPose.positionMm[2] - fk.tipPose.positionMm[2],
  ) < 1e-4);

  // IK from target tip pose recovers feasible tendon inputs within limits
  const ik = solveContinuumIk(spec, {
    positionMm: fk.tipPose.positionMm,
    rotationDeg: fk.tipPose.rotationDeg,
    mode: 'pose',
  });
  assert.equal(ik.ok, true, ik.ok ? '' : ik.message);
  if (!ik.ok) return;
  assert.equal(ik.reached, true);
  assert.ok(ik.positionErrorMm < 1e-2, `posErr=${ik.positionErrorMm}`);
  assert.ok(ik.angleErrorDeg < 0.1, `angErr=${ik.angleErrorDeg}`);
  for (const t of spec.tendons) {
    assert.ok(ik.tensionsN[t.id] >= 0 && ik.tensionsN[t.id] <= t.maxTensionN + 1e-6);
  }
  const verifyFk = evaluateContinuumFk(spec, { tensionsN: ik.tensionsN });
  assert.equal(verifyFk.ok, true);
  if (!verifyFk.ok) return;
  assert.ok(Math.hypot(
    verifyFk.tipPose.positionMm[0] - fk.tipPose.positionMm[0],
    verifyFk.tipPose.positionMm[1] - fk.tipPose.positionMm[1],
    verifyFk.tipPose.positionMm[2] - fk.tipPose.positionMm[2],
  ) < 1e-2);
});

test('3-tendon spatial 2-DOF continuum arm with tilted baseFrame round-trips 3D FK -> IK', () => {
  const spec = makeSpatialThreeTendonArm();
  const fk = evaluateContinuumFk(spec, { tensionsN: { c0: 5.5, c1: 3.2, c2: 0.4 } });
  assert.equal(fk.ok, true);
  if (!fk.ok) return;
  assert.ok(Math.abs(fk.sections[0].kappaXPerMm) > 1e-4);
  assert.ok(Math.abs(fk.sections[0].kappaYPerMm) > 1e-4);

  const ik = solveContinuumIk(spec, { positionMm: fk.tipPose.positionMm, mode: 'position' });
  assert.equal(ik.ok, true, ik.ok ? '' : ik.message);
  if (!ik.ok) return;
  assert.ok(ik.positionErrorMm < 0.05);
  const reFk = evaluateContinuumFk(spec, { displacementsMm: ik.displacementsMm });
  assert.equal(reFk.ok, true);
  if (!reFk.ok) return;
  assert.ok(Math.hypot(
    reFk.tipPose.positionMm[0] - fk.tipPose.positionMm[0],
    reFk.tipPose.positionMm[1] - fk.tipPose.positionMm[1],
    reFk.tipPose.positionMm[2] - fk.tipPose.positionMm[2],
  ) < 0.05);
});

test('strict limit diagnostics refuse tension/curvature/pull violations without silent clamping or partial pose mutation', () => {
  const spec = makeTwoSectionPlanarArm({ maxCurvature1: 0.01, maxTension: 15 });

  // 1. Tension > maxTensionN -> refused with CONTINUUM_TENSION_LIMIT and no tipPose
  const overT = evaluateContinuumFk(spec, { tensionsN: { t1_pos: 18 } });
  assert.equal(overT.ok, false);
  if (!overT.ok) {
    assert.equal(overT.code, CONTINUUM_REFUSAL_CODES.TENSION_LIMIT);
    assert.equal(overT.violations[0]?.tendonId, 't1_pos');
    assert.equal(overT.violations[0]?.limit, 15);
    assert.equal('tipPose' in overT, false);
  }

  // 2. Curvature > maxCurvaturePerMm (T=10 -> M=80 -> k=0.016 > 0.01) -> refused with CONTINUUM_CURVATURE_LIMIT
  const overK = evaluateContinuumFk(spec, { tensionsN: { t1_pos: 10 } });
  assert.equal(overK.ok, false);
  if (!overK.ok) {
    assert.equal(overK.code, CONTINUUM_REFUSAL_CODES.CURVATURE_LIMIT);
    assert.equal(overK.violations[0]?.sectionId, 'sec1');
    assert.equal(overK.violations[0]?.limit, 0.01);
    assert.equal('tipPose' in overK, false);
  }

  // 3. Inconsistent antagonistic tendon pulls -> refused with CONTINUUM_INCONSISTENT_PULLS
  const badPull = evaluateContinuumFk(spec, { displacementsMm: { t1_pos: 2.0, t1_neg: 2.0 } });
  assert.equal(badPull.ok, false);
  if (!badPull.ok) {
    assert.equal(badPull.code, CONTINUUM_REFUSAL_CODES.INCONSISTENT_PULLS);
  }

  // 4. IK target requiring excessive curvature -> refused (never silently clamped to ok: true)
  const overIk = solveContinuumIk(spec, { positionMm: [95, 0, 20], mode: 'position' });
  assert.equal(overIk.ok, false);
  if (!overIk.ok) {
    assert.equal(overIk.reached, false);
    assert.ok(overIk.violations.length >= 1);
    assert.equal('pose' in overIk, false);
  }

  // 5. Robot facade preserves immutable document state across failed queries
  const robot = new Robot(emptyDoc('continuum-doc')).setContinuum(spec);
  const beforeJson = JSON.stringify(robot.doc);
  const failFk = robot.continuumFk({ tensionsN: { t1_pos: 99 } });
  assert.equal(failFk.ok, false);
  assert.equal(JSON.stringify(robot.doc), beforeJson);
});

test('bent-pose self-interference and environment interference return rigid-body SweepResult & interferencePairs report shape', () => {
  // 1. Environment obstacle hit at bent pose, clear at straight pose
  const arm = makeTwoSectionPlanarArm({ maxCurvature1: 0.025, maxCurvature2: 0.025, maxTension: 30, outerRadius: 5 });
  const bentFk = evaluateContinuumFk(arm, { tensionsN: { t1_pos: 8, t2_pos: 8 } });
  assert.equal(bentFk.ok, true);
  if (!bentFk.ok) return;

  // Place a sphere obstacle directly at the bent tip and also build a real evaluated B-Rep box obstacle
  const tip = bentFk.tipPose.positionMm;
  const straightClear = checkContinuumInterference(arm, {}, [
    { id: 'env_sphere', kind: 'sphere', centerMm: tip, radiusMm: 6 },
  ]);
  assert.equal(straightClear.ok, true);
  if (!straightClear.ok) return;
  assert.equal(straightClear.clear, true);
  assert.equal(straightClear.environmentInterferenceCount, 0);
  assert.ok(straightClear.minClearance && straightClear.minClearance.mm > 0);
  const straightEnvPair = straightClear.interferencePairs.find(p => p.b === 'env_sphere');
  assert.ok(straightEnvPair && (straightEnvPair.clearance ?? 0) > 20, `expected straight env clearance > 20mm, got ${JSON.stringify(straightEnvPair)}`);

  const bentHit = checkContinuumInterference(arm, bentFk, [
    { id: 'env_sphere', kind: 'sphere', centerMm: tip, radiusMm: 6 },
  ]);
  assert.equal(bentHit.ok, true);
  if (!bentHit.ok) return;
  assert.equal(bentHit.clear, false);
  assert.equal(bentHit.environmentInterferenceCount, 1);
  assert.ok(bentHit.contact && bentHit.contact.links[1] === 'env_sphere');
  assert.ok(bentHit.minClearance && bentHit.minClearance.mm < 0);
  const envPair = bentHit.interferencePairs.find(p => p.b === 'env_sphere');
  assert.ok(envPair && (envPair.overlap ?? 0) > 5);

  // Real evaluated B-Rep solid body obstacle via Robot.continuumInterference() and checkContinuumInterference()
  const rawBoxDoc = part('obs').box({ w: 20, d: 20, h: 20 }).doc;
  const boxDoc: StudioDoc = {
    ...rawBoxDoc,
    nodes: [
      ...rawBoxDoc.nodes,
      { id: 'n_obs_move', kind: 'transform', parent: { node: rawBoxDoc.nodes.length - 1, side: 'solid' }, translate: [tip[0], tip[1], tip[2]], rotate: [0, 0, 0] },
    ],
  };
  const evBox = evaluateDoc(boxDoc, 1);
  assert.equal(evBox.ok, true);
  if (!evBox.ok) return;
  assert.ok(evBox.bodies.length >= 1);
  const bodyHit = checkContinuumInterference(arm, bentFk, [
    { id: evBox.bodies[0].key, kind: 'body', body: evBox.bodies[0] },
  ]);
  assert.equal(bodyHit.ok, true);
  if (!bodyHit.ok) return;
  assert.equal(bodyHit.clear, false);
  assert.equal(bodyHit.environmentInterferenceCount, 1);

  const robotWithObs = new Robot(boxDoc).setContinuum(arm);
  const facadeHit = robotWithObs.continuumInterference({ tensionsN: { t1_pos: 8, t2_pos: 8 } });
  assert.equal(facadeHit.ok, true);
  if (!facadeHit.ok) return;
  assert.equal(facadeHit.clear, false);
  assert.equal(facadeHit.environmentInterferenceCount, 1);

  // 2. Tightly curled 2-section arm causing self-interference (bend > 330° total loop back onto base)
  const curlingArm: ContinuumMechanismSpec = {
    version: 1,
    sections: [
      { id: 's1', lengthMm: 100, bendingAxes: ['x'], maxCurvaturePerMm: 0.05, stiffnessNmm2: 2000, outerRadiusMm: 8, sampleCount: 24 },
      { id: 's2', lengthMm: 100, bendingAxes: ['x'], maxCurvaturePerMm: 0.05, stiffnessNmm2: 2000, outerRadiusMm: 8, sampleCount: 24 },
    ],
    tendons: [
      { id: 'loop_t', waypoints: [{ sectionId: 's1', offsetMm: [10, 0] }, { sectionId: 's2', offsetMm: [10, 0] }], spoolRadiusMm: 5, maxTensionN: 20 },
    ],
  };
  // T = 6.283 N -> M = 62.83 -> k = 0.031415 rad/mm -> each 100mm section bends 180°, total 360° full closed circle returning directly to base!
  const selfHit = checkContinuumInterference(curlingArm, { tensionsN: { loop_t: 6.283 } });
  assert.equal(selfHit.ok, true);
  if (!selfHit.ok) return;
  assert.equal(selfHit.clear, false);
  assert.ok(selfHit.selfInterferenceCount >= 1, `expected self-interference >= 1, got ${selfHit.selfInterferenceCount}`);
  assert.ok(selfHit.contact);
  assert.ok(selfHit.minClearance && selfHit.minClearance.mm < 0);
});

test('honest external simulation export: MJCF emits native <tendon><spatial> & <actuator>; URDF/SDF/USD report omitted elements explicitly', () => {
  const spec = makeTwoSectionPlanarArm();

  // Standalone MJCF export
  const mjcf = exportContinuumMjcf(spec, 'tendon_arm_2s');
  assert.equal(mjcf.ok, true);
  if (!mjcf.ok) return;
  assert.match(mjcf.xml, /<tendon>/);
  assert.match(mjcf.xml, /<spatial name="tendon_t1_pos"/);
  assert.match(mjcf.xml, /<motor name="m1_pos" tendon="tendon_t1_pos"/);
  assert.match(mjcf.xml, /stiffness="/);
  assert.equal(mjcf.audit.supported, true);
  assert.equal(mjcf.audit.omittedElements.length, 0);

  // Explicit omission audit for URDF, SDF, USD (zero silent omission)
  for (const fmt of ['urdf', 'sdf', 'usd'] as const) {
    const audit = auditContinuumExportHonesty(spec, fmt);
    assert.equal(audit.supported, false);
    // 2 sections (1 continuum_section + 1 flexure_hinge) + 4 tendons = 6 omitted items
    assert.equal(audit.omittedElements.length, 6);
    assert.ok(audit.omittedElements.some(e => e.kind === 'flexure_hinge' && e.id === 'sec2'));
    assert.ok(audit.omittedElements.some(e => e.kind === 'tendon' && e.id === 't1_pos'));
    assert.ok(audit.notes.some(n => n.includes(`CONTINUUM_OMITTED_IN_${fmt.toUpperCase()}`)));
  }

  // Hybrid rigid + continuum document exported through Robot facade (urdf/mjcf/sdf/usd)
  const arm6rPath = resolve(import.meta.dirname, '../../barocss-cad/conformance/rm/arm-6r/robot.bcad');
  const arm6rDoc = JSON.parse(readFileSync(arm6rPath, 'utf8')) as StudioDoc;
  const hybridRobot = new Robot(arm6rDoc).setContinuum(spec);

  const urdfOut = hybridRobot.urdf('hybrid');
  assert.ok(urdfOut.notes.some(n => n.includes('CONTINUUM_OMITTED_IN_URDF') && n.includes('sec1') && n.includes('t1_pos')));

  const mjcfOut = hybridRobot.mjcf('hybrid');
  assert.match(mjcfOut.mjcf, /<tendon>/);
  assert.match(mjcfOut.mjcf, /<spatial name="tendon_t2_pos"/);
  assert.ok(mjcfOut.notes.some(n => n.includes('native <tendon><spatial>')));

  const sdfOut = hybridRobot.sdf('hybrid');
  assert.ok(sdfOut.notes.some(n => n.includes('CONTINUUM_OMITTED_IN_SDF')));

  const usdOut = hybridRobot.usd('hybrid');
  assert.ok(usdOut.notes.some(n => n.includes('CONTINUUM_OMITTED_IN_USD')));
});

test('fail-closed input guards reject NaN, Infinity, non-positive limits/lengths/stiffness, bad flexures, and prototype keys', () => {
  const base = makeTwoSectionPlanarArm();

  const badSpecs: readonly [string, unknown, string][] = [
    ['NaN length', { ...base, sections: [{ ...base.sections[0], lengthMm: Number.NaN }] }, CONTINUUM_REFUSAL_CODES.INVALID_SPEC],
    ['Infinity stiffness', { ...base, sections: [{ ...base.sections[0], stiffnessNmm2: Number.POSITIVE_INFINITY }] }, CONTINUUM_REFUSAL_CODES.INVALID_SPEC],
    ['negative length', { ...base, sections: [{ ...base.sections[0], lengthMm: -10 }] }, CONTINUUM_REFUSAL_CODES.INVALID_SPEC],
    ['zero curvature limit', { ...base, sections: [{ ...base.sections[0], maxCurvaturePerMm: 0 }] }, CONTINUUM_REFUSAL_CODES.INVALID_SPEC],
    ['negative curvature limit', { ...base, sections: [{ ...base.sections[0], maxCurvaturePerMm: -0.01 }] }, CONTINUUM_REFUSAL_CODES.INVALID_SPEC],
    ['negative stiffness', { ...base, sections: [{ ...base.sections[0], stiffnessNmm2: -100 }] }, CONTINUUM_REFUSAL_CODES.INVALID_SPEC],
    ['zero spool radius', { ...base, tendons: [{ ...base.tendons[0], spoolRadiusMm: 0 }] }, CONTINUUM_REFUSAL_CODES.INVALID_SPEC],
    ['negative maxTension', { ...base, tendons: [{ ...base.tendons[0], maxTensionN: -5 }] }, CONTINUUM_REFUSAL_CODES.INVALID_SPEC],
    ['minTension > maxTension', { ...base, tendons: [{ ...base.tendons[0], minTensionN: 25, maxTensionN: 20 }] }, CONTINUUM_REFUSAL_CODES.INVALID_SPEC],
    ['invalid flexure hingeCount', { ...base, sections: [{ id: 'f', lengthMm: 40, bendingAxes: ['x'], maxCurvaturePerMm: 0.01, flexure: { hingeCount: 0, thicknessMm: 1, widthMm: 10, modulusMPa: 2000 } }] }, CONTINUUM_REFUSAL_CODES.INVALID_SPEC],
    ['flexure total hinge length > section', { ...base, sections: [{ id: 'f', lengthMm: 20, bendingAxes: ['x'], maxCurvaturePerMm: 0.01, flexure: { hingeCount: 10, thicknessMm: 1, widthMm: 10, modulusMPa: 2000, hingeLengthMm: 3 } }] }, CONTINUUM_REFUSAL_CODES.INVALID_SPEC],
    ['zero moment arm tendon', { ...base, tendons: [{ id: 'z', waypoints: [{ sectionId: 'sec1', offsetMm: [0, 0] }], spoolRadiusMm: 5, maxTensionN: 10 }] }, CONTINUUM_REFUSAL_CODES.INVALID_SPEC],
    ['prototype section id', { ...base, sections: [{ ...base.sections[0], id: '__proto__' }] }, CONTINUUM_REFUSAL_CODES.PROTOTYPE_KEY],
    ['constructor tendon id', { ...base, tendons: [{ ...base.tendons[0], id: 'constructor' }] }, CONTINUUM_REFUSAL_CODES.PROTOTYPE_KEY],
  ];

  for (const [label, spec, expectedCode] of badSpecs) {
    const res = validateContinuumMechanism(spec);
    assert.equal(res.ok, false, `expected refusal for ${label}`);
    if (!res.ok) assert.equal(res.code, expectedCode, `${label}: got ${res.code}`);
  }

  // FK input guards: NaN tension, prototype key in input record, unknown tendon
  const nanFk = evaluateContinuumFk(base, { tensionsN: { t1_pos: Number.NaN } });
  assert.equal(nanFk.ok, false);
  if (!nanFk.ok) assert.equal(nanFk.code, CONTINUUM_REFUSAL_CODES.INVALID_INPUT);

  const protoInput = Object.defineProperty({}, '__proto__', { value: 1, enumerable: true }) as Record<string, number>;
  const protoFk = evaluateContinuumFk(base, { tensionsN: protoInput });
  assert.equal(protoFk.ok, false);
  if (!protoFk.ok) assert.equal(protoFk.code, CONTINUUM_REFUSAL_CODES.PROTOTYPE_KEY);

  const unkFk = evaluateContinuumFk(base, { tensionsN: { nonexistent: 1 } });
  assert.equal(unkFk.ok, false);
  if (!unkFk.ok) assert.equal(unkFk.code, CONTINUUM_REFUSAL_CODES.UNKNOWN_TENDON);

  // R2 regression #1: MJCF export preserves spec.baseFrame.rotation via exact unit quaternion
  const tiltedArm = makeSpatialThreeTendonArm();
  const tiltedMjcf = exportContinuumMjcf(tiltedArm, 'tilted_arm');
  assert.equal(tiltedMjcf.ok, true);
  if (tiltedMjcf.ok) {
    const qMatch = /<body name="continuum_base" pos="0\.01 -0\.02 0\.03" quat="([^"]+)"/.exec(tiltedMjcf.xml);
    assert.ok(qMatch, `expected quat attribute on rotated continuum_base, got:\n${tiltedMjcf.xml}`);
    const qVals = qMatch![1].split(' ').map(Number);
    assert.equal(qVals.length, 4);
    assert.ok(Math.abs(Math.hypot(...qVals) - 1) < 1e-4, `expected unit quaternion, got ${qVals}`);
    // Non-identity rotation must not collapse to identity [1, 0, 0, 0]
    assert.ok(qVals[0] < 0.99, `expected non-identity rotation quaternion, got ${qVals}`);
  }

  // R2 regression #2: checkContinuumInterference strictly refuses malformed, unknown, inverted, and proto obstacles (never fails open)
  const badObstacles: readonly [string, unknown[], string][] = [
    ['null obstacle', [null], CONTINUUM_REFUSAL_CODES.INVALID_INPUT],
    ['unknown kind cylinder', [{ id: 'cyl', kind: 'cylinder', radiusMm: 5 }], CONTINUUM_REFUSAL_CODES.INVALID_INPUT],
    ['NaN sphere center', [{ id: 'sp', kind: 'sphere', centerMm: [Number.NaN, 0, 0], radiusMm: 5 }], CONTINUUM_REFUSAL_CODES.INVALID_INPUT],
    ['negative sphere radius', [{ id: 'sp', kind: 'sphere', centerMm: [0, 0, 50], radiusMm: -2 }], CONTINUUM_REFUSAL_CODES.INVALID_INPUT],
    ['inverted box bounds', [{ id: 'bx', kind: 'box', minMm: [10, 0, 0], maxMm: [5, 10, 10] }], CONTINUUM_REFUSAL_CODES.INVALID_INPUT],
    ['prototype obstacle id', [{ id: '__proto__', kind: 'sphere', centerMm: [0, 0, 50], radiusMm: 5 }], CONTINUUM_REFUSAL_CODES.PROTOTYPE_KEY],
    ['malformed body obstacle', [{ id: 'b', kind: 'body', body: null }], CONTINUUM_REFUSAL_CODES.INVALID_INPUT],
  ];
  for (const [label, obsList, wantCode] of badObstacles) {
    const r = checkContinuumInterference(base, {}, obsList as never);
    assert.equal(r.ok, false, `expected refusal for obstacle "${label}", got ok: true`);
    if (!r.ok) assert.equal(r.code, wantCode, `obstacle "${label}" expected ${wantCode}, got ${r.code}`);
  }

  // R2 regression #3: solveContinuumIk validates options & target.mode and nested prototype keys fail-closed
  const badIkCases: readonly [string, unknown, unknown, string][] = [
    ['invalid target.mode', { positionMm: [10, 0, 90], mode: 'bogus' }, {}, CONTINUUM_REFUSAL_CODES.INVALID_INPUT],
    ['NaN maxIterations', { positionMm: [10, 0, 90] }, { maxIterations: Number.NaN }, CONTINUUM_REFUSAL_CODES.INVALID_INPUT],
    ['negative restarts', { positionMm: [10, 0, 90] }, { restarts: -3 }, CONTINUUM_REFUSAL_CODES.INVALID_INPUT],
    ['fractional maxIterations', { positionMm: [10, 0, 90] }, { maxIterations: 12.5 }, CONTINUUM_REFUSAL_CODES.INVALID_INPUT],
    ['zero positionTolMm', { positionMm: [10, 0, 90] }, { positionTolMm: 0 }, CONTINUUM_REFUSAL_CODES.INVALID_INPUT],
    ['prototype key on target', Object.defineProperty({ positionMm: [10, 0, 90] }, '__proto__', { value: 1, enumerable: true }), {}, CONTINUUM_REFUSAL_CODES.PROTOTYPE_KEY],
    ['prototype key on options', { positionMm: [10, 0, 90] }, Object.defineProperty({}, 'constructor', { value: 1, enumerable: true }), CONTINUUM_REFUSAL_CODES.PROTOTYPE_KEY],
  ];
  for (const [label, tgt, opts, wantCode] of badIkCases) {
    const r = solveContinuumIk(base, tgt as never, opts as never);
    assert.equal(r.ok, false, `expected IK refusal for ${label}`);
    if (!r.ok) assert.equal(r.code, wantCode, `IK ${label}: expected ${wantCode}, got ${r.code}`);
  }

  // Nested prototype keys inside baseFrame, flexure, waypoints, and driveId
  const protoBaseFrame = { ...base, baseFrame: Object.defineProperty({ position: [0, 0, 0], rotation: [0, 0, 0] }, '__proto__', { value: 1, enumerable: true }) };
  const protoFlexure = { ...base, sections: [{ ...base.sections[1], flexure: Object.defineProperty({ ...base.sections[1].flexure! }, 'prototype', { value: 1, enumerable: true }) }] };
  const protoWaypoint = { ...base, tendons: [{ ...base.tendons[0], waypoints: [Object.defineProperty({ sectionId: 'sec1', offsetMm: [8, 0] }, 'constructor', { value: 1, enumerable: true })] }] };
  const protoDriveId = { ...base, tendons: [{ ...base.tendons[0], driveId: '__proto__' }] };
  for (const [label, badSpec] of [
    ['baseFrame.__proto__', protoBaseFrame],
    ['flexure.prototype', protoFlexure],
    ['waypoint.constructor', protoWaypoint],
    ['tendon.driveId=__proto__', protoDriveId],
  ] as const) {
    const r = validateContinuumMechanism(badSpec);
    assert.equal(r.ok, false, `expected refusal for ${label}`);
    if (!r.ok) assert.equal(r.code, CONTINUUM_REFUSAL_CODES.PROTOTYPE_KEY, `${label}: got ${r.code}`);
  }
});
