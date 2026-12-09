import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeHelmholtzResonator,
  analyzeQuarterWaveStub,
  analyzeExpansionChamberMuffler,
} from '../dist/index.js';

test('Wave 21 Item 3 (#2381) — Acoustic Helmholtz Resonator, Quarter-Wave Stub & Expansion Chamber', async (t) => {
  await t.test('computes Helmholtz resonance with end-corrections and sharp side-branch TL peak', () => {
    const hr = analyzeHelmholtzResonator({
      cavityVolumeM3: 0.002, // 2 L cavity
      neckDiameterM: 0.03,
      neckLengthM: 0.08,
      endCondition: 'both-flanged',
      mainDuctDiameterM: 0.05,
      speedOfSoundMs: 343.2,
    });

    // a = 0.015, endCorr = 1.7*0.015 = 0.0255, L_eff = 0.1055 m
    // S = pi*0.015^2 = 7.0686e-4 m^2
    // f0 = (343.2/(2*pi)) * sqrt(7.0686e-4 / (0.002 * 0.1055)) = 54.622 * 1.8303 = 99.97 Hz
    assert.ok(Math.abs(hr.effectiveNeckLengthM - 0.1055) < 1e-6);
    assert.ok(Math.abs(hr.resonanceFrequencyHz - 100.0) < 0.5);
    assert.ok(hr.peakTransmissionLossDb > 18);
    // Peak TL at f0 far exceeds off-resonance TL at 2*f0
    const offRes = hr.spectrum[hr.spectrum.length - 1].transmissionLossDb;
    assert.ok(hr.peakTransmissionLossDb > offRes + 12);
  });

  await t.test('computes quarter-wave odd harmonics and expansion chamber dome TL & cutoff frequency', () => {
    const qw = analyzeQuarterWaveStub({
      stubLengthM: 0.4,
      stubDiameterM: 0.04,
      mainDuctDiameterM: 0.05,
      speedOfSoundMs: 344,
      harmonicCount: 3,
    });
    // L_eff = 0.4 + 0.85*0.02 = 0.417 m => f1 = 344 / (4 * 0.417) = 206.2 Hz
    assert.ok(Math.abs(qw.harmonicFrequenciesHz[0] - 206.235) < 0.2);
    assert.ok(Math.abs(qw.harmonicFrequenciesHz[1] - 3 * qw.harmonicFrequenciesHz[0]) < 1e-6);
    assert.ok(Math.abs(qw.harmonicFrequenciesHz[2] - 5 * qw.harmonicFrequenciesHz[0]) < 1e-6);

    const exp = analyzeExpansionChamberMuffler({
      pipeDiameterM: 0.05,
      chamberDiameterM: 0.15, // m = 9
      chamberLengthM: 0.5,
      speedOfSoundMs: 343.2,
    });
    assert.ok(Math.abs(exp.areaExpansionRatio - 9) < 1e-12);
    // TL_max = 10*log10(1 + 0.25*(9 - 1/9)^2) = 10*log10(20.753) = 13.17 dB
    assert.ok(Math.abs(exp.maxTransmissionLossDb - 13.17) < 0.02);
    assert.ok(Math.abs(exp.firstPeakFrequencyHz - 171.6) < 0.1);
    assert.ok(Math.abs(exp.firstPassbandZeroHz - 343.2) < 0.1);
    // At passband zero frequency, TL drops to 0 dB
    const zeroPt = exp.spectrum.find((p) => Math.abs(p.frequencyHz - exp.firstPassbandZeroHz) < 1e-6);
    assert.ok(zeroPt !== undefined && zeroPt.transmissionLossDb < 1e-9);
    // Cutoff ~ 1.8412 * 343.2 / (pi * 0.15) ~= 1341 Hz
    assert.ok(exp.planeWaveCutoffFrequencyHz > 1335 && exp.planeWaveCutoffFrequencyHz < 1348);
  });
});
