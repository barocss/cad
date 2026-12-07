import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkBrep,
  evaluateCadPart,
  exportStep,
  loadCadPart,
  massPropertiesOf,
  saveCadPart,
} from '../dist/index.js';

// Nonplanar open degree-3 cubic NURBS rail (smooth S-curve climbing in X, Y, Z).
const openCubicRail = {
  degree: 3,
  knots: [0, 0, 0, 0, 1, 1, 1, 1],
  controlPoints: [
    [0, 0, 0],
    [30, 0, 10],
    [60, 28, 35],
    [90, 28, 60],
  ],
  weights: [1, 1, 1, 1],
};

function openSweepDoc(sectionLaw, half = 3) {
  return {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'sec',
        kind: 'sketch',
        profile: 'rectangle',
        min: [-half, -half],
        max: [half, half],
        plane: { origin: [0, 0, 0], normal: [30, 0, 10], xAxis: [0, 1, 0] },
      },
      {
        id: 'sw',
        kind: 'sweep-curve',
        sketch: 'sec',
        mode: 'exact',
        path: openCubicRail,
        ...(sectionLaw ? { sectionLaw } : {}),
      },
    ],
  };
}

test('open 3D cubic NURBS sweep supports smooth twist and taper sectionLaw with strict B-rep & STEP export', () => {
  const baseline = evaluateCadPart(openSweepDoc(undefined)).outputs[0];
  const baseVol = massPropertiesOf(baseline, 1).volume;

  const twistedTapered = evaluateCadPart(openSweepDoc({ twist: 45, scale: 0.7 }));
  const out = twistedTapered.outputs[0];
  const check = checkBrep(out.brep, { strict: true });
  assert.ok(check.valid, check.issues.join(', '));
  assert.equal(check.topology[0]?.genus, 0);
  assert.ok(out.sweepFit.sampledDeviationMM <= out.sweepFit.fitTargetMM);

  // Taper to 0.7 linearly: integral of (1 - 0.3u)^2 from 0 to 1 is (1 + 0.7 + 0.49)/3 = 0.73.
  const taperedVol = massPropertiesOf(out, 1).volume;
  const ratio = taperedVol / baseVol;
  assert.ok(ratio > 0.68 && ratio < 0.78, `expected tapered volume ratio ~0.73, got ${ratio}`);

  // Opposite twist + flare (scale > 1) also builds strict native B-rep and exports to STEP.
  const flared = evaluateCadPart(openSweepDoc({ twist: -30, scale: 1.25 })).outputs[0];
  const flaredCheck = checkBrep(flared.brep, { strict: true });
  assert.ok(flaredCheck.valid, flaredCheck.issues.join(', '));
  assert.ok(massPropertiesOf(flared, 1).volume > baseVol * 1.15);

  const step = exportStep(out.brep, { name: 'open-twisted-sweep' });
  assert.ok(step.includes('ISO-10303-21;') && step.includes('ADVANCED_BREP_SHAPE_REPRESENTATION'));

  // Serialization round-trip preserves sectionLaw and exact B-rep.
  const reopened = loadCadPart(saveCadPart(twistedTapered));
  assert.deepEqual(reopened.document.features[1].sectionLaw, { twist: 45, scale: 0.7 });
  assert.deepEqual(reopened.outputs[0].brep, out.brep);
});

test('open 3D cubic NURBS sweep refuses invalid or clearance-violating sectionLaw', () => {
  for (const law of [{ twist: 181, scale: 1 }, { twist: -181, scale: 1 }, { twist: 0, scale: 0 }, { twist: 0, scale: -1 }]) {
    assert.throws(() => evaluateCadPart(openSweepDoc(law)), err => err.code === 'SWEEP_SECTION_LAW');
  }
  assert.throws(
    () => evaluateCadPart(openSweepDoc({ twist: 0, scale: 50 })),
    err => err.code === 'OPEN_SWEEP_CLEARANCE',
  );
});
