import assert from 'node:assert/strict';
import test from 'node:test';
import {
  analyzeBoltedPryingAisc,
  analyzeCopvFilamentWinding,
  analyzeSteelWebCripplingAisc,
  analyzeVortexSheddingViv,
} from '../src/index.ts';
import {
  analyzeCompositeLaminateClt,
  analyzePlateGirderShear,
  computeLaminaReducedQ,
  computePlateGirderCv2,
  computePlateGirderKv,
  computeTransformedQbar,
} from '../src/structural.ts';

const NON_FINITE = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];

test('analyzeVortexSheddingViv rejects non-finite inputs and negative drag/added-mass coefficients (#3884)', () => {
  const base = {
    diameterM: 1.0,
    exposedLengthM: 25,
    naturalFrequencyHz: 3.5,
    structuralMassPerLengthKgM: 220,
    dampingRatio: 0.005,
    flowVelocityMs: 15,
    fluidDensityKgM3: 1.225,
    dynamicViscosityPaS: 1.81e-5,
    strouhalNumber: 0.2,
    dragCoeff: 1.2,
    addedMassCoeff: 1.0,
  };

  for (const key of Object.keys(base)) {
    for (const bad of NON_FINITE) {
      assert.throws(
        () => analyzeVortexSheddingViv({ ...base, [key]: bad }),
        RangeError,
        `expected RangeError for VIV ${key}=${String(bad)}`,
      );
    }
  }

  for (const key of ['dragCoeff', 'addedMassCoeff']) {
    assert.throws(
      () => analyzeVortexSheddingViv({ ...base, [key]: -0.5 }),
      RangeError,
      `expected RangeError for negative ${key}`,
    );
  }

  // Zero dragCoeff and addedMassCoeff remain valid physical limits (inviscid / vacuum baseline).
  const zeroCoeffs = analyzeVortexSheddingViv({ ...base, dragCoeff: 0, addedMassCoeff: 0 });
  assert.equal(zeroCoeffs.steadyDragForcePerLengthNM, 0);
  assert.equal(zeroCoeffs.totalSteadyDragForceN, 0);
  assert.equal(zeroCoeffs.effectiveMassPerLengthKgM, base.structuralMassPerLengthKgM);
  assert.ok(Number.isFinite(zeroCoeffs.scrutonNumber) && zeroCoeffs.scrutonNumber > 0);
  assert.ok(Number.isFinite(zeroCoeffs.resonantCrossFlowAmplitudeMm) && zeroCoeffs.resonantCrossFlowAmplitudeMm > 0);
});

test('analyzeSteelWebCripplingAisc rejects non-finite inputs instead of returning false-safe stiffenerRequired (#3884)', () => {
  const base = {
    sectionDepthMm: 500,
    webThicknessMm: 10,
    flangeThicknessMm: 16,
    filletDistanceKMm: 32,
    bearingLengthLbMm: 100,
    distanceFromMemberEndMm: 400,
    factoredLoadKn: 450,
    webYieldStrengthMpa: 345,
    elasticModulusMpa: 200000,
    stiffenerYieldStrengthMpa: 345,
    opposedFlangeForces: true,
  };

  const numericKeys = [
    'sectionDepthMm',
    'webThicknessMm',
    'flangeThicknessMm',
    'filletDistanceKMm',
    'bearingLengthLbMm',
    'distanceFromMemberEndMm',
    'factoredLoadKn',
    'webYieldStrengthMpa',
    'elasticModulusMpa',
    'stiffenerYieldStrengthMpa',
  ];

  for (const key of numericKeys) {
    for (const bad of NON_FINITE) {
      assert.throws(
        () => analyzeSteelWebCripplingAisc({ ...base, [key]: bad }),
        RangeError,
        `expected RangeError for web crippling ${key}=${String(bad)}`,
      );
    }
  }

  const ok = analyzeSteelWebCripplingAisc(base);
  assert.ok(Number.isFinite(ok.governingCapacityKn) && ok.governingCapacityKn > 0);
  assert.ok(Number.isFinite(ok.utilizationRatio) && ok.utilizationRatio > 0);
});

