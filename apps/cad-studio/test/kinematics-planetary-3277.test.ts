import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  evaluateSliderPlanetaryPanel,
  getSliderPlanetaryPreset,
  SLIDER_PLANETARY_DEFAULTS,
  SLIDER_PLANETARY_PRESETS,
} from '../src/ui/sliderPlanetaryPanelModel';

describe('sliderPlanetaryPanelModel', () => {
  it('computes slider-crank kinematics, Grashof class, and planetary tooth solutions for all presets', () => {
    for (const preset of SLIDER_PLANETARY_PRESETS) {
      const res = evaluateSliderPlanetaryPanel({
        presetId: preset.id,
        crankRadiusMM: preset.crankRadiusMM,
        conRodLengthMM: preset.conRodLengthMM,
        crankRpm: preset.crankRpm,
        targetRatio: preset.targetRatio,
        planetCount: preset.planetCount,
      });
      assert.equal(res.valid, true);
      assert.ok(res.sliderCrank);
      assert.ok(res.grashof);
      assert.ok(res.sliderCrank.strokeMM >= preset.crankRadiusMM * 2);
      assert.ok(res.sliderCrank.maxSliderSpeedMPerS > 0);
      assert.ok(res.planetaryCandidates.length > 0);
      assert.ok(res.kinematicSvg.includes('<svg'));
      assert.equal(/>[^<]*#\d+/.test(res.kinematicSvg), false);
    }
  });

  it('scales peak slider speed linearly with crank RPM', () => {
    const slow = evaluateSliderPlanetaryPanel({
      ...SLIDER_PLANETARY_DEFAULTS,
      crankRpm: 1000,
    });
    const fast = evaluateSliderPlanetaryPanel({
      ...SLIDER_PLANETARY_DEFAULTS,
      crankRpm: 2000,
    });
    assert.ok(
      Math.abs(
        fast.sliderCrank!.maxSliderSpeedMPerS /
          slow.sliderCrank!.maxSliderSpeedMPerS -
          2,
      ) < 0.05,
    );
    assert.equal(getSliderPlanetaryPreset('ice-piston-5to1').id, 'ice-piston-5to1');
  });
});
