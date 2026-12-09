import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeMsmprOversizeMassFraction,
  analyzeMsmprCrystallizer,
} from '../dist/index.js';

test('MSMPR cumulative oversize mass fraction matches exact incomplete Gamma(4, x) formula', () => {
  // At L_cut = 3 * G * tau (dominant mode size L_d, x = 3):
  // W(> 3) = exp(-3) * (1 + 3 + 4.5 + 4.5) = 13 * exp(-3) ≈ 0.64723
  const wAtLd = computeMsmprOversizeMassFraction(300, 100);
  assert.ok(Math.abs(wAtLd - 13 * Math.exp(-3)) < 1e-12);
  // Larger cut size leaves smaller oversize fraction
  const wCoarse = computeMsmprOversizeMassFraction(600, 100);
  assert.ok(wCoarse < wAtLd && wCoarse > 0.1);
});

test('continuous cooling MSMPR crystallizer CSD moments, nucleation rate & jacket cooling duty', () => {
  // V = 20 m^3, Q = 10 m^3/h => tau = 2 h = 120 min; G = 1.5 um/min => G*tau = 180 um
  // C_in = 450 kg/m^3, C_out = 210 kg/m^3 => M_T = 240 kg/m^3, production = 2400 kg/h
  const res = analyzeMsmprCrystallizer({
    vesselVolumeM3: 20,
    volumetricFlowM3PerHr: 10,
    crystalGrowthRateUmPerMin: 1.5,
    crystalDensityKgPerM3: 1770,
    feedConcentrationKgPerM3: 450,
    outletConcentrationKgPerM3: 210,
    feedTempC: 70,
    operatingTempC: 25,
    heatOfCrystallizationKjPerKg: 110,
  });

  assert.equal(res.residenceTimeHr, 2.0);
  assert.equal(res.residenceTimeMin, 120);
  assert.equal(res.magmaDensityKgPerM3, 240);
  assert.equal(res.crystalProductionRateKgPerHr, 2400);
  assert.ok(Math.abs(res.numberMeanSizeL10Um - 180) < 1e-9);
  assert.ok(Math.abs(res.dominantCrystalSizeLdUm - 540) < 1e-9);
  assert.ok(Math.abs(res.sauterMeanSizeL32Um - 540) < 1e-9);
  assert.ok(Math.abs(res.massMeanSizeL43Um - 720) < 1e-9);
  // Default sieve cut at L_d = 3*G*tau => oversize mass fraction = 13*exp(-3) ≈ 0.6472
  assert.ok(Math.abs(res.oversizeMassFraction - 13 * Math.exp(-3)) < 1e-9);
  assert.ok(res.nucleationRatePerM3S > 1e5);
  assert.ok(res.totalCrystalSurfaceAreaM2PerM3 > 500);
  // Cooling duty = sensible (10*1200/3600 * 3.4 * 45 = 510 kW) + crystallization (2400/3600 * 110 = 73.33 kW)
  assert.ok(Math.abs(res.sensibleCoolingDutyKw - 510) < 1e-6);
  assert.ok(Math.abs(res.crystallizationHeatDutyKw - 220 / 3) < 1e-6);
  assert.ok(Math.abs(res.totalCoolingDutyKw - (510 + 220 / 3)) < 1e-6);
});

test('longer crystallizer residence time increases dominant crystal size and lowers nucleation rate', () => {
  const base = {
    volumetricFlowM3PerHr: 10,
    crystalGrowthRateUmPerMin: 1.5,
    crystalDensityKgPerM3: 1770,
    feedConcentrationKgPerM3: 400,
    outletConcentrationKgPerM3: 200,
    feedTempC: 60,
    operatingTempC: 25,
  };
  const smallTank = analyzeMsmprCrystallizer({ ...base, vesselVolumeM3: 10 });
  const largeTank = analyzeMsmprCrystallizer({ ...base, vesselVolumeM3: 20 });

  assert.equal(largeTank.dominantCrystalSizeLdUm, 2 * smallTank.dominantCrystalSizeLdUm);
  // For fixed M_T and G, doubling tau reduces n^0 and B^0 by 2^4 = 16x
  assert.ok(Math.abs(smallTank.nucleationRatePerM3S / largeTank.nucleationRatePerM3S - 16) < 1e-6);
});
