import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CHATTER_EDM_DEFAULTS,
  CHATTER_EDM_PRESETS,
  evaluateChatterEdmPanel,
  getChatterEdmPreset,
} from '../src/ui/chatterEdmPanelModel';

describe('chatterEdmPanelModel', () => {
  it('computes valid chatter stability lobes and die-sinker EDM metrics for all presets', () => {
    for (const preset of CHATTER_EDM_PRESETS) {
      const res = evaluateChatterEdmPanel({
        presetId: preset.id,
        naturalFrequencyHz: preset.naturalFrequencyHz,
        dampingRatio: preset.dampingRatio,
        modalStiffnessMNPerM: preset.modalStiffnessMNPerM,
        fluteCount: preset.fluteCount,
        edmMaterial: preset.edmMaterial,
        peakCurrentA: preset.peakCurrentA,
        cavityVolumeMM3: preset.cavityVolumeMM3,
      });
      assert.equal(res.valid, true);
      assert.ok(res.sld);
      assert.ok(res.edm);
      assert.ok(res.sld.stabilityEnvelope.length > 20);
      assert.ok(
        res.sld.sweetSpotCriticalDepthMM >= res.sld.unconditionalStableDepthMM,
      );
      assert.ok(res.edm.volumetricMrrMM3PerMin > 0);
      assert.ok(res.edm.estimatedBurnTimeMin > 0);
      assert.ok(res.sldSvg.includes('<svg'));
      assert.equal(/>[^<]*#\d+/.test(res.sldSvg), false);
    }
  });

  it('increases stable depth with higher modal stiffness and faster EDM burn with higher current', () => {
    const lowK = evaluateChatterEdmPanel({
      ...CHATTER_EDM_DEFAULTS,
      modalStiffnessMNPerM: 6,
      peakCurrentA: 12,
    });
    const highK = evaluateChatterEdmPanel({
      ...CHATTER_EDM_DEFAULTS,
      modalStiffnessMNPerM: 18,
      peakCurrentA: 32,
    });
    assert.ok(
      highK.sld!.unconditionalStableDepthMM >
        lowK.sld!.unconditionalStableDepthMM,
    );
    assert.ok(
      highK.edm!.estimatedBurnTimeMin < lowK.edm!.estimatedBurnTimeMin,
    );
    assert.equal(getChatterEdmPreset('ti64-cavity').id, 'ti64-cavity');
  });
});
