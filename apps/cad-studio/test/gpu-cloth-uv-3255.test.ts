import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CLOTH_UV_PRESETS,
  evaluateGpuClothUv,
  GPU_CLOTH_UV_DEFAULTS,
} from '../src/ui/gpuClothUvPanelModel.ts';

test('GPU 17x17 cloth layer admission & Engine UV material compiler (#3255)', () => {
  assert.equal(CLOTH_UV_PRESETS.length, 3);
  for (const preset of CLOTH_UV_PRESETS) {
    const res = evaluateGpuClothUv({
      ...GPU_CLOTH_UV_DEFAULTS,
      presetId: preset.id,
    });
    assert.equal(res.valid, true, preset.id);
    assert.equal(res.vertexCount, 289);
    assert.equal(res.triangleCount, 512);
    assert.ok(res.normalMeanY > 0.5);
    assert.ok(res.uvExpr.length > 0);
    assert.match(res.clothSvg, /GPU CLOTH LAYER/);
    assert.equal(/>[^<]*#\d+/.test(res.clothSvg), false);
  }
});
