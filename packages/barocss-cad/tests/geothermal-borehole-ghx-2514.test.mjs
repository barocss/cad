import test from 'node:test';
import assert from 'node:assert/strict';
import {
  exponentialIntegralE1,
  computeBoreholeThermalResistance,
  analyzeGeothermalBoreholeGhx,
} from '../dist/index.js';

test('Exponential integral E_1(x) accuracy and Remund borehole thermal resistance R_b', () => {
  // Known Abramowitz & Stegun table values: E1(1.0) = 0.2193839, E1(0.01) = 4.03793
  assert.ok(Math.abs(exponentialIntegralE1(1.0) - 0.2193839) < 1e-4);
  assert.ok(Math.abs(exponentialIntegralE1(0.01) - 4.03793) < 1e-3);

  // Thermally enhanced grout (1.8 W/(m*K)) drastically cuts borehole resistance R_b vs standard bentonite (0.75)
  const stdGrout = computeBoreholeThermalResistance({
    boreholeDiameterMM: 130,
    pipeOuterDiameterMM: 32,
    pipeWallThicknessMM: 3.0,
    groutThermalConductivityWPerMK: 0.75,
    shankPlacement: 'average',
  });
  const enhGrout = computeBoreholeThermalResistance({
    boreholeDiameterMM: 130,
    pipeOuterDiameterMM: 32,
    pipeWallThicknessMM: 3.0,
    groutThermalConductivityWPerMK: 1.8,
    shankPlacement: 'average',
  });
  assert.ok(stdGrout.boreholeResistanceRbMKPerW > 0.16 && stdGrout.boreholeResistanceRbMKPerW < 0.28);
  assert.ok(enhGrout.boreholeResistanceRbMKPerW < stdGrout.boreholeResistanceRbMKPerW * 0.65);
});

test('ASHRAE vertical geothermal GHX borefield sizing for cooling-dominated commercial building', () => {
  const ghx = analyzeGeothermalBoreholeGhx({
    borehole: {
      boreholeDiameterMM: 130,
      pipeOuterDiameterMM: 32,
      pipeWallThicknessMM: 3.0,
      groutThermalConductivityWPerMK: 1.6,
      shankPlacement: 'average',
    },
    soil: {
      undisturbedGroundTempC: 13.0,
      groundThermalConductivityWPerMK: 2.4,
      groundThermalDiffusivityM2PerDay: 0.085,
    },
    peakCoolingGroundLoadW: 45000,
    peakHeatingGroundLoadW: 32000,
    annualAverageGroundLoadW: 5000, // net cooling-dominated
    meanFluidTempCoolingC: 31.0,
    meanFluidTempHeatingC: 2.0,
    targetBoreholeDepthM: 100,
    flowRatePerBoreholeKgPerS: 0.25,
  });

  // Short-circuiting correction slightly increases effective R_b
  assert.ok(ghx.effectiveBoreholeResistanceMKPerW > ghx.boreholeResistanceRbMKPerW);
  // Typical commercial ground loop yields ~40 - 75 W/m specific heat exchange rate
  assert.ok(ghx.specificPeakHeatRateWPerM > 35 && ghx.specificPeakHeatRateWPerM < 85);
  assert.ok(ghx.requiredTotalLengthM > 500 && ghx.requiredTotalLengthM < 1200);
  assert.ok(ghx.boreholeCount >= 5 && ghx.boreholeCount <= 12);
  assert.ok(Math.abs(ghx.boreholeCount * ghx.actualDepthPerBoreholeM - ghx.requiredTotalLengthM) < 1e-6);
});
