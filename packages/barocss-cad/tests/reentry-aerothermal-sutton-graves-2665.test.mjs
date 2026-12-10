import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeSuttonGravesHeatFluxWPerM2,
  analyzeReentryAerothermal,
} from '../dist/index.js';

test('Allen-Eggers peak deceleration is independent of ballistic coefficient beta and peak heating occurs H*ln(3) higher', () => {
  const lowBeta = analyzeReentryAerothermal({
    planet: 'earth',
    entryVelocityMPerS: 7600,
    entryFlightPathAngleDeg: 3.0,
    ballisticCoefficientKgPerM2: 150,
    noseRadiusM: 1.5,
  });
  const highBeta = analyzeReentryAerothermal({
    planet: 'earth',
    entryVelocityMPerS: 7600,
    entryFlightPathAngleDeg: 3.0,
    ballisticCoefficientKgPerM2: 450,
    noseRadiusM: 1.5,
  });

  // Classic Allen-Eggers invariant: a_max does not depend on ballistic coefficient beta
  assert.ok(Math.abs(lowBeta.peakDecelerationEarthG - highBeta.peakDecelerationEarthG) < 1e-12);
  // Peak heating always occurs higher than peak deceleration by exactly H * ln(3) = 7.2 * 1.098612 = 7.910 km
  assert.ok(Math.abs(lowBeta.peakHeatingAltitudeKm - lowBeta.peakDecelAltitudeKm - 7.2 * Math.log(3)) < 1e-9);
  // Higher ballistic coefficient penetrates deeper -> higher peak heat flux & heat load by sqrt(3)
  assert.ok(
    Math.abs(highBeta.peakStagnationHeatFluxWPerCm2 / lowBeta.peakStagnationHeatFluxWPerCm2 - Math.sqrt(3)) < 1e-9
  );
  assert.ok(
    Math.abs(highBeta.integratedHeatLoadMjPerM2 / lowBeta.integratedHeatLoadMjPerM2 - Math.sqrt(3)) < 1e-9
  );
});

test('LEO Earth capsule and Mars entry verify Sutton-Graves flux, radiative wall temperature & Earth g-load', () => {
  const qDirect = computeSuttonGravesHeatFluxWPerM2('earth', 1e-3, 1.0, 7500);
  // 1.7415e-4 * sqrt(1e-3) * 7500^3 = 2.323e6 W/m^2
  assert.ok(Math.abs(qDirect - 2.32332e6) < 1000);

  const leoCapsule = analyzeReentryAerothermal({
    planet: 'earth',
    entryVelocityMPerS: 7600,
    entryFlightPathAngleDeg: 2.5,
    ballisticCoefficientKgPerM2: 320,
    noseRadiusM: 2.2,
    surfaceEmissivity: 0.85,
  });
  assert.ok(leoCapsule.peakDecelerationEarthG > 5 && leoCapsule.peakDecelerationEarthG < 8);
  assert.ok(leoCapsule.peakStagnationHeatFluxWPerCm2 > 40 && leoCapsule.peakStagnationHeatFluxWPerCm2 < 120);
  assert.ok(leoCapsule.radiativeEquilibriumTempK > 1600 && leoCapsule.radiativeEquilibriumTempK < 2200);
  assert.equal(leoCapsule.withinThermalLimit, true);
  assert.equal(leoCapsule.withinDecelLimit, true);

  const marsEntry = analyzeReentryAerothermal({
    planet: 'mars',
    entryVelocityMPerS: 5800,
    entryFlightPathAngleDeg: 14,
    ballisticCoefficientKgPerM2: 120,
    noseRadiusM: 1.15,
  });
  assert.ok(marsEntry.peakHeatingAltitudeKm > 25 && marsEntry.peakHeatingAltitudeKm < 65);
  assert.ok(marsEntry.peakStagnationHeatFluxWPerCm2 > 40 && marsEntry.peakStagnationHeatFluxWPerCm2 < 250);
});
