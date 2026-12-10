import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  OCTAVE_BANDS_HZ,
  analyzeDuctSilencerAcoustic,
} from '../dist/index.js';

describe('Wave 77-3: ASHRAE Ch. 49 HVAC Lined Duct & Splitter Silencer (#2723)', () => {
  const baseSilencer = {
    ductWidthMm: 1000,
    ductHeightMm: 600,
    silencerLengthM: 1.5,
    baffleThicknessMm: 100,
    airwayGapWidthMm: 100,
    airflowRateM3PerS: 2.4, // 4 m/s face velocity, 8 m/s throat velocity
    maxAllowablePressureDropPa: 125,
  };

  it('computes 8-band octave insertion loss, pressure drop, and net dBA reduction', () => {
    const res = analyzeDuctSilencerAcoustic(baseSilencer);

    assert.equal(OCTAVE_BANDS_HZ.length, 8);
    assert.equal(res.octaveBands.length, 8);
    assert.ok(Math.abs(res.openAreaFraction - 0.5) < 1e-9);
    assert.ok(Math.abs(res.faceVelocityMPerS - 4.0) < 1e-9);
    assert.ok(Math.abs(res.throatVelocityMPerS - 8.0) < 1e-9);
    assert.ok(res.pressureDropPa > 10 && res.pressureDropPa < 125);
    assert.equal(res.withinPressureDropLimit, true);
    assert.ok(Math.abs(res.beamingCutoffFreqHz - 1715) < 1e-6);

    // Mid-frequency (500-1000 Hz) insertion loss exceeds low-frequency 63 Hz attenuation
    const il63 = res.octaveBands[0].insertionLossDb;
    const il1000 = res.octaveBands[4].insertionLossDb;
    assert.ok(il1000 > il63 + 10);
    assert.ok(res.netInsertionLossDba > 12);
    assert.ok(res.outletOverallDba < res.inletOverallDba);
  });

  it('increases insertion loss with silencer length and increases delta-P / self-noise with airflow', () => {
    const shortSilencer = analyzeDuctSilencerAcoustic({
      ...baseSilencer,
      silencerLengthM: 0.9,
    });
    const longSilencer = analyzeDuctSilencerAcoustic({
      ...baseSilencer,
      silencerLengthM: 2.1,
    });
    const highFlow = analyzeDuctSilencerAcoustic({
      ...baseSilencer,
      airflowRateM3PerS: 7.2, // 12 m/s face velocity, 24 m/s throat
    });

    assert.ok(longSilencer.netInsertionLossDba > shortSilencer.netInsertionLossDba);
    assert.ok(highFlow.pressureDropPa > shortSilencer.pressureDropPa * 5);
    assert.equal(highFlow.withinPressureDropLimit, false);
    assert.ok(
      highFlow.octaveBands[3].selfNoiseSoundPowerDb >
        longSilencer.octaveBands[3].selfNoiseSoundPowerDb + 15
    );

    assert.throws(() =>
      analyzeDuctSilencerAcoustic({ ...baseSilencer, liningAbsorptionOctave: [0.5, 0.5] })
    );
  });
});
