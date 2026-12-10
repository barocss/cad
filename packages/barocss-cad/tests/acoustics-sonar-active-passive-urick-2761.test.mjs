import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeThorpAbsorptionDbPerKm,
  computeUnderwaterTransmissionLossDb,
  analyzeSonarUrick,
} from '../dist/index.js';

describe('Wave 83-1: Underwater Acoustics Urick Sonar & Thorp Absorption (#2761)', () => {
  it('reproduces Thorp seawater absorption and solves active monostatic sonar detection range', () => {
    const a1 = computeThorpAbsorptionDbPerKm(1);
    const a10 = computeThorpAbsorptionDbPerKm(10);
    const a100 = computeThorpAbsorptionDbPerKm(100);
    assert.ok(a1 > 0.05 && a1 < 0.09);
    assert.ok(a10 > 1.0 && a10 < 1.4);
    assert.ok(a100 > 30 && a100 < 40);

    const active = analyzeSonarUrick({
      mode: 'active',
      frequencyKhz: 5.0,
      sourceLevelDb: 220,
      noiseLevelDb: 65,
      directivityIndexDb: 20,
      detectionThresholdDb: 10,
      targetStrengthDb: 15,
      targetRangeM: 5000,
      spreadingModel: 'spherical',
    });

    // One-way FOM = 0.5 * (220 + 15 - (65 - 20) - 10) = 0.5 * 180 = 90 dB
    assert.ok(Math.abs(active.figureOfMeritDb - 90) < 1e-9);
    assert.equal(active.isTargetDetected, true);
    assert.ok(active.maxDetectionRangeKm > 10 && active.maxDetectionRangeKm < 25);

    // At R_max, TL(R_max) equals FOM exactly
    const tlAtMax = computeUnderwaterTransmissionLossDb(active.maxDetectionRangeM, 5.0, 'spherical');
    assert.ok(Math.abs(tlAtMax - active.figureOfMeritDb) < 1e-5);
  });

  it('shows longer passive detection range in shallow cylindrical spreading and shorter range at high frequency', () => {
    const lowFreqSph = analyzeSonarUrick({
      mode: 'passive',
      frequencyKhz: 1.0,
      sourceLevelDb: 140,
      noiseLevelDb: 65,
      directivityIndexDb: 15,
      detectionThresholdDb: 10,
      targetRangeM: 10000,
      spreadingModel: 'spherical',
    });
    const lowFreqCyl = analyzeSonarUrick({
      mode: 'passive',
      frequencyKhz: 1.0,
      sourceLevelDb: 140,
      noiseLevelDb: 65,
      directivityIndexDb: 15,
      detectionThresholdDb: 10,
      targetRangeM: 10000,
      spreadingModel: 'spherical_cylindrical_transition',
      transitionRangeM: 1000,
    });
    const highFreqSph = analyzeSonarUrick({
      mode: 'passive',
      frequencyKhz: 50.0,
      sourceLevelDb: 140,
      noiseLevelDb: 65,
      directivityIndexDb: 15,
      detectionThresholdDb: 10,
      targetRangeM: 10000,
      spreadingModel: 'spherical',
    });

    assert.ok(lowFreqCyl.maxDetectionRangeKm > lowFreqSph.maxDetectionRangeKm * 2);
    assert.ok(highFreqSph.maxDetectionRangeKm < lowFreqSph.maxDetectionRangeKm * 0.5);
    assert.equal(highFreqSph.isTargetDetected, false);

    assert.throws(() => computeThorpAbsorptionDbPerKm(0));
  });
});
