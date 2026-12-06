import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CLASS_A_ZEBRA_WGSL,
  evaluateBicubicPatch,
  measureBoundaryContinuity,
  matchClassABoundary,
  sculptPatchControlPoints,
  evaluateZebraStripeIntensity,
  buildCurvatureComb,
} from '../dist/viewer/index.js';

/**
 * Constructs a realistic automotive hood-to-fender bicubic Bézier pair (master + slave)
 * where the raw slave patch initially has a visible G1 tangent kink (> 8°) and G2 curvature jump.
 */
function createHoodFenderPatchPair() {
  const masterCps = [];
  for (let i = 0; i < 4; i++) {
    const u = i / 3;
    const x = -180 + u * 180; // [-180, 0] mm
    for (let j = 0; j < 4; j++) {
      const v = j / 3;
      const y = -110 + v * 220; // [-110, 110] mm
      // Sculpted hood crown + gentle character ridge along y=0
      const crown = 42 * (1 - 0.55 * (x / 180) * (x / 180)) * (1 - 0.35 * (y / 110) * (y / 110));
      const ridge = 7.5 * Math.exp(-((y / 48) ** 2)) * (0.4 + 0.6 * u);
      masterCps.push([x, y, crown + ridge]);
    }
  }

  // Raw fender slave patch: starts near x=0 with deliberate G0 micro-gap, G1 crease kink, & G2 curvature break
  const slaveCps = [];
  for (let i = 0; i < 4; i++) {
    const u = i / 3;
    const x = u * 180; // [0, 180] mm
    for (let j = 0; j < 4; j++) {
      const v = j / 3;
      const y = -110 + v * 220;
      const seamZ = masterCps[3 * 4 + j][2];
      // Deliberate G1 kink: drops steeply right after x=0 with mismatched concavity
      const kinkDrop = -24 * u - 14 * u * u + 6 * u * Math.sin(v * Math.PI);
      const microGap = i === 0 ? 0.35 : 0;
      slaveCps.push([x, y, seamZ + kinkDrop + microGap]);
    }
  }

  return {
    master: { id: 'hood-master', controlPoints: masterCps },
    slave: { id: 'fender-slave', controlPoints: slaveCps },
  };
}

test('CLASS_A_ZEBRA_WGSL exposes cylindrical zebra, isophote, and curvature heatmap fragment modes', () => {
  assert.match(CLASS_A_ZEBRA_WGSL, /@fragment\s+fn fs_class_a/);
  assert.match(CLASS_A_ZEBRA_WGSL, /params\.mode == 0u/);
  assert.match(CLASS_A_ZEBRA_WGSL, /params\.mode == 1u/);
  assert.match(CLASS_A_ZEBRA_WGSL, /reflect\(-v, n\)/);

  const z0 = evaluateZebraStripeIntensity([0, 0, 1], [0.2, 0.1, 0.97], {
    stripeCount: 16,
    stripeAngleRad: 0,
    mode: 'zebra',
  });
  const zRot = evaluateZebraStripeIntensity([0, 0, 1], [0.2, 0.1, 0.97], {
    stripeCount: 16,
    stripeAngleRad: Math.PI / 4,
    mode: 'zebra',
  });
  const sweepDiff = [0, 0.15, 0.3, 0.45, 0.6].some((a) => {
    const zA = evaluateZebraStripeIntensity([0.2, 0.1, 0.97], [0.35, -0.25, 0.9], {
      stripeCount: 16,
      stripeAngleRad: a,
      mode: 'zebra',
    });
    const zB = evaluateZebraStripeIntensity([0.2, 0.1, 0.97], [0.35, -0.25, 0.9], {
      stripeCount: 16,
      stripeAngleRad: a + 0.12,
      mode: 'zebra',
    });
    return Math.abs(zA - zB) > 0.05;
  });
  const iso = evaluateZebraStripeIntensity([0.2, 0.1, 0.97], [0, 0, 1], {
    stripeCount: 14,
    mode: 'isophote',
  });

  assert.ok(z0 >= 0 && z0 <= 1);
  assert.ok(zRot >= 0 && zRot <= 1);
  assert.ok(iso >= 0 && iso <= 1);
  assert.equal(sweepDiff, true, 'stripeAngleRad rotation should visibly change Zebra stripe phase');
});

