import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeAdhesiveLapJoint,
  analyzeFiniteWingAero,
  analyzeSupersonicObliqueShock,
  computePrandtlMeyerAngleDeg,
  generateNaca4Airfoil,
  solvePrandtlMeyerExpansion,
} from '../src/index.ts';

// ============================================================================
// #3820: Unified NACA 4-Digit Code & Explicit Parameter Domain Validation
// ============================================================================

test('#3820: parseNaca4Params enforces identical physical/finite domain validation for spec.code and explicit params', () => {
  // Invalid 4-digit codes: zero thickness ('0000', '2400'), excessive thickness ('0045', '0099'),
  // and cambered airfoil with zero camber position ('2012', '4015').
  for (const badCode of ['0000', '2400', '2012', '4015', '0045', '0099', '123', 'abcd']) {
    assert.throws(
      () => generateNaca4Airfoil({ code: badCode }),
      /NACA 4-digit/,
      `code="${badCode}" must be rejected`,
    );
    assert.throws(
      () => analyzeFiniteWingAero({
        nacaCode: badCode,
        spanM: 10,
        meanChordM: 1.5,
        angleOfAttackDeg: 4,
        airspeedMPerSec: 50,
      }),
      /NACA 4-digit/,
      `analyzeFiniteWingAero(nacaCode="${badCode}") must be rejected`,
    );
  }

  // Invalid explicit parameters matching the exact same domain rules (m in [0, 0.1], t in (0, 0.4], m===0 || p in (0, 1))
  const badExplicit = [
    { maxCamberFraction: 0.02, maxCamberPosFraction: 0, thicknessRatio: 0.12 },
    { maxCamberFraction: 0.12, maxCamberPosFraction: 0.4, thicknessRatio: 0.12 },
    { maxCamberFraction: -0.01, maxCamberPosFraction: 0.4, thicknessRatio: 0.12 },
    { maxCamberFraction: 0.02, maxCamberPosFraction: 1.0, thicknessRatio: 0.12 },
    { maxCamberFraction: 0, maxCamberPosFraction: 0, thicknessRatio: 0 },
    { maxCamberFraction: 0, maxCamberPosFraction: 0, thicknessRatio: 0.45 },
    { maxCamberFraction: Number.NaN, maxCamberPosFraction: 0.4, thicknessRatio: 0.12 },
    { maxCamberFraction: 0.02, maxCamberPosFraction: Number.NaN, thicknessRatio: 0.12 },
    { maxCamberFraction: 0, maxCamberPosFraction: 0, thicknessRatio: Number.POSITIVE_INFINITY },
  ];
  for (const spec of badExplicit) {
    assert.throws(
      () => generateNaca4Airfoil(spec),
      /NACA 4-digit/,
      `explicit spec ${JSON.stringify(spec)} must be rejected`,
    );
  }

  // Non-finite chordMM / panelCountPerSide / finite-wing parameters rejected
  assert.throws(() => generateNaca4Airfoil({ code: '2412', chordMM: Number.NaN }), /chordMM/);
  assert.throws(() => generateNaca4Airfoil({ code: '2412', chordMM: Number.POSITIVE_INFINITY }), /chordMM/);
  assert.throws(() => generateNaca4Airfoil({ code: '2412', panelCountPerSide: Number.NaN }), /panelCountPerSide/);

  // Valid symmetric ('0012', '0040') & cambered ('2412', '4415') sections remain exact and consistent
  const n2412 = generateNaca4Airfoil({ code: '2412', chordMM: 100 });
  assert.equal(n2412.maxCamberFraction, 0.02);
  assert.equal(n2412.maxCamberPosFraction, 0.4);
  assert.equal(n2412.thicknessRatio, 0.12);
  assert.ok(n2412.crossSectionAreaMM2 > 750 && n2412.crossSectionAreaMM2 < 900);
  assert.ok(n2412.zeroLiftAngleDeg < -1.8 && n2412.zeroLiftAngleDeg > -2.3);

  const n0040 = generateNaca4Airfoil({ code: '0040', chordMM: 100 });
  assert.equal(n0040.thicknessRatio, 0.4);
  assert.ok(Math.abs(n0040.zeroLiftAngleDeg) < 1e-12);
  assert.ok(n0040.maxThicknessMM > 39 && n0040.maxThicknessMM <= 40.5);
});

