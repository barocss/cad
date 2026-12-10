import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateLbmShellPanel,
  LBM_SHELL_DEFAULTS,
  LBM_SHELL_PRESETS,
} from '../src/ui/lbmStreamlinesShellPanelModel';

describe('lbmStreamlinesShellPanelModel', () => {
  it('traces RK4 LBM streamlines and computes analytical shell eigenmodes across all presets', () => {
    for (const preset of LBM_SHELL_PRESETS) {
      const res = evaluateLbmShellPanel({
        presetId: preset.id,
        inletVelocityMPerS: preset.inletVelocityMPerS,
        heatLoadW: preset.heatLoadW,
        seedCount: preset.seedCount,
        shellWallMM: preset.shellWallMM,
        ribMultiplier: preset.ribMultiplier,
      });
      assert.equal(res.valid, true, res.error);
      assert.ok(res.cfd);
      assert.equal(res.rk4Lines.length, preset.seedCount);
      assert.equal(res.analyticalModes.length, 4);
      assert.ok(res.analyticalModes[0].freqHz > 100);
      assert.ok(res.combinedSvg.includes('<svg'));
      assert.ok(!/#\d+/.test(res.combinedSvg.replace(/#[0-9a-fA-F]{6}\b/g, '')));
    }
  });

  it('shifts shell eigenfrequencies upward when stiffening rib multiplier increases', () => {
    const smooth = evaluateLbmShellPanel({
      ...LBM_SHELL_DEFAULTS,
      ribMultiplier: 1.0,
    });
    const ribbed = evaluateLbmShellPanel({
      ...LBM_SHELL_DEFAULTS,
      ribMultiplier: 2.0,
    });
    assert.equal(smooth.valid, true);
    assert.equal(ribbed.valid, true);
    assert.ok(ribbed.analyticalModes[0].freqHz > smooth.analyticalModes[0].freqHz);
  });
});
