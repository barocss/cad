import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzePowerCapacitorBankPfc } from '../dist/index.js';

test('7% detuned 400 V / 50 Hz PFC bank sizes kVAR, tunes at 189 Hz below 5th harmonic & raises capacitor voltage to 430 V', () => {
  const res = analyzePowerCapacitorBankPfc({
    activeLoadPowerKw: 800,
    existingPowerFactor: 0.72,
    targetPowerFactor: 0.96,
    systemLineVoltageV: 400,
    frequencyHz: 50,
    shortCircuitPowerMva: 14.0,
    detuningFactorPercent: 7.0,
    dominantHarmonicOrders: [5, 7, 11, 13],
  });

  // Q1 = 800*tan(acos(0.72)) = 771.1 kVAR, Q2 = 800*tan(acos(0.96)) = 233.3 kVAR -> Qc = 537.8 kVAR
  assert.ok(res.requiredCompensationKvar > 530 && res.requiredCompensationKvar < 545);
  // Feeder loss reduction = 1 - (0.72/0.96)^2 = 43.75%
  assert.ok(Math.abs(res.feederLossReductionPercent - 43.75) < 1e-6);
  // Undetuned h_r = sqrt(14000 / 537.8) = 5.10 -> directly hits 5th harmonic resonance!
  assert.equal(res.undetunedResonanceRisk, true);
  // 7% detuning -> h_tune = 1/sqrt(0.07) = 3.7796 -> 188.98 Hz (safely below 5th harmonic!)
  assert.ok(Math.abs(res.detunedResonanceFreqHz - 50 / Math.sqrt(0.07)) < 1e-6);
  assert.equal(res.detunedSafeBelowHarmonics, true);
  // V_cap = 400 / 0.93 = 430.11 V
  assert.ok(Math.abs(res.capacitorTerminalVoltageV - 400 / 0.93) < 1e-6);
  // Verify series LC resonance identity: 1 / (2*pi*sqrt(L*C_Y)) == f_r
  const lH = res.seriesReactorInductanceMh * 1e-3;
  const cF = res.perPhaseStarCapacitanceUf * 1e-6;
  const frCheck = 1 / (2 * Math.PI * Math.sqrt(lH * cF));
  assert.ok(Math.abs(frCheck - res.detunedResonanceFreqHz) < 1e-6);
});

test('14% detuned reactor tunes below 3rd harmonic for triplen-heavy nonlinear loads', () => {
  const triplen = analyzePowerCapacitorBankPfc({
    activeLoadPowerKw: 500,
    existingPowerFactor: 0.78,
    targetPowerFactor: 0.95,
    systemLineVoltageV: 400,
    frequencyHz: 50,
    shortCircuitPowerMva: 10.0,
    detuningFactorPercent: 14.0,
    dominantHarmonicOrders: [3, 5, 7],
  });
  // h_tune = 1/sqrt(0.14) = 2.6726 -> 133.63 Hz < 150 Hz (3rd harmonic)
  assert.ok(triplen.detunedResonanceFreqHz > 133 && triplen.detunedResonanceFreqHz < 134);
  assert.equal(triplen.detunedSafeBelowHarmonics, true);
  assert.ok(triplen.capacitorTerminalVoltageV > 460);
});
