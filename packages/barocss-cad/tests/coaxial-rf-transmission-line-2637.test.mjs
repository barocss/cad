import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeCoaxImpedanceAndCutoff,
  analyzeCoaxialTransmissionLine,
} from '../dist/index.js';

test('RG-141 / UT-141 semi-rigid PTFE coaxial cable hits exact 50 Ohm impedance & ~33 GHz TE11 cutoff', () => {
  // Standard UT-141 50-Ohm semi-rigid PTFE coax: d = 0.919 mm, D = 2.985 mm, er = 2.1
  // Z0 = (59.9585 / sqrt(2.1)) * ln(2.985 / 0.919) = 41.375 * 1.17806 = 48.74 Ohm (or d=0.892 -> 50.0 Ohm)
  const coax50 = computeCoaxImpedanceAndCutoff({
    innerDiameterMm: 0.892,
    outerDiameterMm: 2.985,
    relativePermittivity: 2.1,
  });
  assert.ok(Math.abs(coax50.characteristicImpedanceOhm - 50.0) < 0.15);
  // TE11 cutoff ~ 33.8 GHz
  assert.ok(coax50.te11CutoffFrequencyGHz > 32 && coax50.te11CutoffFrequencyGHz < 36);
});

test('Coaxial transmission line obeys sqrt(L/C) = Z0, skin-effect attenuation & single-mode check', () => {
  const res = analyzeCoaxialTransmissionLine({
    innerDiameterMm: 0.892,
    outerDiameterMm: 2.985,
    frequencyGHz: 10.0,
    relativePermittivity: 2.1,
    lossTangent: 0.0002,
    lengthM: 2.0,
  });

  // Exact transmission-line identity: Z0 === sqrt(L' / C')
  const zFromLC = Math.sqrt((res.inductanceNhPerM * 1e-9) / (res.capacitancePfPerM * 1e-12));
  assert.ok(Math.abs(zFromLC - res.characteristicImpedanceOhm) < 1e-9);

  assert.equal(res.isSingleModeTem, true);
  // Velocity factor for PTFE (er=2.1): 100 / sqrt(2.1) = 69.01%
  assert.ok(Math.abs(res.velocityFactorPct - 69.01) < 0.05);
  // UT-141 attenuation at 10 GHz is ~ 1.3 - 1.6 dB/m
  assert.ok(res.totalAttenuationDbPerM > 1.1 && res.totalAttenuationDbPerM < 1.8);
  assert.ok(Math.abs(res.totalInsertionLossDb - 2 * res.totalAttenuationDbPerM) < 1e-9);
  assert.ok(res.peakBreakdownVoltageKV > 8 && res.peakPowerCapacityKW > 500);
});
