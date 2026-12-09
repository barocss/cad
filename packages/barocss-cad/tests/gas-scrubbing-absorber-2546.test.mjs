import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeColburnNOG,
  computeKremserStages,
  computeEckertFloodingCapacity,
  analyzePackedGasScrubber,
} from '../dist/index.js';

test('Colburn N_OG and Kremser equilibrium stages match analytical limits at A=1 and A>1', () => {
  // At A = 1, x_in = 0, y_in = 0.02, y_out = 0.002 => (0.02 - 0.002)/0.002 = 9.0
  const nOgUnit = computeColburnNOG(0.02, 0.002, 0, 1.0, 1.0);
  const nEqUnit = computeKremserStages(0.02, 0.002, 0, 1.0, 1.0);
  assert.ok(Math.abs(nOgUnit - 9.0) < 1e-6);
  assert.ok(Math.abs(nEqUnit - 9.0) < 1e-6);

  // Higher absorption factor A = 1.5 reduces required transfer units & stages
  const nOgHigh = computeColburnNOG(0.02, 0.002, 0, 1.0, 1.5);
  const nEqHigh = computeKremserStages(0.02, 0.002, 0, 1.0, 1.5);
  assert.ok(nOgHigh < nOgUnit && nOgHigh > 2.5);
  assert.ok(nEqHigh < nEqUnit && nEqHigh > 2.0);
});

test('packed-bed ammonia/acid-gas water scrubber sizing, packing height & Eckert diameter', () => {
  // 98% removal of 2% solute in 0.10 kmol/s air (~2.9 kg/s, ~2.4 m^3/s), m = 1.2
  const res = analyzePackedGasScrubber({
    gasMolarFlowKmolPerS: 0.1,
    liquidToMinRatio: 1.5,
    inletGasMoleFrac: 0.02,
    targetOutletGasMoleFrac: 0.0004,
    equilibriumSlopeM: 1.2,
    heightOfTransferUnitM: 0.65,
    packingFactorPerM: 110,
    floodingFraction: 0.7,
  });

  assert.equal(res.isFeasible, true);
  assert.ok(Math.abs(res.removalEfficiency - 0.98) < 1e-9);
  assert.ok(res.absorptionFactorA > 1.4 && res.absorptionFactorA < 1.6);
  // N_OG for 98% removal at A ~ 1.47 is ~ 8–12 => Z ~ 5–8 m
  assert.ok(res.numberOfTransferUnitsNOG > 7 && res.numberOfTransferUnitsNOG < 14);
  assert.ok(res.packedBedHeightM > 4.5 && res.packedBedHeightM < 9.5);
  // Column diameter for 2.4 m^3/s air at ~1.5–2.5 m/s superficial velocity ~ 1.0–1.7 m
  assert.ok(res.superficialGasVelocityMPerS > 1.0 && res.superficialGasVelocityMPerS < 3.0);
  assert.ok(res.columnDiameterM > 0.9 && res.columnDiameterM < 1.9);
  assert.ok(res.estimatedPressureDropPa > 1000 && res.estimatedPressureDropPa < 5000);
});

test('Eckert flooding capacity parameter decreases monotonically with higher liquid-to-gas ratio', () => {
  const yLowL = computeEckertFloodingCapacity(0.05);
  const yMidL = computeEckertFloodingCapacity(0.2);
  const yHighL = computeEckertFloodingCapacity(1.0);
  assert.ok(yLowL > yMidL && yMidL > yHighL);
});
