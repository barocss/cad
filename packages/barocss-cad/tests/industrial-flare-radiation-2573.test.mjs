import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeElevatedFlareRadiation } from '../dist/index.js';

test('API 521 refinery emergency hydrocarbon flare sizing, flame length & sterile radius', () => {
  // 15 kg/s propane/hydrocarbon relief (MW = 44, LHV = 46 MJ/kg => Q = 690 MW), 65 m stack
  const res = analyzeElevatedFlareRadiation({
    gasMassFlowKgPerS: 15,
    gasMolecularWeight: 44,
    lowerHeatingValueMjPerKg: 46,
    stackHeightM: 65,
    targetExitMach: 0.45,
    windSpeedMPerS: 9.0,
    radiantFractionF: 0.25,
    atmosphericTransmissivity: 0.9,
    allowableRadiationKwPerM2: 4.73, // API 521 emergency exposure
    receptorDistanceM: 80,
  });

  // Heat release = 15 * 46 = 690 MW
  assert.equal(res.heatReleaseMw, 690);
  // Tip diameter for 15 kg/s MW 44 at M=0.45 ~ 0.30–0.45 m
  assert.ok(res.flareTipDiameterM > 0.25 && res.flareTipDiameterM < 0.55);
  assert.equal(res.passesMachLimit, true);
  // API 521 flame length for 690 MW ~ 60–80 m
  assert.ok(res.flameLengthM > 50 && res.flameLengthM < 90);
  assert.ok(res.flameTiltAngleFromVerticalDeg > 2 && res.flameTiltAngleFromVerticalDeg < 15);
  // Peak ground radiation below 4.73 kW/m^2? Wait: tau*F*Q = 0.9*0.25*690000 = 155250 kW
  // hEff ~ 65 + 35 = 100 m => q_max = 155250 / (4*pi*100^2) ≈ 1.24 kW/m^2 (< 4.73 => sterileRadius = 0)
  assert.ok(res.maxGroundRadiationKwPerM2 > 0.8 && res.maxGroundRadiationKwPerM2 < 2.2);
  assert.equal(res.sterileExclusionRadiusM, 0);
  assert.equal(res.passesGroundRadiationAtStackBase, true);
});

test('low flare stack with high emergency relief rate produces positive sterile exclusion radius', () => {
  // 25 kg/s (1150 MW) on a short 25 m stack with 1.58 kW/m^2 continuous personnel limit
  const res = analyzeElevatedFlareRadiation({
    gasMassFlowKgPerS: 25,
    gasMolecularWeight: 32,
    lowerHeatingValueMjPerKg: 46,
    stackHeightM: 25,
    windSpeedMPerS: 10.0,
    radiantFractionF: 0.25,
    atmosphericTransmissivity: 0.9,
    allowableRadiationKwPerM2: 1.58,
  });

  assert.ok(res.maxGroundRadiationKwPerM2 > 1.58);
  assert.ok(res.sterileExclusionRadiusM > 60 && res.sterileExclusionRadiusM < 180);
  assert.equal(res.passesGroundRadiationAtStackBase, false);
});
