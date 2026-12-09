import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateShockSrsPoint,
  computeShockResponseSpectrum,
  sizeShockIsolator,
} from '../dist/index.js';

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
});
