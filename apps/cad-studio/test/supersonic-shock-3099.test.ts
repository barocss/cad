import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EXPANSION_PRESETS,
  OBLIQUE_SHOCK_PRESETS,
  evaluateObliqueShockPanel,
  evaluatePrandtlMeyerPanel,
} from '../src/ui/supersonicShockPanelModel';

test('evaluates attached & detached supersonic oblique shock presets with theta-beta-M SVG (#3099)', () => {
  for (const preset of OBLIQUE_SHOCK_PRESETS) {
    const summary = evaluateObliqueShockPanel(preset.input);
    assert.ok(summary.thetaBetaSvg.includes('<polyline'));
    assert.ok(summary.result.maxDeflectionAngleDeg > 10);
    if (preset.id === 'mach15-bow-detached') {
      assert.equal(summary.result.isShockDetached, true);
      assert.equal(summary.result.weakShockAngleDeg, null);
    } else {
      assert.equal(summary.result.isShockDetached, false);
      assert.ok((summary.result.downstreamMach ?? 0) < preset.input.upstreamMach);
      assert.ok((summary.result.staticPressureRatioP2OverP1 ?? 0) > 1.5);
      assert.ok((summary.result.totalPressureRecoveryP02OverP01 ?? 0) < 1.0);
    }
  }
});

test('evaluates all Prandtl-Meyer supersonic expansion corner presets (#3099)', () => {
  for (const preset of EXPANSION_PRESETS) {
    const res = evaluatePrandtlMeyerPanel(preset.upstreamMach, preset.turnAngleDeg, preset.gamma);
    assert.ok(res.downstreamMach > preset.upstreamMach);
    assert.ok(res.staticPressureRatioP2OverP1 > 0 && res.staticPressureRatioP2OverP1 < 1);
    assert.ok(res.staticTemperatureRatioT2OverT1 > 0 && res.staticTemperatureRatioT2OverT1 < 1);
  }
});
