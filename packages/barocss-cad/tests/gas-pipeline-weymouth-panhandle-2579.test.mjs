import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeGasTransmissionPipeline } from '../dist/index.js';

test('20-inch high-pressure natural gas transmission pipeline Panhandle B, Weymouth & linepack', () => {
  // D = 500 mm ID, L = 100 km, P1 = 7000 kPa (70 bar), P2 = 5000 kPa (50 bar), G = 0.60
  const panB = analyzeGasTransmissionPipeline({
    equation: 'panhandle-b',
    innerDiameterMm: 500,
    lengthKm: 100,
    inletPressureKpa: 7000,
    outletPressureKpa: 5000,
    gasSpecificGravity: 0.6,
    flowingTempC: 15,
    compressibilityZ: 0.88,
    pipelineEfficiency: 0.95,
  });

  // Average pressure = (2/3)*(7000 + 5000 - 35e6/12000) = 6055.56 kPa
  assert.ok(Math.abs(panB.averagePressureKpa - 6055.56) < 0.1);
  // 20-inch 100 km line at 70->50 bar carries ~ 7–14 MSm^3/day (~250–500 MMSCFD)
  assert.ok(panB.standardFlowSm3PerDay > 5e6 && panB.standardFlowSm3PerDay < 16e6);
  assert.ok(panB.standardFlowMmscfd > 180 && panB.standardFlowMmscfd < 550);
  // Outlet velocity exceeds inlet velocity due to gas expansion at lower pressure
  assert.ok(panB.outletGasVelocityMPerS > panB.inletGasVelocityMPerS * 1.35);
  assert.equal(panB.passesErosionalVelocityCheck, true);
  // Linepack inventory: V_pipe = pi*0.25^2*100000 = 19,635 m^3 * (6055.56/101.325) / 0.88 ≈ 1.334 MSm^3
  assert.ok(panB.linepackInventorySm3 > 1.2e6 && panB.linepackInventorySm3 < 1.5e6);

  // Weymouth is more conservative (lower flow) than Panhandle B for large smooth transmission pipes
  const weymouth = analyzeGasTransmissionPipeline({
    equation: 'weymouth',
    innerDiameterMm: 500,
    lengthKm: 100,
    inletPressureKpa: 7000,
    outletPressureKpa: 5000,
    gasSpecificGravity: 0.6,
    flowingTempC: 15,
    compressibilityZ: 0.88,
    pipelineEfficiency: 0.95,
  });
  assert.ok(weymouth.standardFlowSm3PerDay < panB.standardFlowSm3PerDay);
});

test('uphill elevation gain reduces gas transmission capacity compared to level pipeline', () => {
  const base = {
    equation: 'panhandle-a',
    innerDiameterMm: 400,
    lengthKm: 60,
    inletPressureKpa: 6000,
    outletPressureKpa: 4500,
  };
  const level = analyzeGasTransmissionPipeline({ ...base, elevationChangeM: 0 });
  const uphill = analyzeGasTransmissionPipeline({ ...base, elevationChangeM: 800 });

  assert.ok(uphill.elevationParameterS > 0);
  assert.ok(uphill.standardFlowSm3PerDay < level.standardFlowSm3PerDay);
});
