import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeSelbergFlutterSpeed,
  analyzeBridgeAerodynamicFlutter,
} from '../dist/index.js';

test('long-span streamlined box-girder suspension bridge Selberg flutter, divergence & Scruton number', () => {
  // Great Belt / Humber-class streamlined box deck: B = 31 m, m = 22,700 kg/m, Im = 2.47e6 kg*m^2/m
  // f_h = 0.10 Hz, f_t = 0.278 Hz (ratio 2.78), design flutter check wind speed = 55 m/s
  const res = analyzeBridgeAerodynamicFlutter({
    deckWidthM: 31,
    deckMassKgPerM: 22700,
    polarInertiaKgM2PerM: 2.47e6,
    verticalFreqHz: 0.1,
    torsionalFreqHz: 0.278,
    structuralLogDecrement: 0.03,
    momentSlopePerRad: 1.0,
    designFlutterCheckSpeedMPerS: 55,
    sectionFlutterFactor: 0.9,
  });

  // Radius of gyration r = sqrt(2.47e6 / 22700) ≈ 10.43 m
  assert.ok(Math.abs(res.massRadiusOfGyrationRM - 10.43) < 0.1);
  // Great Belt Selberg flat-plate flutter speed is ~ 76.0 m/s; section-adjusted (0.9) ~ 68.4 m/s
  assert.ok(res.selbergFlatPlateFlutterSpeedMPerS > 74 && res.selbergFlatPlateFlutterSpeedMPerS < 80);
  assert.ok(res.criticalFlutterSpeedMPerS > 65 && res.criticalFlutterSpeedMPerS < 75);
  // Static divergence speed exceeds coupled flutter speed
  assert.ok(res.staticDivergenceSpeedMPerS > res.criticalFlutterSpeedMPerS);
  assert.equal(res.governingInstabilityMode, 'coupled-flutter');
  assert.ok(res.scrutonNumber > 0.8 && res.scrutonNumber < 2.0);
  assert.equal(res.passesFlutterCheck, true);
});

test('closely spaced torsional and vertical frequencies (ft/fh -> 1) collapse Selberg flutter speed', () => {
  const wellSeparated = computeSelbergFlutterSpeed(30, 20000, 2.0e6, 0.12, 0.3);
  const nearlyCoincident = computeSelbergFlutterSpeed(30, 20000, 2.0e6, 0.12, 0.13);
  assert.ok(nearlyCoincident < wellSeparated * 0.25);
});
