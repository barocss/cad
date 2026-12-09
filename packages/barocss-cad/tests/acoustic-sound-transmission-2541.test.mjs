import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateSingleLeafTransmissionLoss,
  evaluateDoubleLeafPartition,
  evaluateCompositeWallTl,
} from '../dist/index.js';

test('single-leaf Mass Law (+6 dB per octave) and coincidence dip for 12.7 mm gypsum', () => {
  const gypsum = {
    name: '12.7mm Gypsum Board',
    thicknessMM: 12.7,
    densityKgPerM3: 700,
    modulusMPa: 2500,
    poissonRatio: 0.25,
    lossFactorEta: 0.02,
  };

  const r250 = evaluateSingleLeafTransmissionLoss(gypsum, 250);
  const r500 = evaluateSingleLeafTransmissionLoss(gypsum, 500);
  const rCrit = evaluateSingleLeafTransmissionLoss(gypsum, r250.criticalFrequencyHz);

  // Surface density = 0.0127 * 700 = 8.89 kg/m^2
  assert.ok(Math.abs(r250.surfaceDensityKgPerM2 - 8.89) < 1e-6);
  // Gypsum critical frequency f_c is classically ~2700-3500 Hz
  assert.ok(r250.criticalFrequencyHz > 2500 && r250.criticalFrequencyHz < 3800);
  assert.equal(r250.regime, 'mass-controlled');
  assert.equal(r500.regime, 'mass-controlled');
  // Doubling frequency in mass-controlled regime increases TL by ~6 dB
  const deltaOctave = r500.predictedTlDB - r250.predictedTlDB;
  assert.ok(deltaOctave > 5.7 && deltaOctave < 6.2);
  // At coincidence f_c, predicted TL dips markedly below Mass Law
  assert.equal(rCrit.regime, 'coincidence-dip');
  assert.ok(rCrit.predictedTlDB < rCrit.massLawTlDB - 8);
});

test('double-leaf cavity partition outperforms equivalent single-leaf mass above f_0', () => {
  const leaf = {
    thicknessMM: 12.7,
    densityKgPerM3: 700,
    modulusMPa: 2500,
    lossFactorEta: 0.02,
  };

  const res500 = evaluateDoubleLeafPartition({
    leaf1: leaf,
    leaf2: leaf,
    cavityDepthMM: 90,
    cavityAbsorption: true,
    frequencyHz: 500,
  });

  // Mass-air-mass resonance f_0 for dual 8.89 kg/m^2 leaves + 90 mm wool cavity ~ 65-90 Hz
  assert.ok(res500.massAirMassFreqHz > 55 && res500.massAirMassFreqHz < 105);
  assert.ok(res500.doubleLeafTlDB > res500.equivalentSingleMassTlDB + 10);
  assert.ok(res500.cavityDecouplingGainDB > 10);

  // At f0 resonance, double-leaf dips below combined single-mass law
  const resF0 = evaluateDoubleLeafPartition({
    leaf1: leaf,
    leaf2: leaf,
    cavityDepthMM: 90,
    cavityAbsorption: false,
    frequencyHz: res500.massAirMassFreqHz * 1.15,
  });
  assert.ok(resF0.doubleLeafTlDB <= resF0.equivalentSingleMassTlDB);
});

test('composite wall area-weighted TL highlights weak acoustic window/door leak', () => {
  const res = evaluateCompositeWallTl([
    { label: 'Concrete Wall', areaM2: 18, transmissionLossDB: 55 },
    { label: 'Glazed Window', areaM2: 2, transmissionLossDB: 30 },
  ]);

  // tau_comp = (18*1e-5.5 + 2*1e-3)/20 ≈ 1.028e-4 => TL ≈ 39.88 dB
  assert.equal(res.totalAreaM2, 20);
  assert.equal(res.dominantWeakSegmentIndex, 1);
  assert.ok(Math.abs(res.compositeTlDB - 39.88) < 0.15);
});
