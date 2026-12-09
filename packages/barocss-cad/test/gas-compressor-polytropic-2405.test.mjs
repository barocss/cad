import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeGasCompressorPolytropic,
  analyzeMultistageIntercooledCompressor,
} from '../dist/index.js';

test('Wave 25 Item 4 (#2405) — ASME PTC 10 Polytropic Gas Compressor & Multi-Stage Intercooling', async (t) => {
  await t.test('evaluates single-stage air polytropic head, discharge temperature, and shaft power', () => {
    const comp = analyzeGasCompressorPolytropic({
      gas: 'air',
      suctionPressurePa: 101_325,
      dischargePressurePa: 405_300, // 4:1 pressure ratio
      suctionTempC: 20,
      massFlowKgS: 2.0,
      polytropicEfficiency: 0.8,
      mechanicalEfficiency: 0.97,
    });

    assert.ok(Math.abs(comp.pressureRatio - 4.0) < 1e-9);
    // sigma_p = 0.4 / (1.4 * 0.8) = 0.357143 => n = 1 / (1 - 0.357143) = 1.55556
    assert.ok(Math.abs(comp.polytropicExponentN - 1 / (1 - 0.4 / 1.12)) < 1e-9);
    // T2 = 293.15 * 4^0.357143 = 480.89 K = 207.74 C
    assert.ok(Math.abs(comp.dischargeTempC - 207.74) < 0.2);
    // Equivalent isentropic efficiency is lower than polytropic efficiency for compression
    assert.ok(comp.equivalentIsentropicEfficiency < 0.8 && comp.equivalentIsentropicEfficiency > 0.74);
    assert.ok(comp.shaftPowerKw > 370 && comp.shaftPowerKw < 405);
  });

  await t.test('shows substantial shaft power reduction and lower discharge temp with 3-stage intercooling at 16:1', () => {
    const multi = analyzeMultistageIntercooledCompressor({
      gas: 'air',
      suctionPressurePa: 100_000,
      dischargePressurePa: 1_600_000, // 16:1 total compression
      suctionTempC: 25,
      intercoolerOutletTempC: 35,
      intercoolerPressureDropFraction: 0.02,
      massFlowKgS: 1.5,
      polytropicEfficiency: 0.8,
      stageCount: 3,
    });

    assert.equal(multi.stages.length, 3);
    assert.ok(multi.powerSavingsPercent > 20);
    assert.ok(multi.maxStageDischargeTempC < 165);
    assert.ok(multi.totalIntercoolerDutyKw > 200);
  });
});
