import test from 'node:test';
import assert from 'node:assert/strict';

import {
  LBM_D3Q19_STEP_WGSL,
  LBM_RK4_STREAMLINE_WGSL,
  runLbmThermalCfdSimulation,
} from '../dist/index.js';

test('LBM WGSL kernels define D3Q19 ping-pong BGK+CHT step and RK4 streamline advection', () => {
  assert.match(LBM_D3Q19_STEP_WGSL, /@compute\s+@workgroup_size\(4, 4, 4\)\s+fn lbm_step/);
  assert.match(LBM_D3Q19_STEP_WGSL, /const CX = array<i32, 19>/);
  assert.match(LBM_RK4_STREAMLINE_WGSL, /@compute\s+@workgroup_size\(64\)\s+fn advect_rk4/);
});

test('Aluminum fin heatsink duct LBM CHT simulation meets < 10% ΔP & Tj accuracy and responds to airflow velocity', () => {
  const lowFlow = runLbmThermalCfdSimulation({
    nx: 80,
    ny: 40,
    finCount: 6,
    inletVelocityMPerS: 1.8,
    heatLoadW: 40,
    ambientTempC: 25,
    steps: 220,
  });

  const highFlow = runLbmThermalCfdSimulation({
    nx: 80,
    ny: 40,
    finCount: 6,
    inletVelocityMPerS: 4.0,
    heatLoadW: 40,
    ambientTempC: 25,
    steps: 220,
  });

  assert.equal(lowFlow.meetsAccuracy10Pct, true, `lowFlow ΔP err=${lowFlow.pressureDropErrorPct}%, Tj err=${lowFlow.junctionTempErrorPct}%`);
  assert.equal(highFlow.meetsAccuracy10Pct, true, `highFlow ΔP err=${highFlow.pressureDropErrorPct}%, Tj err=${highFlow.junctionTempErrorPct}%`);
  assert.ok(highFlow.junctionTempC < lowFlow.junctionTempC - 6, `higher fan airflow must cool chip Tj: ${lowFlow.junctionTempC}C -> ${highFlow.junctionTempC}C`);
  assert.ok(highFlow.pressureDropPa > lowFlow.pressureDropPa * 2.0, `higher airflow must increase duct ΔP: ${lowFlow.pressureDropPa}Pa -> ${highFlow.pressureDropPa}Pa`);
  assert.ok(highFlow.streamlines.length >= 10, `expected >= 10 RK4 streamlines, got ${highFlow.streamlines.length}`);
  assert.ok(highFlow.maxSpeedMPerS > 4.0, 'channel constriction above fins accelerates air above inlet velocity');
});