test('analyzeBoltedPryingAisc rejects non-finite inputs including infinite flangeThicknessMm (#3884)', () => {
  const base = {
    factoredTensionPerBoltKn: 140,
    boltDesignTensionCapacityKn: 220,
    flangeThicknessMm: 20,
    flangeTensileStrengthFuMpa: 450,
    tributaryLengthPerBoltMm: 100,
    boltDiameterMm: 24,
    boltHoleDiameterMm: 26,
    boltToStemDistanceBMm: 50,
    boltToEdgeDistanceAMm: 45,
    phiFlangeBending: 0.9,
  };

  for (const key of Object.keys(base)) {
    for (const bad of NON_FINITE) {
      assert.throws(
        () => analyzeBoltedPryingAisc({ ...base, [key]: bad }),
        RangeError,
        `expected RangeError for bolted prying ${key}=${String(bad)}`,
      );
    }
  }

  const ok = analyzeBoltedPryingAisc(base);
  assert.ok(Number.isFinite(ok.availableTensionPerBoltKn) && ok.availableTensionPerBoltKn > 0);
  assert.ok(Number.isFinite(ok.actualPryingForceQKn) && ok.actualPryingForceQKn >= 0);
});

test('analyzeCopvFilamentWinding rejects non-finite inputs across all 9 numeric fields (#3884)', () => {
  const base = {
    innerRadiusMm: 180,
    cylinderLengthMm: 900,
    polarBossRadiusMm: 45,
    operatingPressureMpa: 70,
    burstSafetyFactor: 2.25,
    helicalAngleDeg: 25,
    compositeFiberStrengthMpa: 2400,
    compositeDensityKgM3: 1580,
    linerAndBossMassKg: 6.5,
  };

  for (const key of Object.keys(base)) {
    for (const bad of NON_FINITE) {
      assert.throws(
        () => analyzeCopvFilamentWinding({ ...base, [key]: bad }),
        RangeError,
        `expected RangeError for COPV ${key}=${String(bad)}`,
      );
    }
  }

  const ok = analyzeCopvFilamentWinding(base);
  assert.ok(Number.isFinite(ok.totalWallThicknessMm) && ok.totalWallThicknessMm > 0);
  assert.ok(Number.isFinite(ok.overallPerformanceFactorKm) && ok.overallPerformanceFactorKm > 0);
});

