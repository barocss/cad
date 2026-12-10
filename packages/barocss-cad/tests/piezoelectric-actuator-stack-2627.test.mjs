import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computePiezoStackProperties,
  analyzePiezoelectricStackActuator,
} from '../dist/index.js';

test('Multilayer PZT stack free stroke, stiffness, blocked force & impedance-matched max work', () => {
  // 200-layer x 100 um (L = 20 mm) 10x10 mm (100 mm^2) PZT stack driven at 150 V (E = 1.5 kV/mm)
  // d33 = 550 pC/N -> dL0 = 200 * 550e-6 * 150 = 16.5 um; k_a = 48 * 100 / 20 = 240 N/um; F_b = 3960 N
  const props = computePiezoStackProperties({
    layerCount: 200,
    layerThicknessUm: 100,
    crossSectionAreaMm2: 100,
    driveVoltageV: 150,
    d33PcPerN: 550,
    youngsModulusGPa: 48,
    relativePermittivity: 3200,
  });

  assert.ok(Math.abs(props.activeLengthMm - 20) < 1e-9);
  assert.ok(Math.abs(props.freeStrokeUm - 16.5) < 1e-9);
  assert.ok(Math.abs(props.actuatorStiffnessNPerUm - 240) < 1e-9);
  assert.ok(Math.abs(props.blockedForceN - 3960) < 1e-6);
  // C = 200 * 8.854e-12 * 3200 * 1e-4 / 1e-4 = 5.667 uF
  assert.ok(Math.abs(props.capacitanceUf - 5.667) < 0.01);
});

test('External spring stiffness matching maximizes work at k_L = k_a and tracks resonance & AC heating', () => {
  const matched = analyzePiezoelectricStackActuator({
    layerCount: 200,
    layerThicknessUm: 100,
    crossSectionAreaMm2: 100,
    driveVoltageV: 150,
    externalSpringStiffnessNPerUm: 240, // Exact match k_L = k_a
    payloadMassG: 50,
    driveFrequencyHz: 200,
  });
  const softLoad = analyzePiezoelectricStackActuator({
    layerCount: 200,
    layerThicknessUm: 100,
    crossSectionAreaMm2: 100,
    driveVoltageV: 150,
    externalSpringStiffnessNPerUm: 40,
    payloadMassG: 50,
    driveFrequencyHz: 200,
  });

  assert.equal(matched.withinFieldLimit, true);
  // At impedance match k_L = k_a, loaded stroke is exactly 50% of free stroke & work is maximized
  assert.ok(Math.abs(matched.loadedStrokeUm - matched.freeStrokeUm / 2) < 1e-9);
  assert.ok(matched.deliveredMechanicalWorkMj > softLoad.deliveredMechanicalWorkMj);
  // Payload lowers resonant frequency below unloaded ~31 kHz
  assert.ok(matched.loadedResonanceKHz < matched.unloadedResonanceKHz);
  assert.ok(matched.unloadedResonanceKHz > 25 && matched.unloadedResonanceKHz < 40);
  // AC current & dielectric heating positive at 200 Hz
  assert.ok(matched.peakAcCurrentA > 0.4 && matched.peakAcCurrentA < 0.7);
  assert.ok(matched.dielectricHeatingW > 0.3 && matched.dielectricHeatingW < 1.0);
});
