import test from 'node:test';
import assert from 'node:assert/strict';

import {
  evaluateSaturatedSteamAtPressure,
  analyzeFlashSteamRecovery,
} from '../dist/index.js';

test('Wave 28 Item 3 (#2423) — Saturated Steam Properties & Flash-Steam Recovery Vessel', async (t) => {
  await t.test('matches IAPWS-IF97 saturated steam properties at atmospheric and 10 bar', () => {
    const atm = evaluateSaturatedSteamAtPressure(1.01325);
    assert.ok(Math.abs(atm.saturationTempC - 100.0) < 0.1);
    assert.ok(Math.abs(atm.latentHeatHfgKjKg - 2256.5) < 1.0);
    assert.ok(Math.abs(atm.vaporSpecificVolumeM3Kg - 1.673) < 0.005);

    const p10 = evaluateSaturatedSteamAtPressure(10.0);
    assert.ok(Math.abs(p10.saturationTempC - 179.9) < 0.1);
    assert.ok(Math.abs(p10.liquidEnthalpyHfKjKg - 762.5) < 1.0);
    assert.ok(Math.abs(p10.vaporSpecificVolumeM3Kg - 0.1944) < 0.002);
  });

  await t.test('sizes a 10 bar -> 2 bar industrial flash-steam recovery vessel and LP steam header', () => {
    // 5000 kg/h saturated condensate at 10 bar abs flashed to 2 bar abs
    const flash = analyzeFlashSteamRecovery({
      upstreamPressureBarAbs: 10.0,
      flashPressureBarAbs: 2.0,
      condensateMassFlowKgH: 5000,
      maxVesselVaporVelocityMs: 3.0,
      targetSteamPipeVelocityMs: 25.0,
    });

    // Exact Spirax Sarco flash %: (762.51 - 504.71) / 2201.6 = 11.71%
    assert.ok(Math.abs(flash.flashSteamPercent - 11.71) < 0.1);
    assert.ok(Math.abs(flash.flashSteamMassFlowKgH - 585.5) < 3.0);
    // Volumetric flow = (585.5 / 3600) * 0.8857 = 0.1440 m^3/s
    assert.ok(Math.abs(flash.flashSteamVolumetricFlowM3s - 0.144) < 0.003);
    // Vessel D = sqrt(4*0.144/(pi*3)) = 0.247 m = 247 mm
    assert.ok(flash.minFlashVesselDiameterMm > 240 && flash.minFlashVesselDiameterMm < 260);
    assert.ok(flash.minSteamOutletPipeIdMm > 80 && flash.minSteamOutletPipeIdMm < 92);
    // Recovered power = 0.1626 kg/s * 2201.6 kJ/kg = 358 kW
    assert.ok(flash.recoveredThermalPowerKw > 350 && flash.recoveredThermalPowerKw < 368);
  });
});