test('composite-laminate-clt rejects non-finite nu12, angleDeg, loads, and unstable Tsai-Wu F12* instead of fail-open safe (#4127)', () => {
  const mat = {
    e1MPa: 140000,
    e2MPa: 10000,
    g12MPa: 5000,
    nu12: 0.3,
    xtMPa: 1500,
    xcMPa: 1200,
    ytMPa: 50,
    ycMPa: 200,
    s12MPa: 70,
  };

  // Non-finite nu12 and thermodynamic instability 1 - nu12*nu21 <= 0
  for (const badNu of [...NON_FINITE, 5.0, -5.0]) {
    assert.throws(
      () => computeLaminaReducedQ({ ...mat, nu12: badNu }),
      RangeError,
      `expected RangeError for nu12=${String(badNu)}`,
    );
  }

  // Non-finite ply orientation angleDeg
  for (const badAngle of NON_FINITE) {
    assert.throws(
      () => computeTransformedQbar(mat, badAngle),
      RangeError,
      `expected RangeError for angleDeg=${String(badAngle)}`,
    );
    assert.throws(
      () => analyzeCompositeLaminateClt([{ material: mat, angleDeg: badAngle, thicknessMM: 0.25 }], { nNPerMM: [100, 0, 0] }),
      RangeError,
    );
  }

  // Non-finite in-plane N or moment M load vectors must NEVER produce firstPlyFailureSafe: true
  for (const bad of NON_FINITE) {
    assert.throws(
      () => analyzeCompositeLaminateClt([{ material: mat, angleDeg: 0, thicknessMM: 0.25 }], { nNPerMM: [bad, 0, 0] }),
      RangeError,
      `expected RangeError for nNPerMM[0]=${String(bad)}`,
    );
    assert.throws(
      () => analyzeCompositeLaminateClt(
        [{ material: mat, angleDeg: 0, thicknessMM: 0.25 }],
        { nNPerMM: [0, 0, 0], mNMMPerMM: [0, bad, 0] },
      ),
      RangeError,
      `expected RangeError for mNMMPerMM[1]=${String(bad)}`,
    );
  }

  // Non-finite or open-envelope Tsai-Wu interaction |F12*| >= 1 must throw (even under extreme or zero load)
  for (const badF12 of [...NON_FINITE, -1.5, -1, 1, 1.5]) {
    assert.throws(
      () => analyzeCompositeLaminateClt(
        [{ material: { ...mat, tsaiWuInteractionStar: badF12 }, angleDeg: 0, thicknessMM: 0.25 }],
        { nNPerMM: [10000, 0, 0] },
      ),
      RangeError,
      `expected RangeError for tsaiWuInteractionStar=${String(badF12)}`,
    );
  }

  // Valid quasi-isotropic [0/45/-45/90]s laminate remains intact and finite
  const plies = [0, 45, -45, 90, 90, -45, 45, 0].map(angleDeg => ({ material: mat, angleDeg, thicknessMM: 0.125 }));
  const safeRes = analyzeCompositeLaminateClt(plies, { nNPerMM: [50, 0, 0] });
  assert.equal(safeRes.isSymmetric, true);
  assert.equal(safeRes.isBalanced, true);
  assert.equal(safeRes.firstPlyFailureSafe, true);
  assert.ok(Number.isFinite(safeRes.minTsaiWuReserveFactor) && safeRes.minTsaiWuReserveFactor > 1);

  const failRes = analyzeCompositeLaminateClt(plies, { nNPerMM: [2000, 0, 0] });
  assert.equal(failRes.firstPlyFailureSafe, false);
  assert.ok(Number.isFinite(failRes.minTsaiWuReserveFactor) && failRes.minTsaiWuReserveFactor < 1);

  // #5198: Weft-dominant ply (Y > 2*X) under 150% biaxial tensile overload must yield strictly
  // positive Tsai-Hill failure index (3.75) and finite RF < 1 (0.5164), never negative index / Infinity RF!
  const weft = {
    e1MPa: 25000, e2MPa: 75000, g12MPa: 5000, nu12: 0.1,
    xtMPa: 200, xcMPa: 200, ytMPa: 600, ycMPa: 600, s12MPa: 80,
  };
  const weftOverload = analyzeCompositeLaminateClt(
    [{ material: weft, angleDeg: 0, thicknessMM: 1 }],
    { nNPerMM: [300, 900, 0] },
  );
  // 300^2/200^2 - 300*900/600^2 + 900^2/600^2 = 2.25 - 0.75 + 2.25 = 3.75
  assert.ok(Math.abs(weftOverload.plies[0].tsaiHillIndex - 3.75) < 1e-9, `got ${weftOverload.plies[0].tsaiHillIndex}`);
  assert.ok(
    Math.abs(weftOverload.minTsaiHillReserveFactor - 1 / Math.sqrt(3.75)) < 1e-9,
    `got ${weftOverload.minTsaiHillReserveFactor}`,
  );
  assert.equal(weftOverload.firstPlyFailureSafe, false);

  // Exact 1<->2 rotational symmetry check against fiber-dominant dual ply
  const warp = {
    e1MPa: 75000, e2MPa: 25000, g12MPa: 5000, nu12: 0.3,
    xtMPa: 600, xcMPa: 600, ytMPa: 200, ycMPa: 200, s12MPa: 80,
  };
  const warpOverload = analyzeCompositeLaminateClt(
    [{ material: warp, angleDeg: 0, thicknessMM: 1 }],
    { nNPerMM: [900, 300, 0] },
  );
  assert.ok(Math.abs(warpOverload.plies[0].tsaiHillIndex - weftOverload.plies[0].tsaiHillIndex) < 1e-9);
});

