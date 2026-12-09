import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeCunninghamSlipFactor,
  computeEspMigrationVelocity,
  computeDeutschEfficiency,
  computeMattsOhnfeldtEfficiency,
  analyzeElectrostaticPrecipitator,
} from '../dist/index.js';

test('Deutsch-Anderson and Matts-Ohnfeldt analytical collection efficiency formulas', () => {
  // w_e = 0.08 m/s, SCA = 70 s/m => w*SCA = 5.6 => 1 - exp(-5.6) = 0.99630
  const etaD = computeDeutschEfficiency(0.08, 70);
  assert.ok(Math.abs(etaD - (1 - Math.exp(-5.6))) < 1e-12);
  assert.ok(etaD > 0.996);

  // Polydisperse Matts-Ohnfeldt (k = 0.5) is more conservative than Deutsch for w*SCA > 1
  const etaM = computeMattsOhnfeldtEfficiency(0.08, 70, 0.5);
  assert.ok(Math.abs(etaM - (1 - Math.exp(-Math.sqrt(5.6)))) < 1e-12);
  assert.ok(etaM < etaD);
});

test('Cunningham slip factor and Pauthenier migration velocity scaling', () => {
  // Submicron particle has significant slip Cc > 1.5; coarse 10 um particle has Cc ~ 1.02
  const ccFine = computeCunninghamSlipFactor(0.2e-6, 9.5e-8);
  const ccCoarse = computeCunninghamSlipFactor(10e-6, 9.5e-8);
  assert.ok(ccFine > 1.8 && ccFine < 2.6);
  assert.ok(ccCoarse > 1.01 && ccCoarse < 1.04);

  const wLowE = computeEspMigrationVelocity(2.0, 3.0e5, 3.0e5);
  const wHighE = computeEspMigrationVelocity(2.0, 4.5e5, 4.5e5);
  // Migration velocity scales with E^2: (4.5/3.0)^2 = 2.25
  assert.ok(Math.abs(wHighE.migrationVelocityMPerS / wLowE.migrationVelocityMPerS - 2.25) < 1e-6);
});

test('coal-fired boiler flue gas ESP channel sizing, SCA, outlet dust & corona power', () => {
  // Q = 100 m^3/s, 30 channels x 10 m tall x 12 m active length => A = 2*30*10*12 = 7200 m^2, SCA = 72 s/m
  const res = analyzeElectrostaticPrecipitator({
    gasFlowRateM3PerS: 100,
    numChannels: 30,
    plateHeightM: 10,
    activeLengthM: 12,
    plateSpacingM: 0.3,
    migrationVelocityMPerS: 0.08,
    inletConcentrationMgPerM3: 15000,
    targetEfficiency: 0.995,
    coronaPowerDensityWPerM2: 20,
  });

  assert.equal(res.totalCollectionAreaM2, 7200);
  assert.equal(res.specificCollectionAreaSPerM, 72);
  // Cross section = 30 * 10 * 0.3 = 90 m^2 => v_gas = 100/90 = 1.111 m/s, t_res = 12 / 1.111 = 10.8 s
  assert.ok(Math.abs(res.gasVelocityMPerS - 100 / 90) < 1e-6);
  assert.ok(Math.abs(res.residenceTimeS - 10.8) < 1e-6);
  assert.equal(res.meetsTargetEfficiency, true);
  // Deutsch outlet concentration = 15000 * exp(-0.08 * 72) ≈ 47.2 mg/Nm^3
  assert.ok(res.outletConcentrationDeutschMgPerM3 > 40 && res.outletConcentrationDeutschMgPerM3 < 55);
  // Corona power = 20 W/m^2 * 7200 m^2 = 144 kW
  assert.equal(res.coronaPowerKw, 144);
  assert.ok(res.requiredAreaDeutschM2 < res.totalCollectionAreaM2);
});
