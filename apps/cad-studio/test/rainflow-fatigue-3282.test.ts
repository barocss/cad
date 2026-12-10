import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  evaluateRainflowFatiguePanel,
  getRainflowSpectrumPreset,
  RAINFLOW_FATIGUE_DEFAULTS,
  RAINFLOW_SPECTRUM_PRESETS,
} from '../src/ui/rainflowFatiguePanelModel';

describe('rainflowFatiguePanelModel', () => {
  it('extracts ASTM E1049 rainflow cycles and Miner damage across all presets', () => {
    for (const preset of RAINFLOW_SPECTRUM_PRESETS) {
      const res = evaluateRainflowFatiguePanel({
        presetId: preset.id,
        loadScale: 1.0,
        meanOffsetMPa: 0,
        enduranceLimitMPa: preset.enduranceLimitMPa,
      });
      assert.equal(res.valid, true);
      assert.ok(res.rainflow);
      assert.ok(res.rainflow.cycles.length > 0);
      assert.ok(res.rainflow.maxRange > 100);
      assert.ok(res.minerDamagePerBlock > 0);
      assert.ok(res.spectrumSvg.includes('<svg'));
      assert.equal(/>[^<]*#\d+/.test(res.spectrumSvg), false);
    }
  });

  it('increases Miner cumulative damage sharply when load scale increases', () => {
    const low = evaluateRainflowFatiguePanel({
      ...RAINFLOW_FATIGUE_DEFAULTS,
      loadScale: 0.8,
    });
    const high = evaluateRainflowFatiguePanel({
      ...RAINFLOW_FATIGUE_DEFAULTS,
      loadScale: 1.5,
    });
    assert.ok(high.minerDamagePerBlock > low.minerDamagePerBlock);
    assert.equal(getRainflowSpectrumPreset('aerospace-gust').id, 'aerospace-gust');
  });
});
