import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STANDARD_WR_BANDS,
  analyzeRectangularWaveguide,
  analyzeCircularWaveguide,
} from '../dist/index.js';

test('WR-90 X-band rectangular waveguide TE10 cutoff, dispersion identity v_p * v_g = c^2, attenuation & power', () => {
  const wr90 = STANDARD_WR_BANDS['WR-90'];
  assert.equal(wr90.broadWallAMM, 22.86);

  // WR-90 at 10 GHz (center of X-band 8.2 - 12.4 GHz):
  // TE10 cutoff = c / (2 * 0.02286) = 6.557 GHz; TE20 cutoff = 13.114 GHz
  const wg10 = analyzeRectangularWaveguide({
    broadWallAMM: wr90.broadWallAMM,
    narrowWallBMM: wr90.narrowWallBMM,
    frequencyGHz: 10.0,
    modeKind: 'TE',
    modeM: 1,
    modeN: 0,
  });

  assert.ok(Math.abs(wg10.cutoffFrequencyGHz - 6.55714) < 0.01);
  assert.ok(Math.abs(wg10.te20SecondModeCutoffGHz - 13.11428) < 0.02);
  assert.equal(wg10.propagating, true);
  assert.equal(wg10.singleModeDominantBand, true);

  // Exact dispersion identity in air-filled guide: (v_p / c) * (v_g / c) === 1.0
  assert.ok(Math.abs(wg10.phaseVelocityRatioToC * wg10.groupVelocityRatioToC - 1.0) < 1e-12);
  // Guide wavelength > free-space wavelength (~39.7 mm vs ~30.0 mm)
  assert.ok(wg10.guideWavelengthMM > 39 && wg10.guideWavelengthMM < 40.5);
  // Copper WR-90 TE10 attenuation at 10 GHz is ~0.10 - 0.13 dB/m (Pozar Example 3.1)
  assert.ok(wg10.conductorAttenuationDBPerM > 0.09 && wg10.conductorAttenuationDBPerM < 0.14);
  // Peak air breakdown power ~1.0 MW at 3 MV/m
  assert.ok(wg10.peakBreakdownPowerKW > 800 && wg10.peakBreakdownPowerKW < 1300);

  // Below cutoff (5 GHz < 6.557 GHz): evanescent with strong attenuation
  const evan = analyzeRectangularWaveguide({
    broadWallAMM: wr90.broadWallAMM,
    narrowWallBMM: wr90.narrowWallBMM,
    frequencyGHz: 5.0,
  });
  assert.equal(evan.propagating, false);
  assert.ok(evan.evanescentAttenDBPerM > 700);
});

test('Circular metallic waveguide TE11 dominant mode vs TM01 higher mode cutoff ordering', () => {
  const te11 = analyzeCircularWaveguide({
    innerRadiusMM: 12.0,
    frequencyGHz: 10.0,
    mode: 'TE11',
  });
  const tm01 = analyzeCircularWaveguide({
    innerRadiusMM: 12.0,
    frequencyGHz: 10.0,
    mode: 'TM01',
  });

  // TE11 cutoff (p'11 = 1.8412) = 7.32 GHz < TM01 cutoff (p01 = 2.4048) = 9.56 GHz
  assert.ok(te11.cutoffFrequencyGHz > 7.2 && te11.cutoffFrequencyGHz < 7.5);
  assert.ok(tm01.cutoffFrequencyGHz > 9.4 && tm01.cutoffFrequencyGHz < 9.7);
  assert.equal(te11.propagating, true);
  assert.equal(tm01.propagating, true);
  // Z_TE > ETA0 > Z_TM
  assert.ok(te11.waveImpedanceOhm > 376.73);
  assert.ok(tm01.waveImpedanceOhm < 376.73);
});
