import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FDTD_UPDATE_H_WGSL,
  FDTD_UPDATE_E_WGSL,
  runFdtdEmiSimulation,
  estimatePatchAntennaResonance,
  computeAntennaRadiationPattern,
} from '../dist/index.js';

test('FDTD WGSL shaders define staggered Yee-cell H and E compute kernels with PML and PEC masks', () => {
  assert.ok(FDTD_UPDATE_H_WGSL.includes('fn updateH'));
  assert.ok(FDTD_UPDATE_H_WGSL.includes('pmlSigmaH'));
  assert.ok(FDTD_UPDATE_E_WGSL.includes('fn updateE'));
  assert.ok(FDTD_UPDATE_E_WGSL.includes('pecMask'));
});

test('Yee-cell FDTD distinguishes closed PEC enclosure, resonant slot EMI leakage, and EMI gasket mitigation at 2.45 GHz', () => {
  const baseEnclosure = {
    centerXMM: 128,
    centerYMM: 128,
    widthMM: 84,
    heightMM: 84,
    wallThicknessMM: 4,
  };

  // 1) Completely sealed PEC aluminum enclosure
  const closed = runFdtdEmiSimulation({
    nx: 128,
    ny: 128,
    cellSizeMM: 2.0,
    frequencyGHz: 2.45,
    steps: 260,
    enclosure: { ...baseEnclosure, slots: [] },
  });
  assert.equal(closed.stable, true);
  assert.ok(closed.shieldingEffectivenessDb > 40, `closed PEC SE=${closed.shieldingEffectivenessDb} dB`);
  assert.equal(closed.leakageHotspots.length, 0);

  // 2) Open 52 mm resonant ventilation slot on east wall (≈ 0.42 λ at 2.45 GHz)
  const slotted = runFdtdEmiSimulation({
    nx: 128,
    ny: 128,
    cellSizeMM: 2.0,
    frequencyGHz: 2.45,
    steps: 260,
    enclosure: {
      ...baseEnclosure,
      slots: [{ id: 'east-vent', wall: 'east', centerOffsetMM: 0, lengthMM: 52, gasketSplits: 0 }],
    },
  });
  assert.equal(slotted.stable, true);
  assert.ok(
    slotted.shieldingEffectivenessDb < closed.shieldingEffectivenessDb - 15,
    `open slot drops SE: closed=${closed.shieldingEffectivenessDb} dB vs slotted=${slotted.shieldingEffectivenessDb} dB`,
  );
  assert.equal(slotted.leakageHotspots.length, 1);
  assert.equal(slotted.leakageHotspots[0].severity, 'critical');
  assert.ok(slotted.azimuthPattern.anglesDeg.length === 72);

  // 3) Add 3 conductive EMI gasket posts splitting the 52 mm slot into four 13 mm sub-slots
  const gasketed = runFdtdEmiSimulation({
    nx: 128,
    ny: 128,
    cellSizeMM: 2.0,
    frequencyGHz: 2.45,
    steps: 260,
    enclosure: {
      ...baseEnclosure,
      slots: [{ id: 'east-vent', wall: 'east', centerOffsetMM: 0, lengthMM: 52, gasketSplits: 3 }],
    },
  });
  assert.equal(gasketed.stable, true);
  assert.ok(
    gasketed.shieldingEffectivenessDb > slotted.shieldingEffectivenessDb + 6,
    `gasket split recovers SE: slotted=${slotted.shieldingEffectivenessDb} dB -> gasketed=${gasketed.shieldingEffectivenessDb} dB`,
  );
});

test('2.45 GHz FR-4 microstrip patch antenna resonance meets < 5% accuracy and produces valid 3D radiation pattern', () => {
  const patch = {
    lengthMM: 29.0,
    widthMM: 37.3,
    substrateHeightMM: 1.6,
    permittivityEr: 4.4,
    targetFrequencyGHz: 2.45,
  };

  const res = estimatePatchAntennaResonance(patch);
  assert.ok(
    res.frequencyErrorPct < 5.0,
    `expected 2.45 GHz patch resonance error < 5%, got ${res.frequencyErrorPct}% (f0=${res.resonantFrequencyGHz} GHz)`,
  );
  assert.ok(res.minS11Db < -20, `expected strong return loss dip < -20 dB, got ${res.minS11Db} dB`);
  assert.ok(res.bandwidth10dBMHz > 20, `expected positive 10 dB bandwidth, got ${res.bandwidth10dBMHz} MHz`);
  assert.equal(res.sweep.length, 81);

  const pat = computeAntennaRadiationPattern(patch, 19, 36);
  assert.ok(pat.peakGainDbi > 4.0 && pat.peakGainDbi < 10.5, `realistic patch gain=${pat.peakGainDbi} dBi`);
  assert.ok(pat.hpbwEPlaneDeg > 40 && pat.hpbwEPlaneDeg < 130);
  assert.ok(pat.hpbwHPlaneDeg > 40 && pat.hpbwHPlaneDeg < 130);
  assert.equal(pat.samples.length, 19 * 36);
});
