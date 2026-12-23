import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFatigueSpecFromMotionStudy,
  buildStaticFeaInputFromMotionLoadCase,
  evaluateMotionStudyFatigue,
  generateHexBoxFeaMesh,
  parseMotionLoadCaseJson,
  serializeMotionLoadCaseJson,
  simulateSeesawDieMultiDof,
  solveMotionLoadCaseStaticFea,
  validateMotionLoadCase,
} from '../src/index.ts';

test('#3862 CAE Motion Load Case: JSON round-trip, static FEA nodal distribution & conservation, Rainflow fatigue, and non-finite guards', () => {
  const loadCase = {
    schemaVersion: 1,
    targetBodyId: 'arm',
    selectionMode: 'peak-contact',
    stepIndex: 12,
    driverValues: { hinge: 16.26 },
    bodyPose: { positionMM: [0, 0, 0], rotationDeg: [0, 0, 16.26] },
    worldLoads: [
      {
        id: 'contact_1',
        kind: 'contact',
        applicationPointMM: [50, 20, 5],
        forceN: [0, -100, 0],
        contactNormal: [0, -1, 0],
        pair: ['arm', 'pin'],
      },
      {
        id: 'joint_1',
        kind: 'joint',
        applicationPointMM: [0, 0, 5],
        forceN: [0, 100, 0],
        momentNMM: [0, 0, 5000],
        jointId: 'hinge',
      },
    ],
    localLoads: [
      {
        id: 'contact_1',
        kind: 'contact',
        applicationPointMM: [55, 5, 5],
        forceN: [0, -100, 0],
        contactNormal: [0, -1, 0],
        pair: ['arm', 'pin'],
      },
      {
        id: 'joint_1',
        kind: 'joint',
        applicationPointMM: [0, 0, 5],
        forceN: [0, 100, 0],
        momentNMM: [0, 0, 5000],
        jointId: 'hinge',
      },
    ],
    peakContactForceN: 100,
    peakJointReactionN: 100,
    netForceImbalanceN: 0,
    diagnostics: [],
  };

  assert.equal(validateMotionLoadCase(loadCase), null);
  const json = serializeMotionLoadCaseJson(loadCase);
  const parsed = parseMotionLoadCaseJson(json);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.deepEqual(parsed.loadCase, loadCase);

  const box = generateHexBoxFeaMesh([[0, -5, 0], [80, 5, 10]], [8, 2, 2]);
  const built = buildStaticFeaInputFromMotionLoadCase(parsed.loadCase, box.mesh, {
    material: 'aluminum-6061',
    constraints: box.boundaryNodes.minX.map(nodeIndex => ({ nodeIndex })),
    loadSelection: 'contact-only',
    distributionRadiusMM: 8,
    formulation: 'sri',
  });
  assert.equal(built.ok, true);
  if (!built.ok) return;
  assert.equal(built.mappedLoadCount, 1);
  // Exact total nodal force conservation
  let sumFy = 0;
  for (const l of built.input.loads ?? []) sumFy += l.forceN[1];
  assert.ok(Math.abs(sumFy - (-100)) < 1e-9, `Expected exact force conservation -100 N, got ${sumFy}`);

  const solved = solveMotionLoadCaseStaticFea(parsed.loadCase, box.mesh, {
    material: 'aluminum-6061',
    constraints: box.boundaryNodes.minX.map(nodeIndex => ({ nodeIndex })),
    loadSelection: 'contact-only',
    distributionRadiusMM: 8,
    formulation: 'sri',
  });
  assert.equal(solved.ok, true);
  if (!solved.ok) return;
  assert.equal(solved.fea.converged, true);
  assert.ok(solved.fea.maxVonMisesMPa > 0);

  // Fatigue bridge
  const fatigueSpec = buildFatigueSpecFromMotionStudy({
    targetBodyId: 'arm',
    loadHistoryN: [10, 100, 20, 150, 15, 120, 10],
    stressPerNewtonMPa: 0.8,
    stressConcentrationKt: 1.5,
    ultimateStrengthMPa: 310,
    basquinStrengthCoeffMPa: 600,
    basquinExponentB: -0.09,
    enduranceLimitMPa: 30,
  });
  assert.equal(fatigueSpec.ok, true);
  const fatigueRes = evaluateMotionStudyFatigue({
    targetBodyId: 'arm',
    loadHistoryN: [10, 100, 20, 150, 15, 120, 10],
    stressPerNewtonMPa: 0.8,
    stressConcentrationKt: 1.5,
    ultimateStrengthMPa: 310,
    basquinStrengthCoeffMPa: 600,
    basquinExponentB: -0.09,
    enduranceLimitMPa: 30,
  });
  assert.equal(fatigueRes.ok, true);
  if (!fatigueRes.ok) return;
  assert.ok(fatigueRes.fatigue.damagePerBlock > 0);
  assert.ok(fatigueRes.fatigue.blocksToFailure > 0);

  // Prototype-safety & non-finite guards never throw
  assert.equal(parseMotionLoadCaseJson('{"schemaVersion":1,"targetBodyId":"x","selectionMode":"step","stepIndex":0,"driverValues":{"__proto__":1}}').ok, false);
  assert.equal(parseMotionLoadCaseJson('{bad json').ok, false);
  assert.equal(
    evaluateMotionStudyFatigue({
      targetBodyId: 'arm',
      loadHistoryN: [10, Number.POSITIVE_INFINITY],
      stressPerNewtonMPa: 0.5,
      ultimateStrengthMPa: 310,
      basquinStrengthCoeffMPa: 600,
      basquinExponentB: -0.09,
    }).ok,
    false,
  );
});

