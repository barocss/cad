import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateAdsorptionIsotherm,
  analyzeAdsorptionBed,
} from '../dist/index.js';

test('Langmuir and Freundlich adsorption isotherms and LUB/MTZ desiccant breakthrough sizing', () => {
  const langmuir = { kind: 'langmuir', qMaxKgPerKg: 0.22, langmuirB: 250 };
  const qLow = evaluateAdsorptionIsotherm(langmuir, 0.004); // b*C = 1 -> q = q_max / 2 = 0.11
  assert.ok(Math.abs(qLow - 0.11) < 1e-12);

  const freundlich = { kind: 'freundlich', kFreundlich: 0.35, exponentN: 2.0 };
  assert.ok(Math.abs(evaluateAdsorptionIsotherm(freundlich, 0.04) - 0.35 * 0.2) < 1e-12);

  // Zeolite 4A natural-gas / air desiccant dryer: D = 1.2 m, L = 3.0 m, rho_b = 680 kg/m^3
  const dryer = analyzeAdsorptionBed({
    columnDiameterM: 1.2,
    bedHeightM: 3.0,
    bulkDensityKgPerM3: 680,
    isotherm: langmuir,
    residualLoadingKgPerKg: 0.02,
    feedFlowM3PerS: 0.45,
    inletConcentrationKgPerM3: 0.012, // 12 g/m^3 water vapor
    mtzLengthM: 0.6,
    mtzSymmetryFactor: 0.5, // LUB = 0.3 m -> 90% bed utilization on 3.0 m bed!
    heatOfAdsorptionKJPerKg: 3500,
    adsorbentCpKJPerKgK: 1.0,
    regenTempSwingK: 200,
    regenHeatingHours: 3.0,
  });

  // LUB = 0.3 m on 3.0 m bed -> exact 90% bed utilization
  assert.ok(Math.abs(dryer.lengthOfUnusedBedM - 0.3) < 1e-9);
  assert.ok(Math.abs(dryer.bedUtilizationEfficiency - 0.9) < 1e-9);
  assert.ok(Math.abs(dryer.breakthroughTimeHr - dryer.stoichiometricTimeHr * 0.9) < 1e-9);
  assert.ok(dryer.breakthroughTimeHr > 12 && dryer.breakthroughTimeHr < 24);
  assert.ok(dryer.totalRegenHeatMJ > dryer.desorptionHeatMJ + dryer.bedSensibleHeatMJ - 1e-6);
  assert.ok(dryer.averageRegenHeaterPowerKW > 100 && dryer.averageRegenHeaterPowerKW < 300);
});
