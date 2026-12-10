import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateWesOgeeProfileY,
  analyzeOgeeSpillway,
} from '../dist/index.js';

test('WES ogee crest profile passes through (0, 0) and hits exact -0.5*Hd at x = Hd', () => {
  assert.equal(evaluateWesOgeeProfileY(0, 4.0), 0);
  assert.ok(Math.abs(evaluateWesOgeeProfileY(4.0, 4.0) - -2.0) < 1e-12);
  assert.ok(evaluateWesOgeeProfileY(8.0, 4.0) < evaluateWesOgeeProfileY(4.0, 4.0));
});

test('30 m high concrete ogee spillway verifies discharge, Belanger jump, energy dissipation & USBR Type II basin', () => {
  const res = analyzeOgeeSpillway({
    designHeadHdM: 4.0,
    operatingHeadHeM: 4.0,
    netCrestLengthM: 40,
    crestHeightAboveApronPM: 30,
    crestToBasinDropZM: 28,
    numberOfPiers: 3,
    pierContractionCoeffKp: 0.01,
    abutmentContractionCoeffKa: 0.1,
    chuteHeadLossFraction: 0.1,
    tailwaterDepthM: 9.5,
  });

  // Le = 40 - 2*(3*0.01 + 0.10)*4 = 38.96 m; C = 2.18 -> Q = 2.18 * 38.96 * 8 = 679.46 m3/s
  assert.ok(Math.abs(res.effectiveCrestLengthM - 38.96) < 1e-9);
  assert.ok(Math.abs(res.totalDischargeM3PerS - 2.18 * 38.96 * 8) < 1e-6);

  // Verify supercritical toe energy conservation: y1 + q^2/(2*g*y1^2) == 0.9 * (28 + 4) = 28.8 m
  const eCheck = res.toeDepthY1M + (res.toeVelocityV1MPerS * res.toeVelocityV1MPerS) / (2 * 9.80665);
  assert.ok(Math.abs(eCheck - 28.8) < 1e-6);
  assert.ok(res.toeFroudeNumberFr1 > 6 && res.toeVelocityV1MPerS > 20);
  assert.equal(res.recommendedBasinType, 'type_II_high_velocity');
  assert.ok(res.sequentDepthY2M > 6 && res.sequentDepthY2M < 9.5);
  assert.equal(res.jumpContainedByTailwater, true);
  assert.ok(res.energyDissipationEfficiency > 0.55 && res.energyDissipationEfficiency < 0.78);
  assert.ok(res.dissipatedPowerMw > 80);
});
