import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeSolarPvStringInverter } from '../dist/index.js';

test('1500 V utility solar PV string sizing passes cold Voc, hot MPPT & annual MWh yield', () => {
  // 550 W bifacial modules (Voc=49.8 V, Vmp=41.9 V, Isc=13.9 A, beta=-0.27%/C)
  // 250 kW / 1500 V string inverter (MPPT 500–1300 V), T_min = -10 C, T_cell,max = 65 C
  const res = analyzeSolarPvStringInverter({
    modulePowerW: 550,
    moduleVocV: 49.8,
    moduleVmpV: 41.9,
    moduleIscA: 13.9,
    tempCoeffVocPctPerC: -0.27,
    siteMinAmbientTempC: -10,
    maxCellOperatingTempC: 65,
    inverterMaxDcVoltageV: 1500,
    inverterMpptMinV: 500,
    inverterMpptMaxV: 1300,
    inverterRatedAcKw: 250,
    inverterMaxDcCurrentA: 450,
    parallelStrings: 21,
    annualPoaIrradiationKwhPerM2: 1900,
    performanceRatio: 0.82,
  });

  // Cold Voc per module = 49.8 * (1 + 0.0027 * 35) = 54.506 V => max modules = floor(1500/54.506) = 27
  assert.ok(Math.abs(res.coldVocPerModuleV - 54.506) < 0.05);
  assert.equal(res.maxAllowedModulesPerString, 27);
  // Hot Vmp per module = 41.9 * (1 - 0.0027 * 40) = 37.375 V => min modules = ceil(500/37.375) = 14
  assert.equal(res.minAllowedModulesPerString, 14);
  assert.equal(res.passesAllChecks, true);
  assert.ok(res.dcToAcRatio > 1.0 && res.dcToAcRatio < 1.35);
  assert.ok(res.annualAcEnergyMwh > 350 && res.annualAcEnergyMwh < 600);
});

test('oversized string count violates inverter maximum DC voltage at cold ambient temperature', () => {
  const res = analyzeSolarPvStringInverter({
    modulePowerW: 550,
    moduleVocV: 49.8,
    moduleVmpV: 41.9,
    moduleIscA: 13.9,
    tempCoeffVocPctPerC: -0.27,
    siteMinAmbientTempC: -15,
    maxCellOperatingTempC: 65,
    inverterMaxDcVoltageV: 1500,
    inverterMpptMinV: 500,
    inverterMpptMaxV: 1300,
    inverterRatedAcKw: 250,
    modulesPerString: 29, // 29 * 55.18 V = 1600 V > 1500 V!
    parallelStrings: 20,
  });

  assert.equal(res.passesMaxVoltageCheck, false);
  assert.equal(res.passesAllChecks, false);
  assert.ok(res.stringMaxColdVocV > 1500);
});
