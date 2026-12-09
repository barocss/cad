import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeSullivanResidenceTimeMin,
  analyzeRotaryKiln,
} from '../dist/index.js';

test('Sullivan residence time formula matches exact USBM scaling', () => {
  // L = 60 m, Di = 3.6 m, slope = 2.0 deg, N = 2.0 rpm, theta_r = 36 deg (sqrt=6)
  // tau = 1.77 * 60 * 6 / (2.0 * 3.6 * 2.0) = 637.2 / 14.4 = 44.25 min
  const tau = computeSullivanResidenceTimeMin(60, 3.6, 2.0, 2.0, 36);
  assert.ok(Math.abs(tau - 44.25) < 1e-9);
});

test('industrial cement/lime rotary kiln fill fraction, rolling Froude regime, power & shell heat loss', () => {
  // 4.0 m ID x 65 m long rotary kiln, 2.5 deg slope, 1.8 rpm, 120 t/h limestone/clinker (1450 kg/m^3)
  const res = analyzeRotaryKiln({
    innerDiameterM: 4.0,
    outerDiameterM: 4.5,
    lengthM: 65,
    slopeDeg: 2.5,
    rotationalSpeedRpm: 1.8,
    solidsThroughputTph: 120,
    solidsBulkDensityKgPerM3: 1450,
    angleOfReposeDeg: 36,
    internalTempC: 1100,
    ambientTempC: 25,
  });

  // Residence time ~ 38.4 min, fill fraction ~ 5%–15% optimal rolling bed
  assert.ok(res.residenceTimeMin > 30 && res.residenceTimeMin < 45);
  assert.equal(res.isFillWithinRecommendedRange, true);
  assert.equal(res.bedMotionRegime, 'rolling');
  // Critical speed for 4.0 m ID = 42.3 / sqrt(4) ≈ 21.15 rpm
  assert.ok(Math.abs(res.criticalSpeedRpm - 21.14) < 0.2);
  // Required drive motor power for 4 m x 65 m kiln ~ 150–600 kW
  assert.ok(res.requiredMotorPowerKw > 100 && res.requiredMotorPowerKw < 700);
  assert.ok(res.driveTorqueKnM > 400);
  // Refractory-lined outer shell temperature realistically 150–380 C
  assert.ok(res.outerShellSurfaceTempC > 120 && res.outerShellSurfaceTempC < 420);
  assert.ok(res.shellHeatLossKw > 1000 && res.shellHeatLossKw < 8000);
});

test('increasing kiln rotational speed reduces solids residence time and volumetric fill fraction', () => {
  const base = {
    innerDiameterM: 3.5,
    lengthM: 50,
    slopeDeg: 2.0,
    solidsThroughputTph: 80,
    solidsBulkDensityKgPerM3: 1400,
  };
  const slow = analyzeRotaryKiln({ ...base, rotationalSpeedRpm: 1.5 });
  const fast = analyzeRotaryKiln({ ...base, rotationalSpeedRpm: 3.0 });

  assert.ok(Math.abs(slow.residenceTimeMin / fast.residenceTimeMin - 2.0) < 1e-9);
  assert.ok(Math.abs(slow.volumetricFillFraction / fast.volumetricFillFraction - 2.0) < 1e-9);
});
