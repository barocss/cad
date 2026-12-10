import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateAiryTransmission,
  analyzeFabryPerotEtalon,
} from '../dist/index.js';

test('Airy transmission reaches peak at phi = 2*pi*m, drops to 0.5*T_max at exact FWHM half-phase, and obeys mirror loss', () => {
  const R = 0.95;
  assert.ok(Math.abs(evaluateAiryTransmission(0, R) - 1.0) < 1e-12);
  assert.ok(Math.abs(evaluateAiryTransmission(2 * Math.PI, R) - 1.0) < 1e-12);

  // Half-maximum occurs at sin(phi/2) = (1 - R) / (2 * sqrt(R))
  const phiHalf = 2 * Math.asin((1 - R) / (2 * Math.sqrt(R)));
  assert.ok(Math.abs(evaluateAiryTransmission(phiHalf, R) - 0.5) < 1e-12);

  // Mirror loss A = 0.01 with R = 0.95 -> T_max = ((0.05 - 0.01)/0.05)^2 = 0.64
  assert.ok(Math.abs(evaluateAiryTransmission(0, R, 0.01) - 0.64) < 1e-12);
});

test('10 mm fused-silica telecom etalon at 1550 nm verifies FSR, finesse, FWHM, Q-factor & photon lifetime', () => {
  const res = analyzeFabryPerotEtalon({
    mirrorReflectivityR: 0.96,
    cavitySpacingMm: 10,
    refractiveIndexN: 1.444,
    wavelengthNm: 1550,
    mirrorLossA: 0.002,
  });

  // OPD = 2 * 1.444 * 10 = 28.88 mm -> FSR = c / 0.02888 = 10.3806 GHz
  assert.ok(Math.abs(res.opticalPathDifferenceMm - 28.88) < 1e-9);
  assert.ok(Math.abs(res.fsrGhz - 10.380625) < 1e-3);
  // Finesse ~ pi * sqrt(0.96) / 0.04 = 76.95
  assert.ok(res.reflectionFinesse > 76 && res.reflectionFinesse < 78);
  // FWHM = FSR / Finesse ~ 134.9 MHz
  assert.ok(res.fwhmMhz > 130 && res.fwhmMhz < 140);
  // Contrast ratio = ((1 + 0.96)/(1 - 0.96))^2 = 49^2 = 2401
  assert.ok(Math.abs(res.contrastRatio - 2401) < 1e-6);
  // Peak transmission = ((0.04 - 0.002)/0.04)^2 = 0.95^2 = 0.9025
  assert.ok(Math.abs(res.peakTransmission - 0.9025) < 1e-9);
  // Q == resolvingPower == m * finesse
  assert.ok(Math.abs(res.cavityQualityFactorQ - res.resolvingPower) / res.resolvingPower < 1e-9);
  assert.ok(res.photonLifetimeNs > 1.0 && res.photonLifetimeNs < 1.5);
});
