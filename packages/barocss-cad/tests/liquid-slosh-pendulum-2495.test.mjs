import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeRingBaffleDampingRatio,
  analyzeCylindricalTankSlosh,
  analyzeSphericalTankSlosh,
} from '../dist/index.js';

test('Cylindrical tank NASA SP-8009 slosh frequencies, mass conservation, and Miles ring-baffle damping', () => {
  // LOX rocket tank: R = 1.8 m, h = 4.0 m, rho = 1141 kg/m^3, 1g ground test, 0.2g lateral accel
  const slosh = analyzeCylindricalTankSlosh({
    tankRadiusM: 1.8,
    liquidDepthM: 4.0,
    liquidDensityKgPerM3: 1141,
    axialAccelMPerS2: 9.80665,
    modeCount: 3,
    lateralAccelMPerS2: 0.2 * 9.80665,
    ringBaffleWidthM: 0.18, // W/R = 0.10
    ringBaffleSubmergenceM: 0.27, // ds/R = 0.15
  });

  // Exact mass conservation: impulsive + sum(convective) == total liquid mass
  assert.ok(
    Math.abs(slosh.impulsiveMassKg + slosh.totalConvectiveMassKg - slosh.totalLiquidMassKg) < 1e-6,
  );
  assert.equal(slosh.modes.length, 3);

  // Deep-tank fundamental frequency f1 = sqrt(g * 1.84118 * tanh(1.84118 * 4/1.8) / 1.8) / (2*pi) ≈ 0.504 Hz
  const expectedF1 =
    Math.sqrt((9.80665 * 1.8411837813 * Math.tanh((1.8411837813 * 4.0) / 1.8)) / 1.8) /
    (2 * Math.PI);
  assert.ok(Math.abs(slosh.fundamentalFrequencyHz - expectedF1) < 1e-6);

  // Higher modes have higher frequencies and much smaller convective mass
  assert.ok(slosh.modes[1].naturalFrequencyHz > slosh.modes[0].naturalFrequencyHz);
  assert.ok(slosh.modes[2].naturalFrequencyHz > slosh.modes[1].naturalFrequencyHz);
  assert.ok(slosh.modes[0].convectiveMassKg > slosh.modes[1].convectiveMassKg * 10);

  // Wave height and overturning moment
  assert.ok(slosh.peakWaveHeightM !== null && Math.abs(slosh.peakWaveHeightM - 0.84 * 1.8 * 0.2) < 1e-9);
  assert.ok(slosh.totalOverturningMomentNM !== null && slosh.totalOverturningMomentNM > 1e5);

  // Miles ring baffle damping is positive and decreases sharply as submergence depth increases
  assert.ok(slosh.ringBaffleDampingRatio !== null && slosh.ringBaffleDampingRatio > 0.01 && slosh.ringBaffleDampingRatio < 0.25);
  const deeperBaffle = computeRingBaffleDampingRatio(1.8, 0.18, 0.9, slosh.peakWaveHeightM);
  assert.ok(deeperBaffle < slosh.ringBaffleDampingRatio * 0.3);
});

test('Spherical propellant tank volume, slosh frequency rise with fill, and mass decomposition', () => {
  // Half-full 2.0 m radius sphere: V = (2/3)*pi*R^3, lambda1 ≈ 1.56
  const half = analyzeSphericalTankSlosh({
    tankRadiusM: 2.0,
    liquidDepthM: 2.0,
    liquidDensityKgPerM3: 1000,
  });
  const expectedHalfVol = (2 / 3) * Math.PI * 8.0;
  assert.ok(Math.abs(half.liquidVolumeM3 - expectedHalfVol) < 1e-6);
  assert.ok(half.dimensionlessFrequencyLambda1 > 1.45 && half.dimensionlessFrequencyLambda1 < 1.85);
  assert.ok(Math.abs(half.convectiveMassKg + half.impulsiveMassKg - half.totalLiquidMassKg) < 1e-6);

  // Higher fill level (80% full) has higher fundamental slosh frequency than 20% full
  const lowFill = analyzeSphericalTankSlosh({
    tankRadiusM: 2.0,
    liquidDepthM: 0.8,
    liquidDensityKgPerM3: 1000,
  });
  const highFill = analyzeSphericalTankSlosh({
    tankRadiusM: 2.0,
    liquidDepthM: 3.2,
    liquidDensityKgPerM3: 1000,
  });
  assert.ok(highFill.fundamentalFrequencyHz > half.fundamentalFrequencyHz);
  assert.ok(half.fundamentalFrequencyHz > lowFill.fundamentalFrequencyHz);
  assert.ok(highFill.convectiveMassFraction < lowFill.convectiveMassFraction);
});
