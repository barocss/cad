import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FDTD_ACCUMULATE_RMS_WGSL,
  LBM_D2Q9_COLLIDE_WGSL,
  LBM_D2Q9_STREAM_WGSL,
  LBM_CHT_THERMAL_STEP_WGSL,
  runFdtdEmiWebGpu,
  runLbmThermalCfdWebGpu,
  evaluateRayleighAcousticFieldWebGpu,
  solveMotorHousingModalAnalysis,
  benchmarkWebGpuMultiphysicsParity,
} from '../dist/index.js';

test('WGSL multiphysics compute shader sources expose expected compute entrypoints', () => {
  assert.match(FDTD_ACCUMULATE_RMS_WGSL, /@compute @workgroup_size\(64\)/);
  assert.match(FDTD_ACCUMULATE_RMS_WGSL, /fn accumRms/);
  assert.match(LBM_D2Q9_COLLIDE_WGSL, /@compute @workgroup_size\(8, 8\)/);
  assert.match(LBM_D2Q9_COLLIDE_WGSL, /fn lbm_collide/);
  assert.match(LBM_D2Q9_STREAM_WGSL, /fn lbm_stream/);
  assert.match(LBM_CHT_THERMAL_STEP_WGSL, /fn cht_step/);
});

test('WebGPU multiphysics executors fall back cleanly to CPU when GPUDevice is null', async () => {
  const fdtd = await runFdtdEmiWebGpu(null, { nx: 40, ny: 32, steps: 60, frequencyGHz: 2.45 });
  assert.equal(fdtd.backend, 'cpu');
  assert.equal(fdtd.stable, true);
  assert.equal(fdtd.ezRms.length, 40 * 32);

  const lbm = await runLbmThermalCfdWebGpu(null, { nx: 48, ny: 24, steps: 90 });
  assert.equal(lbm.backend, 'cpu');
  assert.equal(lbm.meetsAccuracy10Pct, true);

  const modal = solveMotorHousingModalAnalysis({ modeCount: 4 });
  const nvh = await evaluateRayleighAcousticFieldWebGpu(null, modal, 1, { nx: 32, ny: 32, fieldExtentMM: 600 });
  assert.equal(nvh.backend, 'cpu');
  assert.ok(nvh.peakSplDB > 40);
});

test('benchmarkWebGpuMultiphysicsParity reports 100% parity on CPU fallback', async () => {
  const bench = await benchmarkWebGpuMultiphysicsParity(null);
  assert.equal(bench.webgpuAvailable, false);
  assert.equal(bench.allParityPassed, true);
  assert.equal(bench.entries.length, 3);
  for (const e of bench.entries) {
    assert.equal(e.parityPassed, true, `parity failed for ${e.solver}`);
    assert.equal(e.maxAbsError, 0);
  }
});
