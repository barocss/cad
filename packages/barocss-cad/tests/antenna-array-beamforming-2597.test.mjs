import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeArrayFactorLinear,
  analyzeAntennaArrayBeamforming,
} from '../dist/index.js';

test('Half-wavelength uniform ULA achieves exact directivity D = N and -13.2 dB sidelobe level', () => {
  // 16-element ULA at 10 GHz with exact d = lambda / 2
  const lambdaMm = 299.792458 / 10;
  const res = analyzeAntennaArrayBeamforming({
    elementCount: 16,
    frequencyGHz: 10,
    elementSpacingMm: lambdaMm / 2,
    steeringAngleDeg: 0,
    window: 'uniform',
  });

  // Exact analytical identity for half-wavelength uniform ULA: D = N = 16 (12.04 dBi)
  assert.ok(Math.abs(res.directivityLinear - 16) < 0.05);
  assert.ok(Math.abs(res.directivityDbi - 10 * Math.log10(16)) < 0.02);
  // First sidelobe of 16-element uniform ULA is ~ -13.15 dB
  assert.ok(res.peakSidelobeLevelDb < -12.8 && res.peakSidelobeLevelDb > -13.6);
  // HPBW ~ 0.886 / (16 * 0.5) rad = 6.34 deg
  assert.ok(Math.abs(res.hpbwDeg - res.broadsideUniformHpbwDeg) < 0.25);
  assert.equal(res.gratingLobeFree, true);
  assert.equal(res.maxGratingFreeScanAngleDeg, 90);
});

test('Beam steering broadens HPBW by ~1/cos(theta0) and Hamming taper suppresses sidelobes below -40 dB', () => {
  const lambdaMm = 299.792458 / 28; // 28 GHz 5G mmWave
  const broadside = analyzeAntennaArrayBeamforming({
    elementCount: 16,
    frequencyGHz: 28,
    elementSpacingMm: lambdaMm * 0.5,
    steeringAngleDeg: 0,
    window: 'uniform',
  });
  const steered = analyzeAntennaArrayBeamforming({
    elementCount: 16,
    frequencyGHz: 28,
    elementSpacingMm: lambdaMm * 0.5,
    steeringAngleDeg: 45,
    window: 'uniform',
  });
  // Scan broadening: HPBW(45 deg) ~ HPBW(0) / cos(45 deg) = sqrt(2) * HPBW(0)
  const broadeningRatio = steered.hpbwDeg / broadside.hpbwDeg;
  assert.ok(Math.abs(broadeningRatio - Math.SQRT2) < 0.08);
  // Peak AF occurs at steering angle
  assert.ok(
    Math.abs(
      computeArrayFactorLinear({
        elementCount: 16,
        spacingWavelengths: 0.5,
        steeringAngleDeg: 45,
        observationAngleDeg: 45,
      }) - 1,
    ) < 1e-12,
  );

  // Hamming window strongly suppresses sidelobes (~-38 to -42 dB vs -13.2 dB uniform)
  const hamming = analyzeAntennaArrayBeamforming({
    elementCount: 32,
    frequencyGHz: 28,
    elementSpacingMm: lambdaMm * 0.5,
    steeringAngleDeg: 0,
    window: 'hamming',
  });
  assert.ok(hamming.peakSidelobeLevelDb < -40);
  assert.ok(hamming.taperEfficiency > 0.7 && hamming.taperEfficiency < 0.9);
  const uniform32 = analyzeAntennaArrayBeamforming({
    elementCount: 32,
    frequencyGHz: 28,
    elementSpacingMm: lambdaMm * 0.5,
    steeringAngleDeg: 0,
    window: 'uniform',
  });
  assert.ok(hamming.hpbwDeg > uniform32.hpbwDeg);

  // Overspaced array (d = 0.75 lambda) steered to 45 deg triggers grating lobe (0.75 > 1/(1+sin45)=0.586)
  const overspaced = analyzeAntennaArrayBeamforming({
    elementCount: 8,
    frequencyGHz: 28,
    elementSpacingMm: lambdaMm * 0.75,
    steeringAngleDeg: 45,
  });
  assert.equal(overspaced.gratingLobeFree, false);
});
