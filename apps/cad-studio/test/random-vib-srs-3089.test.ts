import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PSD_PROFILE_PRESETS,
  SHOCK_PRESETS,
  evaluateRandomVibPanel,
  evaluateShockSrsPanel,
  getPsdPreset,
  getShockPreset,
} from '../src/ui/randomVibSrsPanelModel';

test('evaluates all Random Vibration Miles PSD presets with Steinberg fatigue (#3089)', () => {
  for (const preset of PSD_PROFILE_PRESETS) {
    const res = evaluateRandomVibPanel({
      naturalFrequencyHz: preset.naturalFrequencyHz,
      qualityFactorQ: preset.qualityFactorQ,
      psdProfile: preset.profile,
      durationS: preset.durationS,
      stressPerGMpa: preset.stressPerGMpa,
      snReferenceStressMpa: preset.snReferenceStressMpa,
    });
    assert.ok((res.overallInputGrms ?? 0) > 0.5);
    assert.ok(res.responseGrms > 1);
    assert.ok(Math.abs(res.response3SigmaG - 3 * res.responseGrms) < 1e-6);
    assert.ok(res.peak3SigmaDisplacementMm > 0);
    assert.ok((res.steinbergCumulativeDamage ?? -1) >= 0);
  }

  const gevs = getPsdPreset('nasa-gevs');
  const qLo = evaluateRandomVibPanel({
    naturalFrequencyHz: gevs.naturalFrequencyHz,
    qualityFactorQ: 5,
    psdProfile: gevs.profile,
  });
  const qHi = evaluateRandomVibPanel({
    naturalFrequencyHz: gevs.naturalFrequencyHz,
    qualityFactorQ: 20,
    psdProfile: gevs.profile,
  });
  // G_rms ~ sqrt(Q), so 4x Q doubles responseGrms
  assert.ok(Math.abs(qHi.responseGrms / qLo.responseGrms - 2) < 1e-6);
});

test('evaluates all Shock Response Spectrum & shock isolator presets with SVG (#3089)', () => {
  for (const preset of SHOCK_PRESETS) {
    const summary = evaluateShockSrsPanel(preset.input);
    assert.equal(
      summary.isolator.feasible,
      true,
      `${preset.id}: transG=${summary.isolator.transmittedPeakAccelG.toFixed(1)}/${preset.input.maxTransmittedAccelG}, sway=${summary.isolator.requiredSwaySpaceMM.toFixed(1)}/${preset.input.availableSwaySpaceMM}`,
    );
    assert.ok(summary.isolator.transmittedPeakAccelG <= preset.input.maxTransmittedAccelG + 1e-6);
    assert.ok(summary.isolator.requiredSwaySpaceMM <= preset.input.availableSwaySpaceMM + 1e-6);
    assert.ok(summary.srsCurve.length >= 10);
    assert.ok(summary.srsSvg.includes('<polyline'));
  }

  const drop = getShockPreset('mil-drop-50g');
  const tightSway = evaluateShockSrsPanel({
    ...drop.input,
    availableSwaySpaceMM: 2,
  });
  assert.equal(tightSway.isolator.feasible, false);
});
