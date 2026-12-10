import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateQuarterWaveStub,
  QUARTER_WAVE_DEFAULTS,
  QUARTER_WAVE_PRESETS,
} from '../src/ui/quarterWaveStubPanelModel.ts';

test('Acoustic quarter-wave side-branch stub computes odd harmonics and TL spectrum SVG (#3243)', () => {
  assert.equal(QUARTER_WAVE_PRESETS.length, 3);
  const res = evaluateQuarterWaveStub(QUARTER_WAVE_DEFAULTS);
  assert.equal(res.valid, true);
  assert.ok(res.result);
  assert.ok(res.f1Hz > 80 && res.f1Hz < 220);
  assert.ok(Math.abs(res.f2Hz / res.f1Hz - 3) < 1e-6);
  assert.ok(Math.abs(res.f3Hz / res.f1Hz - 5) < 1e-6);
  assert.match(res.spectrumSvg, /QUARTER-WAVE SIDE-BRANCH/);
  assert.equal(/>[^<]*#\d+/.test(res.spectrumSvg), false);
});
