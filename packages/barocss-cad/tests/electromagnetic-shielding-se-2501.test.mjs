import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SHIELD_METAL_PRESETS,
  analyzeSolidEmiShield,
  computeSlotApertureSeDB,
  computeWaveguideVentSeDB,
  analyzeEnclosureShielding,
} from '../dist/index.js';

test('Schelkunoff solid shield skin depth, absorption, reflection, and near-field magnetic vs electric', () => {
  // 1 mm copper shield at 10 MHz plane wave: delta = 1 / sqrt(pi*1e7*4*pi*1e-7*5.8e7) ≈ 0.02089 mm
  const cu10MHz = analyzeSolidEmiShield({
    material: SHIELD_METAL_PRESETS.copper,
    frequencyHz: 10e6,
    thicknessMM: 1.0,
    fieldMode: 'plane-wave',
  });
  const expectedDeltaMM = (1 / Math.sqrt(Math.PI * 10e6 * 4 * Math.PI * 1e-7 * 5.8e7)) * 1e3;
  assert.ok(Math.abs(cu10MHz.skinDepthMM - expectedDeltaMM) < 1e-6);
  // Absorption A = 8.68589 * (1.0 / 0.02089) ≈ 415.7 dB; Reflection R = 168 - 10*log10(1e7) ≈ 98.14 dB
  assert.ok(cu10MHz.absorptionLossDB > 400 && cu10MHz.absorptionLossDB < 430);
  assert.ok(cu10MHz.reflectionLossDB > 95 && cu10MHz.reflectionLossDB < 102);
  assert.equal(cu10MHz.multipleReflectionDB, 0);

  // Near-field magnetic shielding at 10 kHz (r = 0.1 m): mu-metal/steel outperforms aluminum due to high mu_r
  const alMag = analyzeSolidEmiShield({
    material: SHIELD_METAL_PRESETS.aluminum,
    frequencyHz: 10e3,
    thicknessMM: 1.5,
    fieldMode: 'near-magnetic',
    sourceDistanceM: 0.1,
  });
  const muMag = analyzeSolidEmiShield({
    material: SHIELD_METAL_PRESETS['mu-metal'],
    frequencyHz: 10e3,
    thicknessMM: 1.5,
    fieldMode: 'near-magnetic',
    sourceDistanceM: 0.1,
  });
  assert.ok(alMag.waveImpedanceOhm < 10); // low-impedance H-field
  assert.ok(muMag.totalSolidShieldingDB > alMag.totalSolidShieldingDB + 40);
});

test('Enclosure aperture slot leakage and honeycomb waveguide-below-cutoff vent govern real EMI SE', () => {
  // At 1 GHz (lambda = 299.792458 mm), a 30 mm seam slot leaks down to 20*log10(lambda / 60) ≈ 13.973 dB!
  const slotSe = computeSlotApertureSeDB(1e9, { maxLengthMM: 30, count: 1 });
  assert.ok(Math.abs(slotSe - 20 * Math.log10(299.792458 / 60)) < 1e-6);

  // Circular waveguide vent: d = 4 mm, depth t = 16 mm (t/d = 4), 100 cells at 1 GHz
  // Cutoff f_c = 1.84118 * c / (pi * 0.004) ≈ 43.9 GHz >> 1 GHz -> strong evanescent attenuation (~108 dB)
  const vent = computeWaveguideVentSeDB(1e9, {
    cellShape: 'circular',
    cellApertureMM: 4.0,
    cellDepthMM: 16.0,
    cellCount: 100,
  });
  assert.ok(vent.cutoffFreqHz > 40e9 && vent.cutoffFreqHz < 48e9);
  assert.ok(vent.shieldingDB > 95 && vent.shieldingDB < 120);

  // Full enclosure at 1 GHz: 1.5 mm Al wall + 15 mm gasketed seam + honeycomb vent
  const enc = analyzeEnclosureShielding({
    solidWall: {
      material: SHIELD_METAL_PRESETS.aluminum,
      frequencyHz: 1e9,
      thicknessMM: 1.5,
      fieldMode: 'plane-wave',
    },
    slots: [{ maxLengthMM: 15, count: 1 }],
    waveguideVents: [{ cellShape: 'hexagonal', cellApertureMM: 4.0, cellDepthMM: 12.0, cellCount: 64 }],
    targetShieldingDB: 40,
  });
  // 15 mm slot at 1 GHz -> 20*log10(300/30) = 20 dB -> governs overall SE and fails 40 dB target!
  assert.equal(enc.governingMechanism, 'slot-aperture');
  assert.ok(Math.abs(enc.overallShieldingDB - 20.0) < 0.05);
  assert.equal(enc.meetsTarget, false);
});