test('#4051 QA hardening: non-finite mesh guard, loadSelection whitelist, momentNMM force-couple statics, fatigue meanStressCorrection/overflow & validateLoadVector guards', () => {
  const baseLoadCase = {
    schemaVersion: 1,
    targetBodyId: 'arm',
    selectionMode: 'peak-contact',
    stepIndex: 1,
    driverValues: { hinge: 15 },
    bodyPose: { positionMM: [0, 0, 0], rotationDeg: [0, 0, 15] },
    worldLoads: [
      {
        id: 'contact_1',
        kind: 'contact',
        applicationPointMM: [50, 5, 5],
        forceN: [0, -100, 0],
        contactNormal: [0, -1, 0],
        pair: ['arm', 'pin'],
      },
      {
        id: 'joint_1',
        kind: 'joint',
        applicationPointMM: [0, 0, 5],
        forceN: [0, 100, 0],
        momentNMM: [0, 0, 5000],
        jointId: 'hinge',
      },
    ],
    localLoads: [
      {
        id: 'contact_1',
        kind: 'contact',
        applicationPointMM: [50, 5, 5],
        forceN: [0, -100, 0],
        contactNormal: [0, -1, 0],
        pair: ['arm', 'pin'],
      },
      {
        id: 'joint_1',
        kind: 'joint',
        applicationPointMM: [0, 0, 5],
        forceN: [0, 100, 0],
        momentNMM: [0, 0, 5000],
        jointId: 'hinge',
      },
    ],
    peakContactForceN: 100,
    peakJointReactionN: 100,
    netForceImbalanceN: 0,
    diagnostics: [],
  };

  const box = generateHexBoxFeaMesh([[0, -5, 0], [80, 5, 10]], [8, 2, 2]);
  const fixedMinX = box.boundaryNodes.minX.map(nodeIndex => ({ nodeIndex }));

  // 1. Non-finite mesh.nodes (NaN / Infinity) must return { ok: false, error } without NaN/Infinity division or bogus totalAppliedForceN
  for (const badCoord of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const poisonedNodes = Float64Array.from(box.mesh.nodes);
    poisonedNodes[3] = badCoord;
    const res = buildStaticFeaInputFromMotionLoadCase(baseLoadCase, { ...box.mesh, nodes: poisonedNodes }, {
      material: 'aluminum-6061',
      constraints: fixedMinX,
      loadSelection: 'contact-only',
    });
    assert.equal(res.ok, false, `Non-finite mesh node (${String(badCoord)}) must fail`);
  }

  // 2a. Invalid loadSelection must be rejected (never silently fall back to 'all')
  const badSel = buildStaticFeaInputFromMotionLoadCase(baseLoadCase, box.mesh, {
    material: 'aluminum-6061',
    constraints: fixedMinX,
    loadSelection: 'contacts',
  });
  assert.equal(badSel.ok, false);
  if (!badSel.ok) assert.ok(badSel.error.includes('loadSelection'));

  // 2b. Non-zero momentNMM must be converted into an exact zero-net-force statically equivalent nodal force couple
  const momentLoadCase = {
    ...baseLoadCase,
    localLoads: [
      {
        id: 'pure_moment',
        kind: 'contact',
        applicationPointMM: [50, 0, 5],
        forceN: [0, 0, 0],
        momentNMM: [120, -250, 5000],
      },
    ],
  };
  const builtMoment = buildStaticFeaInputFromMotionLoadCase(momentLoadCase, box.mesh, {
    material: 'aluminum-6061',
    constraints: fixedMinX,
    loadSelection: 'contact-only',
    distributionRadiusMM: 0, // even with radius=0, expands to local free nodes to represent 3D moment!
  });
  assert.equal(builtMoment.ok, true, builtMoment.ok ? '' : builtMoment.error);
  if (builtMoment.ok) {
    assert.ok((builtMoment.input.loads?.length ?? 0) >= 3, '3D moment couple must apply forces across >= 3 nodes');
    let sumFx = 0, sumFy = 0, sumFz = 0;
    let sumMx = 0, sumMy = 0, sumMz = 0;
    for (const l of builtMoment.input.loads ?? []) {
      const x = box.mesh.nodes[3 * l.nodeIndex];
      const y = box.mesh.nodes[3 * l.nodeIndex + 1];
      const z = box.mesh.nodes[3 * l.nodeIndex + 2];
      const [fx, fy, fz] = l.forceN;
      sumFx += fx;
      sumFy += fy;
      sumFz += fz;
      sumMx += y * fz - z * fy;
      sumMy += z * fx - x * fz;
      sumMz += x * fy - y * fx;
    }
    assert.ok(Math.hypot(sumFx, sumFy, sumFz) < 1e-9, `Couple net force must be 0, got [${sumFx}, ${sumFy}, ${sumFz}]`);
    assert.ok(Math.abs(sumMx - 120) < 1e-6, `Expected Mx=120, got ${sumMx}`);
    assert.ok(Math.abs(sumMy - (-250)) < 1e-6, `Expected My=-250, got ${sumMy}`);
    assert.ok(Math.abs(sumMz - 5000) < 1e-6, `Expected Mz=5000, got ${sumMz}`);
  }

  // Degenerate single-node mesh cannot carry non-zero momentNMM -> explicit { ok: false, error }
  const singleNodeMesh = {
    nodes: new Float64Array([0, 0, 0]),
    nodeCount: 1,
    elements: new Uint32Array(0),
    elementCount: 0,
    elementType: 'hex8',
  };
  const degMoment = buildStaticFeaInputFromMotionLoadCase(momentLoadCase, singleNodeMesh, {
    material: 'aluminum-6061',
    constraints: [{ nodeIndex: 0 }],
    loadSelection: 'contact-only',
  });
  assert.equal(degMoment.ok, false);

  // 3a. Unsupported meanStressCorrection must be rejected (never bypass ultimateStrengthMPa validation)
  const badCorr = buildFatigueSpecFromMotionStudy({
    targetBodyId: 'arm',
    loadHistoryN: [10, 100, 10],
    stressPerNewtonMPa: 0.5,
    ultimateStrengthMPa: Number.NaN,
    basquinStrengthCoeffMPa: 600,
    basquinExponentB: -0.09,
    meanStressCorrection: 'soderberg-invalid',
  });
  assert.equal(badCorr.ok, false);
  if (!badCorr.ok) assert.ok(badCorr.error.includes('meanStressCorrection'));

  // 3b. Finite loadHistoryN * scale overflowing to Infinity must be rejected
  const overflowFatigue = buildFatigueSpecFromMotionStudy({
    targetBodyId: 'arm',
    loadHistoryN: [1e308, -1e308],
    stressPerNewtonMPa: 10,
    stressConcentrationKt: 2,
    ultimateStrengthMPa: 500,
    basquinStrengthCoeffMPa: 900,
    basquinExponentB: -0.09,
  });
  assert.equal(overflowFatigue.ok, false);

  const overflowScale = buildFatigueSpecFromMotionStudy({
    targetBodyId: 'arm',
    loadHistoryN: [1, 2],
    stressPerNewtonMPa: 1e308,
    stressConcentrationKt: 10,
    ultimateStrengthMPa: 500,
    basquinStrengthCoeffMPa: 900,
    basquinExponentB: -0.09,
  });
  assert.equal(overflowScale.ok, false);

  // 4. validateLoadVector rejects zero contactNormal ([0,0,0]) and non-string jointId / label
  const zeroNormalCase = {
    ...baseLoadCase,
    localLoads: [{ ...baseLoadCase.localLoads[0], contactNormal: [0, 0, 0] }],
  };
  assert.ok(validateMotionLoadCase(zeroNormalCase)?.includes('contactNormal'));

  const badJointIdCase = {
    ...baseLoadCase,
    localLoads: [{ ...baseLoadCase.localLoads[1], jointId: 123 }],
  };
  assert.ok(validateMotionLoadCase(badJointIdCase)?.includes('jointId'));

  const emptyJointIdCase = {
    ...baseLoadCase,
    localLoads: [{ ...baseLoadCase.localLoads[1], jointId: '   ' }],
  };
  assert.ok(validateMotionLoadCase(emptyJointIdCase)?.includes('jointId'));

  const badLabelCase = {
    ...baseLoadCase,
    localLoads: [{ ...baseLoadCase.localLoads[0], label: 42 }],
  };
  assert.ok(validateMotionLoadCase(badLabelCase)?.includes('label'));
});

