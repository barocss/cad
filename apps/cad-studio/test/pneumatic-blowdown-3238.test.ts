import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluatePneumaticBlowdown,
  getPneumaticBlowdownPreset,
  PNEUMATIC_BLOWDOWN_DEFAULTS,
  PNEUMATIC_BLOWDOWN_PRESETS,
} from '../src/ui/pneumaticBlowdownPanelModel.ts';

test('ISO 6358 pneumatic blowdown computes choked/subsonic phases and cooling SVG (#3238)', () => {
  assert.equal(PNEUMATIC_BLOWDOWN_PRESETS.length, 3);
  const res = evaluatePneumaticBlowdown(PNEUMATIC_BLOWDOWN_DEFAULTS);
  assert.equal(res.valid, true);
  assert.ok(res.blowdown);
  assert.ok(res.peakFlow);
  assert.equal(res.peakFlow.regime, 'choked');
  assert.ok(res.blowdown.blowdownTimeS > 0);
  assert.ok(res.blowdown.chokedPhaseTimeS > 0);
  assert.ok(res.blowdown.finalTempC < PNEUMATIC_BLOWDOWN_DEFAULTS.initialTempC);
  assert.match(res.curveSvg, /ISO 6358 BLOWDOWN/);
  assert.equal(/>[^<]*#\d+/.test(res.curveSvg), false);

  const isoPreset = getPneumaticBlowdownPreset('n2-buffer');
  const isoRes = evaluatePneumaticBlowdown({
    presetId: isoPreset.id,
    tankVolumeL: isoPreset.tankVolumeL,
    initialPressureBarAbs: isoPreset.initialPressureBarAbs,
    finalPressureBarAbs: isoPreset.finalPressureBarAbs,
    conductanceLsBar: isoPreset.conductanceLsBar,
    criticalRatioB: isoPreset.criticalRatioB,
    polytropicIndex: isoPreset.polytropicIndex,
    initialTempC: isoPreset.initialTempC,
  });
  assert.equal(isoRes.valid, true);
  assert.ok(Math.abs((isoRes.blowdown?.finalTempC ?? 0) - isoPreset.initialTempC) < 1e-6);
});
