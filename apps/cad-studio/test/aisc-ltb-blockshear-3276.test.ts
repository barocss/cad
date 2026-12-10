import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AISC_LTB_DEFAULTS,
  AISC_LTB_PRESETS,
  evaluateAiscLtbBlockPanel,
  getAiscLtbPreset,
} from '../src/ui/aiscLtbBlockShearPanelModel';

describe('aiscLtbBlockShearPanelModel', () => {
  it('evaluates AISC F2 LTB and block shear rupture for all presets', () => {
    for (const preset of AISC_LTB_PRESETS) {
      const res = evaluateAiscLtbBlockPanel({
        presetId: preset.id,
        unbracedLengthM: preset.unbracedLengthM,
        momentGradientCb: preset.momentGradientCb,
        appliedMomentKNm: preset.appliedMomentKNm,
        factoredDemandKn: preset.factoredDemandKn,
      });
      assert.equal(res.valid, true);
      assert.ok(res.ltb);
      assert.ok(res.blockShear);
      assert.ok(res.ltb.nominalFlexuralStrengthMnNmm > 0);
      assert.ok(res.ltb.limitingLengthLrMM > res.ltb.limitingLengthLpMM);
      assert.ok(res.blockShear.designCapacityLrfdKn > 0);
      assert.ok(res.ltbCurveSvg.includes('<svg'));
      assert.equal(/>[^<]*#\d+/.test(res.ltbCurveSvg), false);
    }
  });

  it('transitions from plastic-yielding to elastic-ltb as unbraced length grows', () => {
    const shortSpan = evaluateAiscLtbBlockPanel({
      ...AISC_LTB_DEFAULTS,
      unbracedLengthM: 1.0,
      momentGradientCb: 1.0,
    });
    const longSpan = evaluateAiscLtbBlockPanel({
      ...AISC_LTB_DEFAULTS,
      unbracedLengthM: 10.0,
      momentGradientCb: 1.0,
    });
    assert.equal(shortSpan.ltb!.ltbZone, 'plastic-yielding');
    assert.equal(longSpan.ltb!.ltbZone, 'elastic-ltb');
    assert.ok(
      shortSpan.ltb!.nominalFlexuralStrengthMnNmm >
        longSpan.ltb!.nominalFlexuralStrengthMnNmm,
    );
    assert.equal(getAiscLtbPreset('w12x26-coped').id, 'w12x26-coped');
  });
});