test('Multi-DOF Seesaw Die contact solver handoff feeds directly into solveMotionLoadCaseStaticFea', () => {
  const sim = simulateSeesawDieMultiDof({
    frictionMu: 0.2,
    targetStrokeMm: 18,
    releaseTimeS: 1.0,
    durationS: 1.8,
    dtS: 0.01,
    torqueThresholdNmm: 2500,
  });

  assert.equal(validateMotionLoadCase(sim.feaLoadCaseHandoff), null);
  assert.ok(sim.peakContactForceN > 10);
  assert.ok(sim.events.some(e => e.kind === 'contact'));
  assert.ok(sim.events.some(e => e.kind === 'torque_exceedance'));

  // Solve 3D static FEA directly on a rocker arm mesh using the multi-DOF peak contact load case
  const rockerMesh = generateHexBoxFeaMesh([[-45, -6, 25], [5, 6, 45]], [6, 2, 2]);
  const fixedPivot = rockerMesh.boundaryNodes.minX.map(nodeIndex => ({ nodeIndex }));
  const feaRes = solveMotionLoadCaseStaticFea(sim.feaLoadCaseHandoff, rockerMesh.mesh, {
    material: 'aluminum-6061',
    constraints: fixedPivot,
    loadSelection: 'contact-only',
    distributionRadiusMM: 8,
  });

  assert.equal(feaRes.ok, true, feaRes.ok ? '' : feaRes.error);
  if (feaRes.ok) {
    assert.ok(feaRes.fea.converged, 'Static FEA from multi-DOF contact handoff must converge');
    assert.ok(feaRes.fea.maxVonMisesMPa > 0 && Number.isFinite(feaRes.fea.maxVonMisesMPa));
    assert.ok(feaRes.fea.maxDisplacementMM > 0 && Number.isFinite(feaRes.fea.maxDisplacementMM));
  }
});
