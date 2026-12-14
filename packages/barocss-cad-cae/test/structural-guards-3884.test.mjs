import assert from 'node:assert/strict';
import test from 'node:test';
import {
  analyzeBoltedPryingAisc,
  analyzeCopvFilamentWinding,
  analyzeSteelWebCripplingAisc,
  analyzeVortexSheddingViv,
} from '../src/index.ts';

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