// ============================================================================
// #3821: Prandtl-Meyer Expansion Bounded Bracket & Finite Guards
// ============================================================================

test('#3821: solvePrandtlMeyerExpansion guards non-finite inputs and prevents Infinity overflow near vacuum limit', () => {
  const gamma = 1.4;
  const nuMaxDeg = (Math.sqrt((gamma + 1) / (gamma - 1)) - 1) * 90;
  const nu1Deg = computePrandtlMeyerAngleDeg(2.0, gamma);

  // 1. Vacuum-limit-indistinguishable turn (nu2Deg = nuMaxDeg - 1e-13) MUST throw instead of overflowing hi -> Infinity!
  assert.throws(
    () => solvePrandtlMeyerExpansion(2.0, (nuMaxDeg - nu1Deg) - 1e-13, gamma),
    /vacuum limit/,
  );
  assert.throws(
    () => solvePrandtlMeyerExpansion(2.0, (nuMaxDeg - nu1Deg) - 1e-9, gamma),
    /vacuum limit/,
  );
  assert.throws(
    () => solvePrandtlMeyerExpansion(2.0, nuMaxDeg - nu1Deg, gamma),
    /vacuum/,
  );

  // 2. Non-finite inputs to solvePrandtlMeyerExpansion, computePrandtlMeyerAngleDeg, analyzeSupersonicObliqueShock MUST throw
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(() => solvePrandtlMeyerExpansion(bad, 10, 1.4), /finite/);
    assert.throws(() => solvePrandtlMeyerExpansion(2.0, bad, 1.4), /finite/);
    assert.throws(() => solvePrandtlMeyerExpansion(2.0, 10, bad), /finite/);
    assert.throws(() => computePrandtlMeyerAngleDeg(bad, 1.4), /finite/);
    assert.throws(() => computePrandtlMeyerAngleDeg(2.0, bad), /finite/);
    assert.throws(
      () => analyzeSupersonicObliqueShock({ upstreamMach: bad, deflectionAngleDeg: 10, gamma: 1.4 }),
      /finite/,
    );
    assert.throws(
      () => analyzeSupersonicObliqueShock({ upstreamMach: 2.5, deflectionAngleDeg: bad, gamma: 1.4 }),
      /finite/,
    );
    assert.throws(
      () => analyzeSupersonicObliqueShock({ upstreamMach: 2.5, deflectionAngleDeg: 10, gamma: bad }),
      /finite/,
    );
  }

  // 3. Exact textbook Prandtl-Meyer expansion (M1 = 2.0, turn = 15 deg, gamma = 1.4 -> nu2 = 41.37976 deg -> M2 ≈ 2.59845)
  const exp = solvePrandtlMeyerExpansion(2.0, 15.0, 1.4);
  assert.ok(Number.isFinite(exp.downstreamMach) && Math.abs(exp.downstreamMach - 2.59845) < 1e-4);
  assert.ok(Math.abs(computePrandtlMeyerAngleDeg(exp.downstreamMach, 1.4) - (nu1Deg + 15.0)) < 1e-9);
  assert.ok(exp.staticPressureRatioP2OverP1 > 0 && exp.staticPressureRatioP2OverP1 < 1);
  assert.ok(exp.staticTemperatureRatioT2OverT1 > 0 && exp.staticTemperatureRatioT2OverT1 < 1);

  // 4. Zero-turn expansion returns exact identity without bisection jitter
  const zeroTurn = solvePrandtlMeyerExpansion(2.5, 0, 1.4);
  assert.equal(zeroTurn.downstreamMach, 2.5);
  assert.equal(zeroTurn.staticPressureRatioP2OverP1, 1);
  assert.equal(zeroTurn.staticTemperatureRatioT2OverT1, 1);

  // 5. High-Mach finite expansion (M1 = 2 -> M2 ~ 500) converges cleanly with finite Mach and exact nu(M2)
  const nuAt500 = computePrandtlMeyerAngleDeg(500, 1.4);
  const highMach = solvePrandtlMeyerExpansion(2.0, nuAt500 - nu1Deg, 1.4);
  assert.ok(Number.isFinite(highMach.downstreamMach));
  assert.ok(Math.abs(highMach.downstreamMach - 500) / 500 < 1e-9);
});

