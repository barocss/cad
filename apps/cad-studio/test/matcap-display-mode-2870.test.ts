import test from 'node:test';
import assert from 'node:assert/strict';
import { CAD_DISPLAY_MODES } from '../src/app/studioConstants';
import { displayModeStatus, lineDisplayMode, matCapPresetOfDisplayMode, type DisplayMode } from '../src/viewport/viewportSceneShared';

const MATCAP_CASES: readonly [DisplayMode, string][] = [
  ['matcap-clay', 'studio-clay'],
  ['matcap-steel', 'brushed-steel'],
  ['matcap-ceramic', 'ceramic-white'],
  ['matcap-anodized', 'anodized-aluminum'],
];

test('#2870: CAD Studio exposes all 4 WebGPU MatCap display modes cleanly in DisplayMode contract', () => {
  const values = new Set(CAD_DISPLAY_MODES.map(m => m.value));
  for (const [mode, preset] of MATCAP_CASES) {
    assert.ok(values.has(mode), `CAD_DISPLAY_MODES must include ${mode}`);
    assert.equal(matCapPresetOfDisplayMode(mode), preset);
    assert.equal(lineDisplayMode(mode), false);
    assert.deepEqual(displayModeStatus({ displayMode: mode }, 'shaded-with-edges'), {
      requested: mode,
      effective: mode,
      supported: true,
    });
  }
  assert.equal(matCapPresetOfDisplayMode('shaded-with-edges'), null);
  assert.equal(matCapPresetOfDisplayMode('technical'), null);
});
