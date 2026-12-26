import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeBellevilleDiscSpring,
  analyzeHelicalTorsionSpring,
} from '../src/index.ts';

test('Belleville Conical Disc Spring (DIN 2092 / Almen-Laszlo): exact zero-rate plateau at h0/t=sqrt(2), snap-through & series/parallel stack', () => {
  // 1. Constant-force zero-rate Belleville disc: h0 / t = sqrt(2) -> instantaneous rate k(s = h0) == 0 EXACTLY!
  const t = 1.0;
  const h0Zero = Math.SQRT2 * t;
  const zeroRate = analyzeBellevilleDiscSpring({
    outerDiameterMM: 40,
    innerDiameterMM: 20, // delta = 2.0 -> DIN 2092 K1 = 0.6942
    thicknessMM: t,
    coneHeightMM: h0Zero,
    stackDeflectionMM: h0Zero, // compressed flat s = h0
  });

  assert.equal(zeroRate.characteristicRegime, 'constant-force-zero-rate');
  assert.ok(Math.abs(zeroRate.dinFactors.K1 - 0.6942) < 0.005, `unexpected DIN K1=${zeroRate.dinFactors.K1}`);
  // Analytical derivative dF/ds at s = h0 = sqrt(2)*t is identically ZERO!
  assert.ok(Math.abs(zeroRate.instantaneousRateNPerMM) < 1e-6, `expected zero tangent rate at s=h0, got ${zeroRate.instantaneousRateNPerMM}`);
  assert.ok(zeroRate.stressesMPa.upperInnerSigmaI < 0, 'upper inner rim must be in compression');

  // 2. Bistable snap-through disc (h0 / t = 3.0 > 2*sqrt(2)) exhibits negative stiffness at s = h0
  const bistable = analyzeBellevilleDiscSpring({
    outerDiameterMM: 40,
    innerDiameterMM: 20,
    thicknessMM: 1.0,
    coneHeightMM: 3.0,
    stackDeflectionMM: 3.0,
  });
  assert.equal(bistable.characteristicRegime, 'snap-through-bistable');
  assert.ok(bistable.instantaneousRateNPerMM < 0, 'bistable disc must have negative rate at s=h0');

  // 3. Series/Parallel stack scaling: 2 parallel x 4 series -> 2x force, 4x deflection, 0.5x rate vs 1 disc!
  const single = analyzeBellevilleDiscSpring({
    outerDiameterMM: 50,
    innerDiameterMM: 25.4,
    thicknessMM: 2.0,
    coneHeightMM: 1.4,
    stackDeflectionMM: 1.0,
  });
  const stack = analyzeBellevilleDiscSpring({
    outerDiameterMM: 50,
    innerDiameterMM: 25.4,
    thicknessMM: 2.0,
    coneHeightMM: 1.4,
    parallelCount: 2,
    seriesCount: 4,
    stackDeflectionMM: 4.0, // 4x deflection -> exact same 1.0 mm per disc!
  });
  assert.equal(stack.totalDiscCount, 8);
  assert.ok(Math.abs(stack.idealForceN - 2 * single.idealForceN) < 1e-6);
  assert.ok(Math.abs(stack.instantaneousRateNPerMM - 0.5 * single.instantaneousRateNPerMM) < 1e-6);
  assert.ok(stack.loadingForceWithFrictionN > stack.idealForceN);
  assert.ok(stack.unloadingForceWithFrictionN < stack.idealForceN);
});

