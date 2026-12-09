import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeCircleOverlapArea,
  evaluateWindTurbinePowerMw,
  analyzeWindFarmWakes,
} from '../dist/index.js';

test('exact circle overlap area and wind turbine cubic-ramp power curve', () => {
  // Identical circles completely overlapping => pi*r^2
  assert.ok(Math.abs(computeCircleOverlapArea(10, 10, 0) - Math.PI * 100) < 1e-9);
  // Disjoint circles => 0
  assert.equal(computeCircleOverlapArea(10, 10, 25), 0);
  // Power curve cut-in / rated / cut-out bounds
  assert.equal(evaluateWindTurbinePowerMw(2.5, 5.0), 0);
  assert.equal(evaluateWindTurbinePowerMw(12.0, 5.0), 5.0);
  assert.equal(evaluateWindTurbinePowerMw(26.0, 5.0), 0);
});

test('inline 4-turbine offshore row Jensen-Park wake deficit, Katic superposition & array efficiency', () => {
  // 4 x 5 MW turbines (D = 126 m) aligned along East-West axis at 6D (756 m) spacing, West wind (270 deg)
  const D = 126;
  const turbines = [
    { id: 'W1', xM: 0, yM: 0 },
    { id: 'W2', xM: 6 * D, yM: 0 },
    { id: 'W3', xM: 12 * D, yM: 0 },
    { id: 'W4', xM: 18 * D, yM: 0 },
  ];

  const inlineRes = analyzeWindFarmWakes({
    wakeModel: 'jensen-park',
    rotorDiameterM: D,
    ratedPowerMw: 5.0,
    thrustCoeffCT: 0.8,
    wakeDecayCoeffK: 0.04,
    freestreamWindSpeedMPerS: 9.0,
    windDirectionFromDeg: 270, // blowing +x directly down the row
    turbines,
  });

  // Lead turbine W1 is completely unwaked; downstream turbines experience progressive wake deficits
  assert.equal(inlineRes.turbines[0].velocityDeficitFraction, 0);
  assert.ok(inlineRes.turbines[1].velocityDeficitFraction > 0.15);
  assert.ok(inlineRes.turbines[3].effectiveWindSpeedMPerS < inlineRes.turbines[1].effectiveWindSpeedMPerS);
  assert.ok(inlineRes.arrayEfficiency > 0.45 && inlineRes.arrayEfficiency < 0.85);
  assert.ok(inlineRes.estimatedAnnualEnergyGwh > 25 && inlineRes.estimatedAnnualEnergyGwh < 65);
  assert.ok(
    Math.abs(inlineRes.estimatedAnnualEnergyGwh - (inlineRes.netFarmPowerMw * 8760 * 0.95) / 1000) <
      1e-9,
  );

  // Crosswind (South wind, 180 deg) produces zero wake interference (100% array efficiency)
  const crossRes = analyzeWindFarmWakes({
    wakeModel: 'jensen-park',
    rotorDiameterM: D,
    ratedPowerMw: 5.0,
    freestreamWindSpeedMPerS: 9.0,
    windDirectionFromDeg: 180,
    turbines,
  });
  assert.equal(crossRes.arrayEfficiency, 1.0);
  assert.equal(crossRes.wakeLossPercent, 0);
});

test('Bastankhah-Porte-Angel Gaussian wake model predicts higher centerline deficit than lateral offset', () => {
  const D = 140;
  const aligned = analyzeWindFarmWakes({
    wakeModel: 'bastankhah-gaussian',
    rotorDiameterM: D,
    ratedPowerMw: 6.0,
    freestreamWindSpeedMPerS: 9.5,
    windDirectionFromDeg: 270,
    turbines: [
      { xM: 0, yM: 0 },
      { xM: 7 * D, yM: 0 },
    ],
  });
  const offset = analyzeWindFarmWakes({
    wakeModel: 'bastankhah-gaussian',
    rotorDiameterM: D,
    ratedPowerMw: 6.0,
    freestreamWindSpeedMPerS: 9.5,
    windDirectionFromDeg: 270,
    turbines: [
      { xM: 0, yM: 0 },
      { xM: 7 * D, yM: 1.5 * D },
    ],
  });
  assert.ok(aligned.turbines[1].velocityDeficitFraction > offset.turbines[1].velocityDeficitFraction * 2);
});
