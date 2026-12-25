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

test('straight vertical rail (L=35mm, k=0) with Twist=180 deg and Scale=2.0x..3.0x succeeds with exact frustum volume (#5301)', () => {
  const straightRail = {
    degree: 3,
    knots: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints: [
      [0, 0, 0],
      [0, 0, 35 / 3],
      [0, 0, (2 * 35) / 3],
      [0, 0, 35],
    ],
    weights: [1, 1, 1, 1],
  };
  const makeDoc = (twist, scale, rail = straightRail, plane = { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] }) => ({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sec', kind: 'sketch', profile: 'rectangle', min: [-4, -4], max: [4, 4], plane },
      { id: 'sw', kind: 'sweep-curve', sketch: 'sec', mode: 'exact', path: rail, sectionLaw: { twist, scale } },
    ],
  });

  // Exact frustum volume of 8x8 square scaling linearly from 1 to s over L = 35 mm:
  // V = L * A0 * (1 + s + s^2) / 3, where A0 = 64 mm^2.
  for (const [twist, scale] of [[180, 2.0], [180, 3.0], [-180, 2.0]]) {
    const out = evaluateCadPart(makeDoc(twist, scale)).outputs[0];
    const chk = checkBrep(out.brep, { strict: true });
    assert.equal(chk.valid, true, `twist=${twist}, scale=${scale} strict check failed: ${chk.issues.join('; ')}`);
    assert.equal(out.brep.bodies[0].kind, 'solid');
    assert.equal(out.brep.shells[0].closed, true);
    const expectedVol = (35 * 64 * (1 + scale + scale * scale)) / 3;
    const actualVol = massPropertiesOf(out, 1).volume;
    assert.ok(
      Math.abs(actualVol - expectedVol) / expectedVol < 2e-3,
      `twist=${twist}, scale=${scale}: expected frustum vol=${expectedVol.toFixed(2)}, got ${actualVol.toFixed(2)}`,
    );
  }

  // Tilted off-origin straight rail (Pillar 2: skew normal [-0.8, 0, 0.6], origin != [0,0,0])
  const p0 = [12, -7, 5];
  const dir = [-0.8, 0, 0.6];
  const ptAt = (f) => [p0[0] + dir[0] * 35 * f, p0[1] + dir[1] * 35 * f, p0[2] + dir[2] * 35 * f];
  const tiltedRail = {
    degree: 3,
    knots: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints: [ptAt(0), ptAt(1 / 3), ptAt(2 / 3), ptAt(1)],
    weights: [1, 1, 1, 1],
  };
  const tiltedOut = evaluateCadPart(
    makeDoc(180, 2.0, tiltedRail, { origin: p0, normal: dir, xAxis: [0, 1, 0] }),
  ).outputs[0];
  assert.equal(checkBrep(tiltedOut.brep, { strict: true }).valid, true);
  const tiltedExpected = (35 * 64 * (1 + 2 + 4)) / 3;
  assert.ok(Math.abs(massPropertiesOf(tiltedOut, 1).volume - tiltedExpected) / tiltedExpected < 2e-3);
});

test('#5423: open degree-2 quadratic 3D spline and 3-span C1 triple-knot cubic 3D spline support Twist=180 deg and Scale=0.5x', () => {
  // 1. 3-point degree-2 quadratic NURBS rail (elevated exactly to degree 3).
  const deg2Doc = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sec', kind: 'sketch', profile: 'rectangle', min: [-1, -1], max: [1, 1] },
      {
        id: 'sw',
        kind: 'sweep-curve',
        sketch: 'sec',
        mode: 'exact',
        path: { degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [[0, 0, 0], [18, 12, 15], [36, 2, 35]], weights: [1, 1, 1] },
        sectionLaw: { twist: 180, scale: 0.5 },
      },
    ],
  };
  const deg2Out = evaluateCadPart(deg2Doc).outputs[0];
  assert.equal(checkBrep(deg2Out.brep, { strict: true }).valid, true);
  const deg2Vol = massPropertiesOf(deg2Out, 1).volume;
  assert.ok(deg2Vol > 100 && deg2Vol < 140, `expected deg2 swept volume ~120, got ${deg2Vol}`);

  // 2. 4-point 3-span nonplanar C1 triple-knot cubic 3D spline with Twist=180 deg and Scale=0.5x.
  const cubic3SpanDoc = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sec', kind: 'sketch', profile: 'rectangle', min: [-1, -1], max: [1, 1] },
      {
        id: 'sw',
        kind: 'sweep-curve',
        sketch: 'sec',
        mode: 'exact',
        path: {
          degree: 3,
          knots: [0, 0, 0, 0, 1 / 3, 1 / 3, 1 / 3, 2 / 3, 2 / 3, 2 / 3, 1, 1, 1, 1],
          controlPoints: [
            [0, 0, 0], [7, 3, 4], [13, 12, 8],
            [20, 10, 12], [27, 8, 16], [35, -6, 25],
            [42, -4, 28], [49, -2, 31], [57, 8, 24],
            [64, 12, 20],
          ],
          weights: Array(10).fill(1),
        },
        sectionLaw: { twist: 180, scale: 0.5 },
      },
    ],
  };
  const cubic3Out = evaluateCadPart(cubic3SpanDoc).outputs[0];
  assert.equal(checkBrep(cubic3Out.brep, { strict: true }).valid, true);
  const cubic3Vol = massPropertiesOf(cubic3Out, 1).volume;
  assert.ok(cubic3Vol > 170 && cubic3Vol < 230, `expected 3-span cubic swept volume ~198.5, got ${cubic3Vol}`);
});
