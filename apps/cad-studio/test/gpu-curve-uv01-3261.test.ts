import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CURVE_ARC_PRESETS,
  evaluateGpuCurveUv01,
  GPU_CURVE_UV01_DEFAULTS,
  NATIVE_UV01_PRESETS,
} from '../src/ui/gpuCurveUv01PanelModel.ts';

test('GPU uniform curve preview & native surface UV01 material compiler (#3261)', () => {
  assert.equal(CURVE_ARC_PRESETS.length, 2);
  assert.equal(NATIVE_UV01_PRESETS.length, 2);
  for (const arc of CURVE_ARC_PRESETS) {
    const res = evaluateGpuCurveUv01({
      ...GPU_CURVE_UV01_DEFAULTS,
      arcPresetId: arc.id,
    });
    assert.equal(res.valid, true, res.error ?? arc.id);
    assert.equal(res.sampleCount, GPU_CURVE_UV01_DEFAULTS.sampleCount);
    assert.ok(res.curveLengthMM > 40);
    assert.equal(res.uv01Profile, 'native-surface-opaque-uv01-fragment-v0');
    assert.match(res.curveSvg, /UNIFORM CURVE PREVIEW/);
    assert.equal(/>[^<]*#\d+/.test(res.curveSvg), false);
  }
});
