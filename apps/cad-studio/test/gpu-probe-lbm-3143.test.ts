import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LBM_HEATSINK_PRESETS,
  evaluateInteractiveLbmPanel,
  probeRuntimeGpuHardware,
} from '../src/ui/gpuProbeLbmPanelModel';

test('Live WebGPU Hardware Probe & Interactive LBM Thermal-CFD (#3143)', async () => {
  assert.equal(LBM_HEATSINK_PRESETS.length, 3);

  // 1. Runtime GPU hardware probe works cleanly in SSR/Node fallback mode
  const caps = await probeRuntimeGpuHardware();
  assert.ok(['webgpu', 'webgl2', '2d-hlr'].includes(caps.recommendedBackend));
  assert.equal(typeof caps.webgpuApi, 'boolean');

  // 2. All heatsink presets solve LBM CHT + RK4 streamlines & render SVG
  for (const preset of LBM_HEATSINK_PRESETS) {
    const evalRes = evaluateInteractiveLbmPanel(preset.input);
    assert.ok(
      evalRes.result.junctionTempC > preset.input.ambientTempC,
      `${preset.id} Tj should exceed ambient`,
    );
    assert.ok(evalRes.result.pressureDropPa > 0, `${preset.id} dP should be positive`);
    assert.ok(evalRes.result.thermalResistanceCPerW > 0);
    assert.ok(evalRes.result.streamlines.length >= 3);
    assert.ok(
      evalRes.thermalStreamlineSvg.includes('<svg') &&
        evalRes.thermalStreamlineSvg.includes('RK4 Streamlines'),
    );
  }
});
