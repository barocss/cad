import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeInductionSkinDepthMM,
  analyzeInductionHeating,
} from '../dist/index.js';

const HOT_CARBON_STEEL = {
  name: '1045 Steel Above Curie (Non-Magnetic)',
  resistivityOhmM: 1.15e-6,
  relativePermeability: 1.0,
  densityKgPerM3: 7850,
  specificHeatJPerKgK: 650,
  emissivity: 0.78,
};

test('Induction heating skin depth, through-heating vs surface-hardening frequency & energy balance', () => {
  // Hot steel (rho = 1.15e-6, mu_r = 1) at 3000 Hz: delta = sqrt(1.15e-6 / (pi * 3000 * 4*pi*1e-7)) = 9.85 mm
  const delta3k = computeInductionSkinDepthMM(1.15e-6, 1.0, 3000);
  assert.ok(delta3k > 9.5 && delta3k < 10.2);

  // 50 mm diameter x 200 mm steel billet heated from 25 C to 1150 C in 45 s at 3 kHz (D/delta ≈ 5.1 -> through-heating)
  const billet = analyzeInductionHeating({
    material: HOT_CARBON_STEEL,
    workpieceDiameterMM: 50,
    heatedLengthMM: 200,
    coilInnerDiameterMM: 68,
    frequencyHz: 3000,
    initialTempC: 25,
    targetTempC: 1150,
    heatingTimeS: 45,
  });

  assert.equal(billet.heatingRegime, 'through-heating');
  assert.ok(billet.workpieceMassKg > 3.0 && billet.workpieceMassKg < 3.2);
  // Sensible power = m * 650 * 1125 / 45 ≈ 50.0 kW
  assert.ok(billet.sensibleHeatingPowerKW > 48 && billet.sensibleHeatingPowerKW < 53);
  assert.ok(billet.surfaceThermalLossKW > 1.0 && billet.surfaceThermalLossKW < 6.0);
  // High-resistivity hot steel couples efficiently to water-cooled copper coil (~80-90%)
  assert.ok(billet.coilElectricalEfficiency > 0.78 && billet.coilElectricalEfficiency < 0.92);
  assert.ok(billet.requiredInverterInputKW > billet.requiredWorkpiecePowerKW);
  // Specific energy for steel forging (~1150 C) is typically 0.25 - 0.42 kWh/kg
  assert.ok(billet.specificEnergyKWhPerKg > 0.24 && billet.specificEnergyKWhPerKg < 0.42);

  // High-frequency 100 kHz shifts the same shaft into shallow surface-hardening regime (D/delta >> 10)
  const harden = analyzeInductionHeating({
    material: HOT_CARBON_STEEL,
    workpieceDiameterMM: 50,
    heatedLengthMM: 200,
    coilInnerDiameterMM: 68,
    frequencyHz: 100000,
    initialTempC: 25,
    targetTempC: 900,
    heatingTimeS: 8,
  });
  assert.equal(harden.heatingRegime, 'surface-hardening');
  assert.ok(harden.skinDepthMM < 2.0);
});
