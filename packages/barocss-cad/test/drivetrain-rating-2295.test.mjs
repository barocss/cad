import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeGearPairAgma,
  analyzeBearingLifeIso281,
} from '../dist/index.js';

test('AGMA 2001-D04 Spur & Helical Gear Rating: exact forces, Cp, closed-loop ratedPowerW & helical thrust', () => {
  const spur = analyzeGearPairAgma({
    normalModuleMM: 3,
    pinionTeeth: 20,
    gearTeeth: 60,
    faceWidthMM: 30,
    pressureAngleDeg: 20,
    pinionRpm: 1500,
    transmittedPowerW: 15_000,
    pinionMaterial: 'through-hardened-steel-350hb',
    gearMaterial: 'through-hardened-steel-350hb',
    qualityNumberQv: 8,
    enclosure: 'commercial',
    designLifeHours: 10_000,
    reliability: 0.99,
    targetSafetyFactor: 1.5,
  });

  // Exact gear kinematics
  assert.equal(spur.isHelical, false);
  assert.ok(Math.abs(spur.pinionPitchDiameterMM - 60) < 1e-9);
  assert.ok(Math.abs(spur.gearPitchDiameterMM - 180) < 1e-9);
  assert.ok(Math.abs(spur.centerDistanceMM - 120) < 1e-9);
  assert.ok(Math.abs(spur.gearRatio - 3.0) < 1e-9);
  assert.ok(Math.abs(spur.gearRpm - 500) < 1e-9);

  // Exact pitch-line velocity V = pi * 60 * 1500 / 60000 = 4.712389 m/s
  const expectedV = (Math.PI * 60 * 1500) / 60_000;
  const expectedTp = 15_000 / ((2 * Math.PI * 1500) / 60);
  const expectedWt = (2000 * expectedTp) / 60;
  const expectedWr = expectedWt * Math.tan((20 * Math.PI) / 180);
  assert.ok(Math.abs(spur.pitchLineVelocityMPerS - expectedV) < 1e-9);
  assert.ok(Math.abs(spur.pinionTorqueNm - expectedTp) < 1e-9);
  assert.ok(Math.abs(spur.tangentialForceN - expectedWt) < 1e-6);
  assert.ok(Math.abs(spur.radialForceN - expectedWr) < 1e-6);
  assert.equal(spur.axialThrustForceN, 0);

  // Steel-on-steel AGMA elastic coefficient Cp = sqrt(E / (2*pi*(1 - nu^2))) ~= 190.27 sqrt(MPa)
  const expectedCp = Math.sqrt(207_000 / (2 * Math.PI * (1 - 0.30 * 0.30)));
  assert.ok(Math.abs(spur.factors.Cp - expectedCp) < 1e-6, `unexpected steel Cp=${spur.factors.Cp}`);
  assert.ok(spur.factors.Kv > 1.0 && spur.factors.Kv < 1.5);
  assert.ok(spur.factors.Km > 1.0 && spur.factors.Km < 1.6);

  // Closed-loop verification: running at spur.ratedPowerW must hit targetSafetyFactor = 1.500000!
  const atRated = analyzeGearPairAgma({
    normalModuleMM: 3,
    pinionTeeth: 20,
    gearTeeth: 60,
    faceWidthMM: 30,
    pressureAngleDeg: 20,
    pinionRpm: 1500,
    transmittedPowerW: spur.ratedPowerW,
    pinionMaterial: 'through-hardened-steel-350hb',
    gearMaterial: 'through-hardened-steel-350hb',
    qualityNumberQv: 8,
    enclosure: 'commercial',
    designLifeHours: 10_000,
    reliability: 0.99,
    targetSafetyFactor: 1.5,
  });
  assert.ok(
    Math.abs(atRated.minSafetyFactor - 1.5) < 1e-6,
    `expected ratedPowerW to hit SF=1.5, got ${atRated.minSafetyFactor}`,
  );

  // Carburized Grade 2 steel & 20-deg helical gear: non-zero axial thrust + significantly higher power rating
  const helicalCarb = analyzeGearPairAgma({
    normalModuleMM: 3,
    pinionTeeth: 20,
    gearTeeth: 60,
    faceWidthMM: 30,
    pressureAngleDeg: 20,
    helixAngleDeg: 20,
    pinionRpm: 1500,
    transmittedPowerW: 15_000,
    pinionMaterial: 'carburized-steel-grade2',
    gearMaterial: 'carburized-steel-grade2',
    qualityNumberQv: 10,
    enclosure: 'precision',
    targetSafetyFactor: 1.5,
  });
  assert.equal(helicalCarb.isHelical, true);
  assert.ok(Math.abs(helicalCarb.axialThrustForceN - helicalCarb.tangentialForceN * Math.tan((20 * Math.PI) / 180)) < 1e-6);
  assert.ok(helicalCarb.ratedPowerW > spur.ratedPowerW * 2.5);
  assert.equal(helicalCarb.passesTargetSafetyFactor, true);
});

