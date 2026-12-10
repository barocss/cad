import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeGratingDiffractionAngleDeg,
  analyzeOpticalDiffractionGrating,
} from '../dist/index.js';

test('1200 grooves/mm diffraction grating satisfies exact Littrow autocollimation & dispersion equations', () => {
  // 1200 grooves/mm -> d = 833.333 nm, lambda = 500 nm, m = 1:
  // Littrow angle = asin(500 / (2 * 833.333)) = asin(0.3) = 17.4576 deg
  const res = analyzeOpticalDiffractionGrating({
    groovesPerMm: 1200,
    illuminatedWidthMm: 50,
    wavelengthNm: 500,
    diffractionOrder: 1,
    blazeAngleDeg: 17.4576,
    spectrometerFocalLengthMm: 500,
  });

  assert.equal(res.orderPropagates, true);
  assert.ok(Math.abs(res.groovePeriodNm - 1e6 / 1200) < 1e-9);
  assert.ok(Math.abs(res.littrowAngleDeg - 17.4576) < 0.002);
  // In Littrow mode, alpha === beta === theta_L
  assert.ok(Math.abs(res.incidenceAngleDeg - res.diffractionAngleDeg) < 1e-9);
  assert.ok(Math.abs(res.blazeWavelengthNm - 500) < 0.1);

  // Resolving power R = 1 * 1200 * 50 = 60,000 -> spectral resolution = 500 / 60000 = 0.00833 nm
  assert.equal(res.resolvingPower, 60000);
  assert.ok(Math.abs(res.spectralResolutionNm - 500 / 60000) < 1e-9);
  // Reciprocal linear dispersion = 833.333 * cos(17.46 deg) / 500 = 1.590 nm/mm
  assert.ok(Math.abs(res.reciprocalLinearDispersionNmPerMm - 1.59) < 0.01);
});

test('High-order evanescent wavelengths are detected when |m*lambda/d - sin(alpha)| >= 1', () => {
  // 1200 grooves/mm (d = 833.3 nm), lambda = 1200 nm, alpha = 0, m = 1 -> sin(beta) = 1.44 > 1 (evanescent!)
  const beta = computeGratingDiffractionAngleDeg({
    groovesPerMm: 1200,
    wavelengthNm: 1200,
    incidenceAngleDeg: 0,
    diffractionOrder: 1,
  });
  assert.equal(beta, null);
});
