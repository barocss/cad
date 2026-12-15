import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFatigueSpecFromMotionStudy,
  buildStaticFeaInputFromMotionLoadCase,
  evaluateMotionStudyFatigue,
  generateHexBoxFeaMesh,
  parseMotionLoadCaseJson,
  serializeMotionLoadCaseJson,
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