test('ISO 281 Rolling Bearing Life: exact L10/L10h, 99% reliability a1, axial thrust X/Y & Palmgren-Miner variable duty', () => {
  // SKF 6208 deep-groove ball bearing: C = 30.7 kN, C0 = 19.0 kN, 1500 RPM, pure radial Fr = 4000 N
  const pureRadial = analyzeBearingLifeIso281({
    bearingType: 'deep-groove-ball',
    dynamicLoadRatingC_N: 30_700,
    staticLoadRatingC0_N: 19_000,
    rpm: 1500,
    radialLoadN: 4_000,
    axialLoadN: 0,
    reliability: 0.90,
  });

  const expectedL10 = Math.pow(30_700 / 4_000, 3);
  const expectedL10h = (1e6 / (60 * 1500)) * expectedL10;
  assert.equal(pureRadial.lifeExponentP, 3);
  assert.ok(Math.abs(pureRadial.equivalentDynamicLoadP_N - 4_000) < 1e-9);
  assert.ok(Math.abs(pureRadial.L10MillionRevs - expectedL10) < 1e-6);
  assert.ok(Math.abs(pureRadial.L10hHours - expectedL10h) < 1e-4);
  assert.ok(Math.abs(pureRadial.staticSafetyFactorS0 - 19_000 / 4_000) < 1e-9);
  assert.equal(pureRadial.reliabilityFactorA1, 1.0);

  // 99% survival reliability + heavy axial thrust Fa = 3000 N (Fa/Fr = 0.75 > e)
  const combined99 = analyzeBearingLifeIso281({
    bearingType: 'deep-groove-ball',
    dynamicLoadRatingC_N: 30_700,
    staticLoadRatingC0_N: 19_000,
    rpm: 1500,
    radialLoadN: 4_000,
    axialLoadN: 3_000,
    reliability: 0.99,
  });
  assert.ok(combined99.equivalentDynamicLoadP_N > 6_000, 'axial thrust must trigger X2*Fr + Y2*Fa');
  assert.ok(combined99.reliabilityFactorA1 > 0.20 && combined99.reliabilityFactorA1 < 0.28);
  assert.ok(combined99.LnahHours < pureRadial.L10hHours * 0.08);

  // Palmgren-Miner 2-stage variable duty on cylindrical roller bearing (p = 10/3)
  // Stage 1: 50% time at 1000 RPM, Fr = 5000 N; Stage 2: 50% time at 2000 RPM, Fr = 10000 N
  const duty = analyzeBearingLifeIso281({
    bearingType: 'cylindrical-roller',
    dynamicLoadRatingC_N: 80_000,
    staticLoadRatingC0_N: 70_000,
    dutyCycle: [
      { timeFraction: 0.5, rpm: 1000, radialLoadN: 5_000 },
      { timeFraction: 0.5, rpm: 2000, radialLoadN: 10_000 },
    ],
  });
  const p = 10 / 3;
  const expectedPeq = Math.pow((0.5 * 1000 * Math.pow(5000, p) + 0.5 * 2000 * Math.pow(10000, p)) / (0.5 * 1000 + 0.5 * 2000), 1 / p);
  assert.ok(Math.abs(duty.lifeExponentP - p) < 1e-12);
  assert.ok(Math.abs(duty.equivalentRpm - 1500) < 1e-9);
  assert.ok(Math.abs(duty.equivalentDynamicLoadP_N - expectedPeq) < 1e-6);
  assert.ok(Math.abs(duty.staticSafetyFactorS0 - 70_000 / 10_000) < 1e-9);
});
