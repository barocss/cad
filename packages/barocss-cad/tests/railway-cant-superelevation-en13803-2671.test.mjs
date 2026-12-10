import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeRailwayCantEn13803 } from '../dist/index.js';

test('EN 13803 standard-gauge 200 km/h main-line curve verifies equilibrium cant, deficiency, excess & transition length', () => {
  const res = analyzeRailwayCantEn13803({
    maxPassengerSpeedKph: 200,
    minFreightSpeedKph: 100,
    curveRadiusM: 2000,
    appliedCantMm: 140,
  });

  // k_c ~ 11.802 -> D_eq,max = 11.802 * 40000 / 2000 = 236.05 mm; I = 96.05 mm <= 130 mm
  assert.ok(Math.abs(res.gaugeCantConstant - 11.802) < 0.01);
  assert.ok(res.equilibriumCantMaxMm > 235 && res.equilibriumCantMaxMm < 237);
  assert.ok(res.cantDeficiencyMm > 95 && res.cantDeficiencyMm < 97);
  // Freight at 100 km/h: D_eq,min = 59.0 mm -> excess E = 81.0 mm <= 110 mm
  assert.ok(res.cantExcessMm > 80 && res.cantExcessMm < 82);
  assert.equal(res.allEn13803ChecksPass, true);
  assert.ok(res.maxPermissibleSpeedKph > 200);
  // Rate of cant change governs: Lt = 140 * (200/3.6) / 50 = 155.56 m
  assert.ok(Math.abs(res.governingMinTransitionLengthM - (140 * (200 / 3.6)) / 50) < 1e-6);
  assert.ok(res.cantSlopeDenominator >= 400);
});

test('Too-short transition curve or excessive speed triggers EN 13803 rate & deficiency flags', () => {
  const failTransition = analyzeRailwayCantEn13803({
    maxPassengerSpeedKph: 200,
    minFreightSpeedKph: 100,
    curveRadiusM: 2000,
    appliedCantMm: 140,
    transitionLengthM: 80,
  });
  assert.equal(failTransition.withinCantLimit, true);
  assert.equal(failTransition.withinDeficiencyLimit, true);
  assert.equal(failTransition.withinTransitionLimits, false);
  assert.equal(failTransition.allEn13803ChecksPass, false);

  const failSpeed = analyzeRailwayCantEn13803({
    maxPassengerSpeedKph: 240,
    minFreightSpeedKph: 100,
    curveRadiusM: 2000,
    appliedCantMm: 140,
  });
  assert.equal(failSpeed.withinDeficiencyLimit, false);
  assert.equal(failSpeed.allEn13803ChecksPass, false);
});
