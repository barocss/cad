import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeBriggsDispersionSigmas,
  analyzeAtmosphericGaussianPlume,
} from '../dist/index.js';

test('Briggs rural dispersion sigmas decrease monotonically from unstable Class A to stable Class F', () => {
  const a = computeBriggsDispersionSigmas('A', 1000);
  const d = computeBriggsDispersionSigmas('D', 1000);
  const f = computeBriggsDispersionSigmas('F', 1000);
  assert.ok(a.sigmaYM > d.sigmaYM && d.sigmaYM > f.sigmaYM);
  assert.ok(a.sigmaZM > d.sigmaZM && d.sigmaZM > f.sigmaZM);
});

test('Industrial power-plant stack plume verifies Briggs buoyant rise, Gaussian peak C_max & off-centerline decay', () => {
  const center = analyzeAtmosphericGaussianPlume({
    emissionRateGPerS: 120,
    physicalStackHeightM: 80,
    stackExitDiameterM: 3.0,
    stackExitVelocityMPerS: 16,
    stackExitTempK: 420,
    ambientTempK: 293.15,
    windSpeedAtStackMPerS: 5.0,
    stabilityClass: 'C',
    receptorDownwindXM: 1200,
    receptorCrosswindYM: 0,
    airQualityLimitUgPerM3: 300,
  });

  assert.ok(center.buoyancyFluxM4PerS3 > 80);
  assert.ok(center.plumeRiseM > 60 && center.plumeRiseM < 200);
  assert.ok(center.effectiveStackHeightM > 140);
  assert.ok(center.maxGroundConcentrationUgPerM3 >= center.receptorConcentrationUgPerM3);
  assert.ok(center.distanceToMaxConcentrationM > 800 && center.distanceToMaxConcentrationM < 5000);
  assert.equal(center.meetsAirQualityLimit, true);

  // Crosswind offset y = 200 m strictly reduces concentration by exp(-0.5*(y/sigma_y)^2)
  const offAxis = analyzeAtmosphericGaussianPlume({
    emissionRateGPerS: 120,
    physicalStackHeightM: 80,
    stackExitDiameterM: 3.0,
    stackExitVelocityMPerS: 16,
    stackExitTempK: 420,
    ambientTempK: 293.15,
    windSpeedAtStackMPerS: 5.0,
    stabilityClass: 'C',
    receptorDownwindXM: 1200,
    receptorCrosswindYM: 200,
  });
  const expectedRatio = Math.exp(-0.5 * Math.pow(200 / center.sigmaYM, 2));
  assert.ok(
    Math.abs(offAxis.receptorConcentrationUgPerM3 / center.receptorConcentrationUgPerM3 - expectedRatio) < 1e-9
  );
});
