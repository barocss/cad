import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeIso6358PneumaticFlow,
  analyzePneumaticTankBlowdown,
  analyzeGasSpringCurve,
} from '../dist/index.js';

test('Wave 21 Item 4 (#2381) — ISO 6358 Pneumatic Choked Flow, Tank Blowdown & Gas-Spring Mechanics', async (t) => {
  await t.test('evaluates ISO 6358 choked vs subsonic flow and isothermal vs adiabatic tank blowdown', () => {
    // 7 bar abs -> 1 bar abs with C = 2e-8 m^3/(s*Pa) (2 L/(s*bar)), b = 0.35 => r = 0.143 <= 0.35 choked
    const choked = analyzeIso6358PneumaticFlow({
      upstreamPressurePa: 700_000,
      downstreamPressurePa: 100_000,
      sonicConductanceM3sPa: 2e-8,
      criticalPressureRatio: 0.35,
    });
    assert.equal(choked.regime, 'choked');
    // Q_ANR = 2e-8 * 7e5 = 0.014 m^3/s = 840 SLPM
    assert.ok(Math.abs(choked.standardFlowSlpm - 840) < 1e-6);

    // 7 bar abs -> 5.5 bar abs => r = 0.7857 > 0.35 subsonic
    const subsonic = analyzeIso6358PneumaticFlow({
      upstreamPressurePa: 700_000,
      downstreamPressurePa: 550_000,
      sonicConductanceM3sPa: 2e-8,
      criticalPressureRatio: 0.35,
    });
    assert.equal(subsonic.regime, 'subsonic');
    assert.ok(subsonic.standardFlowSlpm > 500 && subsonic.standardFlowSlpm < 700);

    // Isothermal blowdown of 50 L tank from 7 bar abs to 1.5 bar abs through C = 2e-8
    const iso = analyzePneumaticTankBlowdown({
      tankVolumeM3: 0.05,
      initialPressurePa: 700_000,
      finalPressurePa: 150_000,
      sonicConductanceM3sPa: 2e-8,
      criticalPressureRatio: 0.35,
      polytropicIndex: 1.0,
    });
    // Pure choked isothermal phase from 7 bar down to 1.01325/0.35 = 2.895 bar takes:
    // t = (V / (C * P0)) * ln(7 / 2.895) = (0.05 / 0.002) * 0.8829 = 22.07 s!
    assert.ok(Math.abs(iso.chokedPhaseTimeS - 22.07) < 0.3);
    assert.ok(iso.subsonicPhaseTimeS > 15 && iso.subsonicPhaseTimeS < 25);
    assert.ok(iso.blowdownTimeS > 38 && iso.blowdownTimeS < 46);
    assert.ok(Math.abs(iso.finalTempC - 20) < 1e-6);

    // Adiabatic blowdown cools gas significantly and depressurizes faster
    const adia = analyzePneumaticTankBlowdown({
      tankVolumeM3: 0.05,
      initialPressurePa: 700_000,
      finalPressurePa: 150_000,
      sonicConductanceM3sPa: 2e-8,
      criticalPressureRatio: 0.35,
      polytropicIndex: 1.4,
    });
    assert.ok(adia.finalTempC < -50);
    assert.ok(adia.blowdownTimeS < iso.blowdownTimeS);
  });

  await t.test('computes nitrogen gas-spring F1, F2, progression K-factor, friction hysteresis, and temperature drift', () => {
    const spring20 = analyzeGasSpringCurve({
      rodDiameterMm: 10, // area = 78.54 mm^2
      strokeMm: 200, // swept vol = 15.708 cm^3
      deadGasVolumeCm3: 62.832, // 4x swept => compressed volume = 0.75 * V0 => P2 = 4/3 * P1
      chargePressureBarAbs: 50,
      polytropicIndex: 1.0,
      sealFrictionN: 20,
    });

    // F1 = (50 - 1.01325)*1e5 * 78.54e-6 = 384.74 N
    assert.ok(Math.abs(spring20.extendedForceF1N - 384.74) < 0.5);
    // P2 = 66.67 bar => F2 = (66.67 - 1.01325)*1e5 * 78.54e-6 = 515.65 N => K ~= 1.34
    assert.ok(Math.abs(spring20.compressedForceF2N - 515.65) < 0.5);
    assert.ok(Math.abs(spring20.progressionRatioK - 1.34) < 0.01);
    assert.ok(spring20.curve[0].compressionForceN - spring20.curve[0].extensionForceN === 40);
    assert.ok(spring20.storedEnergyJ > 85 && spring20.storedEnergyJ < 95);

    // Operating at +60 C increases force by ~ (333.15/293.15) ~= +13.6%
    const spring60 = analyzeGasSpringCurve({
      rodDiameterMm: 10,
      strokeMm: 200,
      deadGasVolumeCm3: 62.832,
      chargePressureBarAbs: 50,
      operatingTempC: 60,
    });
    assert.ok(spring60.extendedForceF1N > spring20.extendedForceF1N * 1.13);
  });
});
