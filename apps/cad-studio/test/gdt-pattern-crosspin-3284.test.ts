import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  evaluateGdtPinPanel,
  GDT_PIN_DEFAULTS,
  GDT_PIN_PRESETS,
  getGdtPinPreset,
} from '../src/ui/gdtPatternPinPanelModel';

describe('gdtPatternPinPanelModel', () => {
  it('evaluates ASME Y14.5 true-position pattern and cross-pin shear joint for all presets', () => {
    for (const preset of GDT_PIN_PRESETS) {
      const res = evaluateGdtPinPanel({
        presetId: preset.id,
        upperToleranceMM: preset.upperToleranceMM,
        driftScale: 1.0,
        pinDiameterMM: preset.pinDiameterMM,
        torqueNm: preset.torqueNm,
      });
      assert.equal(res.valid, true);
      assert.ok(res.pattern);
      assert.ok(res.crossPin);
      assert.equal(res.pattern.overallPasses, true);
      assert.ok(res.crossPin.governingSafetyFactor > 1);
      assert.ok(res.crossPin.breakawayShearTorqueNm > preset.torqueNm);
      assert.ok(res.patternSvg.includes('<svg'));
      assert.equal(/>[^<]*#\d+/.test(res.patternSvg), false);
    }
  });

  it('fails GD&T pattern check when positional drift exceeds tolerance plus MMC bonus', () => {
    const outOfTol = evaluateGdtPinPanel({
      ...GDT_PIN_DEFAULTS,
      driftScale: 3.5,
    });
    assert.equal(outOfTol.pattern!.overallPasses, false);
    assert.equal(getGdtPinPreset('precision-rfs-dowel').id, 'precision-rfs-dowel');
  });
});