test('Helical Torsion Spring (Shigley Ch. 10): exact angular rate, Wahl Ki bending stress & wind-up arbor clearance', () => {
  // Music wire d = 2.0 mm, mean D = 16 mm (C = 8), Nb = 6 coils, legs 20 mm each, wound 180 deg (0.5 turn)
  const sp = analyzeHelicalTorsionSpring({
    wireDiameterMM: 2.0,
    meanCoilDiameterMM: 16.0,
    activeCoilsNb: 6,
    legLengthsMM: [20, 20],
    deflectionAngleDeg: 180,
    arborDiameterMM: 12.5,
  });

  // Exact Wahl Ki for C = 8: (4*64 - 8 - 1) / (4*8*7) = 247 / 224 = 1.10267857
  assert.equal(sp.springIndexC, 8);
  assert.ok(Math.abs(sp.wahlBendingFactorKi - 247 / 224) < 1e-9);

  // Exact Ne = 6 + 40 / (3 * pi * 16)
  const expectedNe = 6 + 40 / (3 * Math.PI * 16);
  const expectedRate = (207_000 * 16) / (64 * 16 * expectedNe);
  assert.ok(Math.abs(sp.equivalentTurnsNe - expectedNe) < 1e-9);
  assert.ok(Math.abs(sp.angularRateNmmPerRad - expectedRate) < 1e-6);
  assert.ok(Math.abs(sp.torqueNmm - expectedRate * Math.PI) < 1e-6);

  // Exact wind-up inner diameter contraction: D' = 6*16 / (6 + 0.5) = 14.7692 -> Di' = 12.7692 mm > 12.5 mm arbor!
  const expectedWoundDi = (6 * 16) / 6.5 - 2.0;
  assert.equal(sp.unloadedInnerDiameterMM, 14.0);
  assert.ok(Math.abs(sp.woundInnerDiameterMM - expectedWoundDi) < 1e-9);
  assert.equal(sp.clearsArbor, true);

  // Oversized 13.0 mm arbor fits unloaded (14 mm ID) but MUST bind during 180-deg wind-up (12.77 mm ID)!
  const binds = analyzeHelicalTorsionSpring({
    wireDiameterMM: 2.0,
    meanCoilDiameterMM: 16.0,
    activeCoilsNb: 6,
    legLengthsMM: [20, 20],
    deflectionAngleDeg: 180,
    arborDiameterMM: 13.0,
  });
  assert.equal(binds.clearsArbor, false);
  assert.ok((binds.arborClearanceMM ?? 0) < 0);
});

test('#5207: bistable Belleville friction hysteresis opposes motion when idealForceN < 0 and torsion spring validates legs & |torque|', () => {
  // Bistable snap-through regime: h0/t = 3.5 -> negative ideal force at s = 4.4 mm
  const bistable = analyzeBellevilleDiscSpring({
    outerDiameterMM: 50,
    innerDiameterMM: 25,
    thicknessMM: 1.0,
    coneHeightMM: 3.5,
    parallelCount: 3,
    seriesCount: 1,
    stackDeflectionMM: 4.4,
    discFrictionMu: 0.08,
  });
  assert.equal(bistable.characteristicRegime, 'snap-through-bistable');
  assert.ok(bistable.idealForceN < 0, `expected negative snap-through force, got ${bistable.idealForceN}`);
  assert.ok(
    bistable.loadingForceWithFrictionN > bistable.idealForceN &&
    bistable.idealForceN > bistable.unloadingForceWithFrictionN,
    `friction must oppose motion: loading (${bistable.loadingForceWithFrictionN}) > ideal (${bistable.idealForceN}) > unloading (${bistable.unloadingForceWithFrictionN})`,
  );

  // Torsion spring rejects negative leg lengths
  assert.throws(
    () => analyzeHelicalTorsionSpring({
      wireDiameterMM: 2.0,
      meanCoilDiameterMM: 16.0,
      activeCoilsNb: 6,
      legLengthsMM: [-10, 20],
      appliedTorqueNmm: 500,
    }),
    /non-negative/,
  );

  // Negative signed torque uses magnitude |appliedTorqueNmm| instead of clamping to 0 (Infinity SF)
  const posT = analyzeHelicalTorsionSpring({
    wireDiameterMM: 2.0,
    meanCoilDiameterMM: 16.0,
    activeCoilsNb: 6,
    appliedTorqueNmm: 500,
  });
  const negT = analyzeHelicalTorsionSpring({
    wireDiameterMM: 2.0,
    meanCoilDiameterMM: 16.0,
    activeCoilsNb: 6,
    appliedTorqueNmm: -500,
  });
  assert.equal(negT.torqueNmm, 500);
  assert.ok(Math.abs(negT.maxBendingStressMPa - posT.maxBendingStressMPa) < 1e-12);
  assert.ok(Math.abs(negT.yieldSafetyFactor - posT.yieldSafetyFactor) < 1e-12);
  assert.ok(Number.isFinite(negT.yieldSafetyFactor));
});
