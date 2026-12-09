import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzePlateHeatExchanger } from '../dist/index.js';

const WATER_HOT = {
  massFlowKgPerS: 4.0,
  inletTempC: 80,
  outletTempC: 50,
  densityKgPerM3: 980,
  specificHeatJPerKgK: 4185,
  viscosityPaS: 0.00043,
  thermalConductivityWPerMK: 0.655,
};

const WATER_COLD = {
  massFlowKgPerS: 5.0,
  inletTempC: 20,
  densityKgPerM3: 995,
  specificHeatJPerKgK: 4180,
  viscosityPaS: 0.00075,
  thermalConductivityWPerMK: 0.62,
};

test('Chevron Plate Heat Exchanger thermal transfer U, LMTD, and hard (30 deg) vs soft (60 deg) chevron tradeoff', () => {
  const base = {
    plateWidthM: 0.40,
    plateLengthM: 1.0,
    channelSpacingMM: 3.0,
    plateThicknessMM: 0.6,
    plateThermalConductivityWPerMK: 16.0,
    activePlateCount: 35,
    passesPerSide: 1,
    hotStream: WATER_HOT,
    coldStream: WATER_COLD,
  };

  const hard30 = analyzePlateHeatExchanger({ ...base, chevronAngleDeg: 30 });
  const soft60 = analyzePlateHeatExchanger({ ...base, chevronAngleDeg: 60 });

  // Energy balance: Q = 4.0 * 4185 * 30 = 502.2 kW -> cold outlet = 20 + 502200/(5*4180) = 44.03 C
  assert.ok(Math.abs(hard30.heatDutyKW - 502.2) < 1e-6);
  assert.ok(Math.abs(hard30.coldSide.outletTempC - 44.0287) < 0.01);

  // Hard thermal plate (30 deg) gives higher U AND higher pressure drop than soft plate (60 deg)
  assert.ok(hard30.overallFouledUWPerM2K > soft60.overallFouledUWPerM2K * 1.25);
  assert.ok(hard30.hotSide.channelPressureDropKPa > soft60.hotSide.channelPressureDropKPa * 2.5);
  assert.ok(hard30.overallCleanUWPerM2K > 4000 && hard30.overallCleanUWPerM2K < 9000);
  assert.equal(hard30.thermallyAdequate, true);
  assert.ok(hard30.overSurfaceRatio > 1.2);
});