// ============================================================================
// #3822: Adhesive Lap Joint Poisson Ratio & Yield Strength Validation
// ============================================================================

test('#3822: analyzeAdhesiveLapJoint rejects invalid poissonRatio & yieldStrengthMPa instead of returning NaN/Infinity peel SF', () => {
  const baseInput = {
    jointKind: 'single-lap',
    adherend1: { modulusMPa: 70000, poissonRatio: 0.33, thicknessMM: 2.0, yieldStrengthMPa: 276 },
    adherend2: { modulusMPa: 70000, poissonRatio: 0.33, thicknessMM: 2.0, yieldStrengthMPa: 276 },
    adhesive: {
      modulusMPa: 2500,
      shearModulusMPa: 900,
      thicknessMM: 0.2,
      shearStrengthMPa: 30,
      peelStrengthMPa: 40,
      plasticShearStrainToFailure: 0.2,
    },
    overlapLengthMM: 25,
    bondWidthMM: 25,
    appliedLoadN: 5000,
  };

  // 1. Invalid poissonRatio on adherend1 or adherend2 (>= 0.5, <= -1, NaN, Infinity) MUST throw
  for (const badNu of [0.5, 1.0, 1.2, -1.0, -1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(
      () => analyzeAdhesiveLapJoint({
        ...baseInput,
        adherend1: { ...baseInput.adherend1, poissonRatio: badNu },
      }),
      /adherend1\.poissonRatio/,
      `adherend1.poissonRatio=${badNu} must throw`,
    );
    assert.throws(
      () => analyzeAdhesiveLapJoint({
        ...baseInput,
        adherend2: { ...baseInput.adherend2, poissonRatio: badNu },
      }),
      /adherend2\.poissonRatio/,
      `adherend2.poissonRatio=${badNu} must throw`,
    );
  }

  // 2. Invalid yieldStrengthMPa (<= 0, NaN, Infinity) on adherend1 or adherend2 MUST throw
  for (const badYield of [0, -100, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => analyzeAdhesiveLapJoint({
        ...baseInput,
        adherend1: { ...baseInput.adherend1, yieldStrengthMPa: badYield },
      }),
      /adherend1\.yieldStrengthMPa/,
    );
    assert.throws(
      () => analyzeAdhesiveLapJoint({
        ...baseInput,
        adherend2: { ...baseInput.adherend2, yieldStrengthMPa: badYield },
      }),
      /adherend2\.yieldStrengthMPa/,
    );
  }

  // 3. Valid single-lap joint produces strictly finite positive peel stress & finite peelSafetyFactor
  const single = analyzeAdhesiveLapJoint(baseInput);
  assert.ok(Number.isFinite(single.peakPeelStressMPa) && single.peakPeelStressMPa > 0);
  assert.ok(Number.isFinite(single.peelSafetyFactor) && single.peelSafetyFactor > 0);
  assert.ok(Math.abs(single.peelSafetyFactor - baseInput.adhesive.peelStrengthMPa / single.peakPeelStressMPa) < 1e-12);
  assert.ok(Number.isFinite(single.golandReissnerBendingFactorK) && single.golandReissnerBendingFactorK > 0 && single.golandReissnerBendingFactorK <= 1);

  // 4. Valid auxetic adherend (-1 < nu < 0) succeeds with finite stresses
  const auxetic = analyzeAdhesiveLapJoint({
    ...baseInput,
    adherend1: { ...baseInput.adherend1, poissonRatio: -0.4 },
    adherend2: { ...baseInput.adherend2, poissonRatio: -0.4 },
  });
  assert.ok(Number.isFinite(auxetic.peakPeelStressMPa) && auxetic.peakPeelStressMPa > 0);
  assert.ok(Number.isFinite(auxetic.peelSafetyFactor) && auxetic.peelSafetyFactor > 0);

  // 5. Balanced symmetric double-lap joint (E1*t1 == 2*E2*t2) preserves exact zero peel stress & Infinity peelSafetyFactor
  const balancedDoubleLap = analyzeAdhesiveLapJoint({
    ...baseInput,
    jointKind: 'double-lap',
    adherend1: { ...baseInput.adherend1, thicknessMM: 4.0 },
    adherend2: { ...baseInput.adherend2, thicknessMM: 2.0 },
  });
  assert.equal(balancedDoubleLap.peakPeelStressMPa, 0);
  assert.equal(balancedDoubleLap.peelSafetyFactor, Infinity);

  // #5206: Unbalanced double-lap joint (E1*t1 != 2*E2*t2) develops non-zero transverse peel stress
  const unbalancedDoubleLap = analyzeAdhesiveLapJoint({
    ...baseInput,
    jointKind: 'double-lap',
    adherend1: { modulusMPa: 210000, poissonRatio: 0.3, thicknessMM: 10.0, yieldStrengthMPa: 400 },
    adherend2: { modulusMPa: 70000, poissonRatio: 0.33, thicknessMM: 1.0, yieldStrengthMPa: 276 },
  });
  assert.ok(unbalancedDoubleLap.peakPeelStressMPa > 0);
  assert.ok(Number.isFinite(unbalancedDoubleLap.peelSafetyFactor));

  // #5206: Dissimilar adherends (Ti-6Al-4V thin high-yield + Al-6063 thick low-yield) evaluate yield SF per adherend
  const dissimilar = analyzeAdhesiveLapJoint({
    jointKind: 'single-lap',
    adherend1: { modulusMPa: 114000, poissonRatio: 0.34, thicknessMM: 1.2, yieldStrengthMPa: 900 },
    adherend2: { modulusMPa: 69000, poissonRatio: 0.33, thicknessMM: 8.0, yieldStrengthMPa: 150 },
    adhesive: {
      modulusMPa: 2500,
      shearModulusMPa: 900,
      thicknessMM: 0.2,
      shearStrengthMPa: 30,
      peelStrengthMPa: 40,
    },
    overlapLengthMM: 25,
    bondWidthMM: 25,
    appliedLoadN: 6000,
  });
  // Adherend 1 (Ti, Sy=900, stress ~572 MPa -> SF ~1.57) and Adherend 2 (Al, Sy=150, stress <40 MPa -> SF >3.7)
  // Must NOT divide Al's 150 MPa by Ti's 572 MPa (which falsely gave SF=0.262 -> adherend-yield)!
  assert.notEqual(dissimilar.governingMode, 'adherend-yield');

  // #5206: Volkersen shear stress profile is continuous across beta = 20 (no 2.00x jump at xi = 0)
  // beta = (L/2) * sqrt((G_a/t_a) * (2/(E*t))) -> tune L so beta = 19.9998 vs 20.0002
  const kBeta = Math.sqrt((900 / 0.1) * (2 / (70000 * 1.0))); // 0.50709255 mm^-1
  const below20 = analyzeAdhesiveLapJoint({
    ...baseInput,
    adherend1: { modulusMPa: 70000, poissonRatio: 0.33, thicknessMM: 1.0, yieldStrengthMPa: 500 },
    adherend2: { modulusMPa: 70000, poissonRatio: 0.33, thicknessMM: 1.0, yieldStrengthMPa: 500 },
    adhesive: { ...baseInput.adhesive, thicknessMM: 0.1 },
    overlapLengthMM: (2 * 19.9998) / kBeta,
  });
  const above20 = analyzeAdhesiveLapJoint({
    ...baseInput,
    adherend1: { modulusMPa: 70000, poissonRatio: 0.33, thicknessMM: 1.0, yieldStrengthMPa: 500 },
    adherend2: { modulusMPa: 70000, poissonRatio: 0.33, thicknessMM: 1.0, yieldStrengthMPa: 500 },
    adhesive: { ...baseInput.adhesive, thicknessMM: 0.1 },
    overlapLengthMM: (2 * 20.0002) / kBeta,
  });
  const ratioJump = below20.minVolkersenShearMPa / above20.minVolkersenShearMPa;
  assert.ok(
    Math.abs(ratioJump - 1.0) < 0.01,
    `Volkersen minShear must be continuous across beta=20, got ratio ${ratioJump}`,
  );
});
