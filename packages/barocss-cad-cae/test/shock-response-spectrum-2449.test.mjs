import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateShockSrsPoint,
  computeShockResponseSpectrum,
  sizeShockIsolator,
} from '../src/index.ts';

describe('Wave 32 Item 2 (#2449) — Mechanical Shock Response Spectrum (SRS) & Pulse Isolation', () => {
  it('matches classical undamped SRS benchmarks: half-sine ~1.77x resonance & rectangular = 2.0x', () => {
    // Undamped half-sine (50 g, 10 ms) at f_n * tau = 0.81 (f_n = 81 Hz): Q_s ~ 1.77
    const halfSineRes = evaluateShockSrsPoint(
      { shape: 'half-sine', peakAccelG: 50, durationMs: 10 },
      81,
      0,
    );
    assert.ok(
      Math.abs(halfSineRes.shockAmplificationFactor - 1.77) < 0.05,
      `Qs=${halfSineRes.shockAmplificationFactor}`,
    );

    // Undamped rectangular pulse at f_n * tau = 0.75: exact analytical Q_s = 2.00
    const rectRes = evaluateShockSrsPoint(
      { shape: 'rectangular', peakAccelG: 40, durationMs: 10 },
      75,
      0,
    );
    assert.ok(
      Math.abs(rectRes.shockAmplificationFactor - 2.0) < 0.03,
      `Qs_rect=${rectRes.shockAmplificationFactor}`,
    );

    // High-frequency rigid asymptote (f_n * tau = 15): Q_s -> 1.0
    const rigid = evaluateShockSrsPoint(
      { shape: 'half-sine', peakAccelG: 50, durationMs: 10 },
      1500,
      0.05,
    );
    assert.ok(Math.abs(rigid.shockAmplificationFactor - 1.0) < 0.06, `Qs_rigid=${rigid.shockAmplificationFactor}`);
  });

  it('computes multi-frequency SRS curve showing attenuation in isolation zone', () => {
    const srs = computeShockResponseSpectrum(
      { shape: 'terminal-peak-sawtooth', peakAccelG: 100, durationMs: 6 },
      [10, 50, 150, 1000],
      0.05,
    );
    assert.equal(srs.length, 4);
    // Low frequency (10 Hz, f*tau = 0.06) heavily attenuates shock (Qs < 0.3)
    assert.ok(srs[0].shockAmplificationFactor < 0.3, `low=${srs[0].shockAmplificationFactor}`);
    // Near resonance amplifies (> 1.0)
    assert.ok(srs[2].shockAmplificationFactor > 1.0);
  });

  it('sizes a shock isolator for a 15 kg avionics unit under 60 g / 11 ms half-sine shock', () => {
    const iso = sizeShockIsolator({
      pulse: { shape: 'half-sine', peakAccelG: 60, durationMs: 11 },
      payloadMassKg: 15,
      dampingRatio: 0.12,
      maxTransmittedAccelG: 15,
      availableSwaySpaceMM: 130,
    });

    assert.equal(iso.meetsAccelLimit, true);
    assert.equal(iso.meetsSwayLimit, true);
    assert.equal(iso.feasible, true);
    assert.ok(iso.transmittedPeakAccelG <= 15);
    assert.ok(iso.requiredSwaySpaceMM > 60 && iso.requiredSwaySpaceMM <= 130);
    assert.ok(iso.isolationEfficiencyPct >= 75);
    assert.ok(iso.totalMountStiffnessNPerM > 1000);

    // Tight 45 mm clearance cannot physically absorb 4.12 m/s velocity change at 15 g
    const tight = sizeShockIsolator({
      pulse: { shape: 'half-sine', peakAccelG: 60, durationMs: 11 },
      payloadMassKg: 15,
      dampingRatio: 0.12,
      maxTransmittedAccelG: 15,
      availableSwaySpaceMM: 45,
    });
    assert.equal(tight.meetsAccelLimit, true);
    assert.equal(tight.meetsSwayLimit, false);
    assert.equal(tight.feasible, false);
  });

  it('remains unconditionally stable at huge fn*tau (50 kHz, 2500 ms) and sizes sub-0.5 Hz isolators on long 250 ms pulses (#5198)', () => {
    // High fn*tau = 125,000 half-sine: exact rigid asymptote ~ 50 g (must NOT blow up to 10^306 g!)
    const hfHalfSine = evaluateShockSrsPoint(
      { shape: 'half-sine', peakAccelG: 50, durationMs: 2500 },
      50_000,
      0.05,
    );
    assert.ok(Number.isFinite(hfHalfSine.maximaxAccelG));
    assert.ok(
      Math.abs(hfHalfSine.maximaxAccelG - 50) < 0.5,
      `expected ~50 g rigid asymptote, got ${hfHalfSine.maximaxAccelG}`,
    );

    // High fn*tau rectangular pulse: initial transient overshoot = A0 * (1 + exp(-pi*zeta/sqrt(1-zeta^2))) ~= 92.72 g
    const hfRect = evaluateShockSrsPoint(
      { shape: 'rectangular', peakAccelG: 50, durationMs: 2500 },
      50_000,
      0.05,
    );
    const expectedRectPeak = 50 * (1 + Math.exp((-Math.PI * 0.05) / Math.sqrt(1 - 0.05 * 0.05)));
    assert.ok(
      Math.abs(hfRect.maximaxAccelG - expectedRectPeak) < 1.0,
      `expected ~${expectedRectPeak.toFixed(2)} g, got ${hfRect.maximaxAccelG}`,
    );

    // 250 ms long-duration pulse with sub-0.5 Hz required natural frequency:
    // previously clamped at fMin = 0.5 Hz (falsely reporting 8.67 g > 2.0 g, feasible: false)
    const longPulseIso = sizeShockIsolator({
      pulse: { shape: 'half-sine', peakAccelG: 20, durationMs: 250 },
      payloadMassKg: 100,
      dampingRatio: 0.1,
      maxTransmittedAccelG: 2.0,
      availableSwaySpaceMM: 50_000,
    });
    assert.equal(longPulseIso.meetsAccelLimit, true);
    assert.equal(longPulseIso.meetsSwayLimit, true);
    assert.equal(longPulseIso.feasible, true);
    assert.ok(longPulseIso.selectedNaturalFreqHz < 0.5, `fn=${longPulseIso.selectedNaturalFreqHz}`);
    assert.ok(longPulseIso.transmittedPeakAccelG <= 2.0);
  });
});
