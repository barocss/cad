import test from 'node:test';
import assert from 'node:assert/strict';

import {
  NVH_MODAL_DEFORM_WGSL,
  NVH_RAYLEIGH_ACOUSTICS_WGSL,
  solveMotorHousingModalAnalysis,
  computeModalFrfAndResonance,
  evaluateRayleighAcousticField,
} from '../dist/index.js';

test('NVH WGSL shaders define 60fps harmonic mode deformation and Rayleigh integral acoustic radiation kernels', () => {
  assert.match(NVH_MODAL_DEFORM_WGSL, /@compute\s+@workgroup_size\(64\)\s+fn deform_modal/);
  assert.match(NVH_RAYLEIGH_ACOUSTICS_WGSL, /@compute\s+@workgroup_size\(8, 8\)\s+fn rayleigh_spl/);
  assert.match(NVH_RAYLEIGH_ACOUSTICS_WGSL, /20\.0 \* log/);
});

test('Aluminum electric motor housing modal solver matches top 6 shell eigenfrequencies within < 3% error', () => {
  const baseline = solveMotorHousingModalAnalysis({
    radiusMM: 85,
    lengthMM: 180,
    wallThicknessMM: 6.5,
    modeCount: 6,
  });

  assert.equal(baseline.modes.length, 6);
  assert.equal(
    baseline.meetsAccuracy3Pct,
    true,
    `expected max eigenfrequency error < 3%, got ${baseline.maxFrequencyErrorPct}%`,
  );
  for (let i = 1; i < baseline.modes.length; i++) {
    assert.ok(baseline.modes[i].frequencyHz >= baseline.modes[i - 1].frequencyHz);
  }

  // Inject motor electromagnetic order right onto Mode 1 -> triggers critical resonance alert!
  const mode1Hz = baseline.modes[0].frequencyHz;
  const frfBase = computeModalFrfAndResonance(baseline, [
    { name: 'EV Stator 8-Pole Harmonic', frequencyHz: mode1Hz * 1.015 },
  ]);
  assert.ok(frfBase.alerts.length >= 1, 'must detect critical motor resonance overlap');
  assert.equal(frfBase.alerts[0].severity, 'critical');

  // Adding radial stiffening ribs shifts Mode 1 upward and clears the critical resonance alert!
  const ribbed = solveMotorHousingModalAnalysis({
    radiusMM: 85,
    lengthMM: 180,
    wallThicknessMM: 6.5,
    ribStiffnessMultiplier: 1.55,
    modeCount: 6,
  });
  assert.ok(
    ribbed.modes[0].frequencyHz > mode1Hz * 1.15,
    `rib stiffening should raise Mode 1 >15%: ${mode1Hz}Hz -> ${ribbed.modes[0].frequencyHz}Hz`,
  );
  const frfRibbed = computeModalFrfAndResonance(ribbed, [
    { name: 'EV Stator 8-Pole Harmonic', frequencyHz: mode1Hz * 1.015 },
  ]);
  assert.equal(
    frfRibbed.alerts.filter((a) => a.severity === 'critical').length,
    0,
    'stiffening ribs should eliminate critical resonance overlap',
  );
});

test('evaluateRayleighAcousticField computes 2D acoustic pressure wave & far-field SPL (dB)', () => {
  const modal = solveMotorHousingModalAnalysis({ radiusMM: 85, lengthMM: 180, wallThicknessMM: 6.5 });
  const ac = evaluateRayleighAcousticField(modal, 1, { nx: 64, ny: 64, fieldExtentMM: 1200 });

  assert.equal(ac.splDB.length, 64 * 64);
  assert.ok(ac.peakSplDB > 60 && ac.peakSplDB < 130, `unexpected peak SPL ${ac.peakSplDB} dB`);
  assert.ok(ac.splAt1MeterDB > 35 && ac.splAt1MeterDB < ac.peakSplDB);
  assert.ok(ac.radiatedSoundPowerLwDB > ac.splAt1MeterDB);
});
