import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeUfMassTransferCoeffMPerS,
  analyzeUltrafiltrationMembrane,
} from '../dist/index.js';

test('UF mass transfer transitions cleanly between Leveque laminar and Dittus-Boelter turbulent flow', () => {
  const laminar = computeUfMassTransferCoeffMPerS({
    channelDiameterMm: 1.0,
    moduleLengthM: 1.2,
    crossFlowVelocityMPerS: 1.0, // Re = 1000 < 2300
  });
  const turbulent = computeUfMassTransferCoeffMPerS({
    channelDiameterMm: 2.0,
    moduleLengthM: 1.2,
    crossFlowVelocityMPerS: 2.5, // Re = 5000 >= 2300
  });

  assert.ok(laminar.reynoldsNumber < 2300);
  assert.ok(turbulent.reynoldsNumber >= 2300);
  assert.ok(turbulent.massTransferCoeffMPerS > laminar.massTransferCoeffMPerS * 2);
});

test('Cross-flow ultrafiltration distinguishes pressure-controlled vs gel-polarized limiting flux regimes', () => {
  // Protein UF: C_b = 10 g/L, C_g = 250 g/L, Rm = 2.0e12 /m (Lp = 180 LMH/bar), d_h = 1.5 mm, u = 2.0 m/s
  const lowTmp = analyzeUltrafiltrationMembrane({
    targetPermeateFlowM3PerH: 10,
    transmembranePressureBar: 0.25,
    bulkConcentrationGPerL: 10,
    gelConcentrationGPerL: 250,
    cleanMembraneResistancePerM: 2.0e12,
    channelDiameterMm: 1.5,
    crossFlowVelocityMPerS: 2.0,
  });

  const highTmp = analyzeUltrafiltrationMembrane({
    targetPermeateFlowM3PerH: 10,
    transmembranePressureBar: 3.0,
    bulkConcentrationGPerL: 10,
    gelConcentrationGPerL: 250,
    cleanMembraneResistancePerM: 2.0e12,
    channelDiameterMm: 1.5,
    crossFlowVelocityMPerS: 2.0,
  });

  assert.ok(Math.abs(lowTmp.cleanWaterPermeabilityLmhPerBar - 180) < 1e-6);
  assert.equal(lowTmp.operatingRegime, 'pressure-controlled');
  assert.equal(lowTmp.gelLayerResistancePerM, 0);
  assert.ok(lowTmp.polarizationModulus > 1 && lowTmp.polarizationModulus < 25);

  // At high TMP (3.0 bar >> critical TMP), flux plateaus at J_lim and gel resistance forms
  assert.equal(highTmp.operatingRegime, 'gel-polarized');
  assert.ok(Math.abs(highTmp.operatingFluxLmh - highTmp.limitingGelFluxLmh) < 1e-9);
  assert.ok(Math.abs(highTmp.polarizationModulus - 25) < 1e-6); // C_w / C_b === C_g / C_b = 25
  assert.ok(highTmp.gelLayerResistancePerM > 0);
  assert.ok(highTmp.requiredMembraneAreaM2 > 50);
});
