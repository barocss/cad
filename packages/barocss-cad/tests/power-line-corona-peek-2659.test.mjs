import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeBundleConductorGeometry,
  analyzePowerLineCoronaPeek,
} from '../dist/index.js';

test('Bundle conductor GMR & Markt-Mengele factor match twin and quad analytical geometry', () => {
  const twin = computeBundleConductorGeometry(15, 2, 450);
  // R_b = 225 mm, r_eq = sqrt(2 * 15 * 225) = sqrt(6750) = 82.1584 mm
  assert.ok(Math.abs(twin.bundleRadiusMm - 225) < 1e-9);
  assert.ok(Math.abs(twin.equivalentRadiusMm - Math.sqrt(15 * 450)) < 1e-9);
  assert.ok(Math.abs(twin.marktMengeleFactor - (1 + 15 / 225)) < 1e-9);

  const quad = computeBundleConductorGeometry(14, 4, 450);
  // Square of side s = 450 -> R_b = 450 / sqrt(2) = 318.198 mm
  assert.ok(Math.abs(quad.bundleRadiusMm - 450 / Math.SQRT2) < 1e-9);
  assert.ok(quad.equivalentRadiusMm > twin.equivalentRadiusMm);
});

test('500 kV quad-bundle line is corona-free in fair weather while single-conductor 400 kV suffers corona loss', () => {
  const quad500Fair = analyzePowerLineCoronaPeek({
    lineToLineVoltageKv: 500,
    frequencyHz: 60,
    conductorRadiusMm: 14.5,
    phaseSpacingM: 11.5,
    subconductorsPerPhase: 4,
    bundleSpacingMm: 450,
    surfaceRoughnessFactor: 0.85,
    weatherCondition: 'fair',
    lineLengthKm: 200,
  });

  // Well-designed 500 kV quad bundle keeps E_max ~ 14-16 kV/cm < g_c ~ 18 kV/cm
  assert.ok(quad500Fair.maxSurfaceGradientKvPerCm > 12 && quad500Fair.maxSurfaceGradientKvPerCm < 17);
  assert.equal(quad500Fair.coronaFree, true);
  assert.equal(quad500Fair.totalLineCoronaLossKw, 0);
  assert.ok(quad500Fair.coronaMarginRatio > 1.1);
  assert.ok(quad500Fair.visualInceptionPhaseVoltageKv > quad500Fair.disruptiveCriticalPhaseVoltageKv);

  // Under foul weather (0.8x V_0) on an undersized single conductor at 400 kV, Peek corona loss is positive
  const single400Foul = analyzePowerLineCoronaPeek({
    lineToLineVoltageKv: 400,
    frequencyHz: 50,
    conductorRadiusMm: 15,
    phaseSpacingM: 8.5,
    subconductorsPerPhase: 1,
    surfaceRoughnessFactor: 0.85,
    weatherCondition: 'foul',
    lineLengthKm: 100,
  });
  assert.equal(single400Foul.coronaFree, false);
  assert.ok(single400Foul.maxSurfaceGradientKvPerCm > single400Foul.criticalGradientKvPerCm);
  assert.ok(single400Foul.totalThreePhaseLossKwPerKm > 5);
  assert.ok(
    Math.abs(single400Foul.totalLineCoronaLossKw - single400Foul.totalThreePhaseLossKwPerKm * 100) < 1e-9
  );
});