test('steel-plate-girder-shear rejects NaN and invalid geometry/material/load parameters instead of fail-open passesAllChecks (#4128)', () => {
  // computePlateGirderKv: +Infinity -> 5.34 (unstiffened), NaN / -Infinity / <= 0 -> throws RangeError
  assert.equal(computePlateGirderKv(Number.POSITIVE_INFINITY), 5.34);
  assert.equal(computePlateGirderKv(3.5), 5.34);
  assert.ok(Math.abs(computePlateGirderKv(1.0) - 9.34) < 1e-12);
  for (const badAspect of [Number.NaN, Number.NEGATIVE_INFINITY, 0, -1.5]) {
    assert.throws(
      () => computePlateGirderKv(badAspect),
      RangeError,
      `expected RangeError for computePlateGirderKv(${String(badAspect)})`,
    );
  }

  // computePlateGirderCv2 rejects NaN / non-positive parameters
  for (const bad of [...NON_FINITE, 0, -10]) {
    assert.throws(() => computePlateGirderCv2(bad, 5.34, 345, 200000), RangeError);
    assert.throws(() => computePlateGirderCv2(100, bad, 345, 200000), RangeError);
    assert.throws(() => computePlateGirderCv2(100, 5.34, bad, 200000), RangeError);
    assert.throws(() => computePlateGirderCv2(100, 5.34, 345, bad), RangeError);
  }

  const base = {
    webDepthMm: 1200,
    webThicknessMm: 10,
    stiffenerSpacingMm: 1800,
    compFlangeWidthMm: 300,
    compFlangeThicknessMm: 20,
    tensFlangeWidthMm: 300,
    tensFlangeThicknessMm: 20,
    yieldStressMpa: 345,
    elasticModulusMpa: 200000,
    phiShear: 0.9,
    appliedShearVuKn: 900,
    providedStiffenerInertiaMm4: 5e6,
  };

  // All strictly-positive finite fields must reject NaN, ±Infinity, 0, and negative values
  for (const key of [
    'webDepthMm',
    'webThicknessMm',
    'compFlangeWidthMm',
    'compFlangeThicknessMm',
    'tensFlangeWidthMm',
    'tensFlangeThicknessMm',
    'yieldStressMpa',
    'elasticModulusMpa',
    'phiShear',
  ]) {
    for (const bad of [...NON_FINITE, 0, -10]) {
      assert.throws(
        () => analyzePlateGirderShear({ ...base, [key]: bad }),
        RangeError,
        `expected RangeError for plate girder ${key}=${String(bad)}`,
      );
    }
  }

  // stiffenerSpacingMm permits +Infinity (unstiffened) but rejects NaN, -Infinity, <= 0
  for (const badSpacing of [Number.NaN, Number.NEGATIVE_INFINITY, 0, -500]) {
    assert.throws(
      () => analyzePlateGirderShear({ ...base, stiffenerSpacingMm: badSpacing }),
      RangeError,
      `expected RangeError for stiffenerSpacingMm=${String(badSpacing)}`,
    );
  }
  const unstiffened = analyzePlateGirderShear({ ...base, stiffenerSpacingMm: Number.POSITIVE_INFINITY, appliedShearVuKn: 500 });
  assert.equal(unstiffened.plateBucklingCoeffKv, 5.34);
  assert.equal(unstiffened.tensionFieldEligible, false);
  assert.equal(unstiffened.requiredStiffenerInertiaIstMinMm4, 0);
  assert.ok(Number.isFinite(unstiffened.designShearPhiVnKn) && unstiffened.designShearPhiVnKn > 0);

  // appliedShearVuKn and providedStiffenerInertiaMm4 must reject NaN, ±Infinity, and negative values (never fail-open!)
  for (const key of ['appliedShearVuKn', 'providedStiffenerInertiaMm4']) {
    for (const bad of [...NON_FINITE, -1]) {
      assert.throws(
        () => analyzePlateGirderShear({ ...base, [key]: bad }),
        RangeError,
        `expected RangeError for plate girder ${key}=${String(bad)}`,
      );
    }
  }

  // Valid stiffened baseline succeeds cleanly
  const ok = analyzePlateGirderShear(base);
  assert.equal(ok.tensionFieldEligible, true);
  assert.ok(Number.isFinite(ok.designShearPhiVnKn) && ok.designShearPhiVnKn > 0);
  assert.ok(Number.isFinite(ok.shearUtilization) && ok.shearUtilization > 0);
  assert.equal(ok.passesAllChecks, true);
});