test('matchClassABoundary heals raw automotive fender-hood seam to Class-A G2 & G3 tolerances', () => {
  const { master, slave } = createHoodFenderPatchPair();

  const before = measureBoundaryContinuity(master, slave, 21);
  assert.ok(before.maxPositionGapMM > 0.1, `expected initial G0 gap, got ${before.maxPositionGapMM}`);
  assert.ok(before.maxTangentErrorDeg > 5.0, `expected G1 kink > 5°, got ${before.maxTangentErrorDeg}°`);
  assert.equal(before.passesG1, false);
  assert.equal(before.passesG2, false);

  // G1 match removes position gap & tangent break
  const g1 = matchClassABoundary(master, slave, { order: 'G1', verifySamples: 21 });
  assert.ok(g1.after.maxPositionGapMM < 1e-4);
  assert.ok(g1.after.maxTangentErrorDeg < 0.05);
  assert.equal(g1.after.passesG1, true);

  // G2 match achieves < 0.05 deg tangent error AND < 0.01 curvature error across entire seam
  const g2 = matchClassABoundary(master, slave, { order: 'G2', verifySamples: 25 });
  assert.equal(g2.order, 'G2');
  assert.ok(g2.after.maxPositionGapMM < 1e-4, `G0 gap ${g2.after.maxPositionGapMM}`);
  assert.ok(g2.after.maxTangentErrorDeg < 0.05, `G1 err ${g2.after.maxTangentErrorDeg}°`);
  assert.ok(g2.after.maxCurvatureError < 0.01, `G2 err ${g2.after.maxCurvatureError}`);
  assert.equal(g2.after.passesG1, true);
  assert.equal(g2.after.passesG2, true);
  assert.ok(g2.maxCvDisplacementMM > 0);

  // Verify Gaussian & Mean curvature continuity across seam after G2 match
  for (const v of [0.1, 0.35, 0.5, 0.75, 0.9]) {
    const sm = evaluateBicubicPatch(master, 1, v);
    const ss = evaluateBicubicPatch(g2.matchedSlave, 0, v);
    assert.ok(
      Math.abs(sm.meanCurvature - ss.meanCurvature) < 1e-6,
      `mean curvature mismatch at v=${v}: ${sm.meanCurvature} vs ${ss.meanCurvature}`,
    );
    assert.ok(
      Math.abs(sm.gaussianCurvature - ss.gaussianCurvature) < 1e-6,
      `gaussian curvature mismatch at v=${v}: ${sm.gaussianCurvature} vs ${ss.gaussianCurvature}`,
    );
  }

  // G3 match preserves G2 and aligns 3rd-order acceleration rows cleanly
  const g3 = matchClassABoundary(master, slave, { order: 'G3', tangentScale: 1.0, verifySamples: 21 });
  assert.equal(g3.after.passesG2, true);
  assert.equal(g3.after.maxPositionGapMM, 0);
  assert.equal(g3.after.maxTangentErrorDeg, 0);
  assert.equal(g3.after.maxCurvatureError, 0);
});

test('sculptPatchControlPoints supports mirror symmetry, fairing, and G2 boundary-row locking', () => {
  const { master, slave } = createHoodFenderPatchPair();
  const g2 = matchClassABoundary(master, slave, { order: 'G2', tangentScale: 1.0 });

  // Sculpt outer row (u=3) with lockRowsU=3 so G2 boundary rows u=0,1,2 stay untouched
  const sculpted = sculptPatchControlPoints(g2.matchedSlave, {
    targetU: 3,
    targetV: 0,
    delta: [0, 0, 14],
    falloffRadius: 1.6,
    mirrorAxis: 'y',
    lockRowsU: 3,
    fairingWeight: 0.15,
  });

  // Boundary continuity across master u=1 -> sculpted slave u=0 must remain exact G2!
  const afterSculpt = measureBoundaryContinuity(master, sculpted, 21);
  assert.equal(afterSculpt.passesG2, true, 'lockRowsU=3 must keep G2 boundary match invariant');
  assert.ok(afterSculpt.maxTangentErrorDeg < 0.01);
  assert.ok(afterSculpt.maxCurvatureError < 1e-4);

  // Mirror symmetry across v=0 and v=3 for delta=[0,0,14] (Z unchanged under mirrorAxis='y')
  const zLeft = sculpted.controlPoints[3 * 4 + 0][2] - g2.matchedSlave.controlPoints[3 * 4 + 0][2];
  const zRight = sculpted.controlPoints[3 * 4 + 3][2] - g2.matchedSlave.controlPoints[3 * 4 + 3][2];
  assert.ok(Math.abs(zLeft - 14) < 1e-6);
  assert.ok(Math.abs(zRight - 14) < 1e-6);
});

test('buildCurvatureComb reveals seam curvature jump before match and continuous comb after G2 match', () => {
  const { master, slave } = createHoodFenderPatchPair();
  const g2 = matchClassABoundary(master, slave, { order: 'G2', tangentScale: 1.0 });

  const combMaster = buildCurvatureComb(master, 'u', 0.5, 25, 400);
  const combRawSlave = buildCurvatureComb(slave, 'u', 0.5, 25, 400);
  const combMatchedSlave = buildCurvatureComb(g2.matchedSlave, 'u', 0.5, 25, 400);

  assert.equal(combMaster.teeth.length, 25);
  assert.ok(combMaster.maxAbsCurvature > 0);

  const masterEndK = combMaster.teeth[combMaster.teeth.length - 1].curvature;
  const rawStartK = combRawSlave.teeth[0].curvature;
  const matchedStartK = combMatchedSlave.teeth[0].curvature;

  assert.ok(
    Math.abs(masterEndK - rawStartK) > 2e-4,
    `expected curvature comb discontinuity before match: ${masterEndK} vs ${rawStartK}`,
  );
  assert.ok(
    Math.abs(masterEndK - matchedStartK) < 1e-6,
    `expected continuous curvature comb after G2 match: ${masterEndK} vs ${matchedStartK}`,
  );
});
