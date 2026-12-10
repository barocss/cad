import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeRuthCakeResistance,
  analyzePlateAndFrameFilterPress,
} from '../dist/index.js';

test('Compressible Ruth cake resistance scales as (DeltaP / 1 bar)^s', () => {
  const alpha1 = computeRuthCakeResistance({
    referenceAlphaMPerKg: 4e10,
    pressureBar: 1,
    compressibilityExponent: 0.3,
  });
  const alpha8 = computeRuthCakeResistance({
    referenceAlphaMPerKg: 4e10,
    pressureBar: 8,
    compressibilityExponent: 0.3,
  });
  assert.equal(alpha1, 4e10);
  assert.ok(Math.abs(alpha8 / alpha1 - Math.pow(8, 0.3)) < 1e-12);
});

test('Batch plate-and-frame filter press achieves exact calculus maximum cycle throughput at V_opt', () => {
  // 40 m^2 filter press at 6 bar, c_s = 35 kg/m^3, alpha0 = 6e10 m/kg (s=0.2), downtime = 30 min
  const base = analyzePlateAndFrameFilterPress({
    filterAreaM2: 40,
    filtrationPressureBar: 6,
    batchFiltrateVolumeM3: 15,
    cakeSolidsPerFiltrateKgM3: 35,
    referenceSpecificCakeResistanceMPerKg: 6e10,
    compressibilityExponent: 0.2,
    mediumResistancePerM: 2e10,
    cakeBulkDensityKgM3: 900,
    downtimeMin: 30,
  });

  // Plugging V_opt back in should yield higher average cycle throughput than both V_opt*0.6 and V_opt*1.6
  const atOpt = analyzePlateAndFrameFilterPress({
    filterAreaM2: 40,
    filtrationPressureBar: 6,
    batchFiltrateVolumeM3: base.optimalBatchVolumeM3,
    cakeSolidsPerFiltrateKgM3: 35,
    referenceSpecificCakeResistanceMPerKg: 6e10,
    compressibilityExponent: 0.2,
    mediumResistancePerM: 2e10,
    cakeBulkDensityKgM3: 900,
    downtimeMin: 30,
  });
  const tooSmall = analyzePlateAndFrameFilterPress({
    filterAreaM2: 40,
    filtrationPressureBar: 6,
    batchFiltrateVolumeM3: base.optimalBatchVolumeM3 * 0.6,
    cakeSolidsPerFiltrateKgM3: 35,
    referenceSpecificCakeResistanceMPerKg: 6e10,
    compressibilityExponent: 0.2,
    mediumResistancePerM: 2e10,
    cakeBulkDensityKgM3: 900,
    downtimeMin: 30,
  });
  const tooLarge = analyzePlateAndFrameFilterPress({
    filterAreaM2: 40,
    filtrationPressureBar: 6,
    batchFiltrateVolumeM3: base.optimalBatchVolumeM3 * 1.6,
    cakeSolidsPerFiltrateKgM3: 35,
    referenceSpecificCakeResistanceMPerKg: 6e10,
    compressibilityExponent: 0.2,
    mediumResistancePerM: 2e10,
    cakeBulkDensityKgM3: 900,
    downtimeMin: 30,
  });

  assert.ok(Math.abs(atOpt.averageCycleThroughputM3PerH - base.maxCycleThroughputM3PerH) < 1e-9);
  assert.ok(atOpt.averageCycleThroughputM3PerH > tooSmall.averageCycleThroughputM3PerH);
  assert.ok(atOpt.averageCycleThroughputM3PerH > tooLarge.averageCycleThroughputM3PerH);
  assert.ok(base.requiredChamberWidthMm > 10 && base.requiredChamberWidthMm < 80);
});
