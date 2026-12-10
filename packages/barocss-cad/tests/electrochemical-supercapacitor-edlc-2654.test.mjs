import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeEdlcBankElectricals,
  analyzeSupercapacitorBankEdlc,
} from '../dist/index.js';

test('EDLC bank series-parallel scaling preserves cell RC time constant tau = R * C', () => {
  const single = computeEdlcBankElectricals({
    cellCapacitanceF: 3000,
    cellEsrMOhm: 0.29,
    seriesCellCount: 1,
    parallelStringCount: 1,
  });
  const module = computeEdlcBankElectricals({
    cellCapacitanceF: 3000,
    cellEsrMOhm: 0.29,
    seriesCellCount: 18,
    parallelStringCount: 2,
  });

  // Exact scaling invariant: (Np/Ns * C) * (Ns/Np * R) === C * R
  assert.ok(Math.abs(module.bankTimeConstantS - single.bankTimeConstantS) < 1e-12);
  assert.ok(Math.abs(module.bankCapacitanceF - (3000 * 2) / 18) < 1e-9);
  assert.ok(Math.abs(module.bankEsrMOhm - (0.29 * 18) / 2) < 1e-9);
});

test('48 V Maxwell-class supercapacitor module obeys 75% energy utilization, pulse energy conservation & constant-power discharge', () => {
  // 18S x 1P 3000 F / 2.7 V (48.6 V max -> 24.3 V min) ultracapacitor module, 200 A pulse & 8 kW constant power
  const res = analyzeSupercapacitorBankEdlc({
    cellCapacitanceF: 3000,
    cellEsrMOhm: 0.29,
    cellMaxVoltageV: 2.7,
    seriesCellCount: 18,
    parallelStringCount: 1,
    pulseCurrentA: 200,
    constantPowerLoadKW: 8.0,
  });

  // V_min = 0.5 * V_max -> exact 75% electrostatic energy utilization
  assert.ok(Math.abs(res.energyUtilizationFraction - 0.75) < 1e-12);
  // 48.6 V, 166.7 F -> stored = 0.5 * 166.67 * 48.6^2 / 3600 = 54.68 Wh; usable = 41.0 Wh
  assert.ok(Math.abs(res.totalStoredEnergyWh - 54.675) < 0.05);
  assert.ok(res.initialEsrVoltageSagV > 0.9 && res.initialEsrVoltageSagV < 1.2);
  assert.ok(res.constantCurrentDurationS > 18 && res.constantCurrentDurationS < 21);
  // High efficiency (> 94%) at 200 A moderate pulse
  assert.ok(res.pulseEfficiency > 0.94 && res.pulseEfficiency < 0.99);
  // Constant-power 8 kW discharge lasts ~ 17 - 19 s (less than 41 Wh / 8 kW = 18.45 s due to ESR loss)
  assert.ok(res.constantPowerDurationS > 16 && res.constantPowerDurationS < 18.5);
  assert.ok(res.matchedPeakPowerKW > 100);
});
