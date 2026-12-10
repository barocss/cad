import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeBuriedTwinPipeResistances,
  analyzeDistrictHeatingPipeLoss,
} from '../dist/index.js';

test('EN 13941 buried twin-pipe resistances satisfy R_sym > R_anti and analytical log formulas', () => {
  const r = computeBuriedTwinPipeResistances({
    carrierOuterDiameterMm: 114.3,
    casingOuterDiameterMm: 225,
    burialDepthM: 0.8,
    pipeSeparationM: 0.4,
    insulationConductivityWPerMK: 0.026,
    soilConductivityWPerMK: 1.5,
  });

  // R_i = ln(225 / 114.3) / (2 * pi * 0.026) = 4.147 m*K/W
  assert.ok(Math.abs(r.insulationResistanceMKPerW - 4.147) < 0.01);
  assert.ok(r.mutualCouplingResistanceMKPerW > 0);
  assert.ok(r.symmetricalResistanceMKPerW > r.antisymmetricalResistanceMKPerW);
});

test('Buried DN100 pre-insulated district heating twin-pipe predicts realistic W/m loss & >95% efficiency', () => {
  // 1000 m DN100 Series-2 pre-insulated twin pipe (114.3/225 mm), 90/50 C supply/return, 8 C soil, 12 kg/s (~2 MW)
  const res = analyzeDistrictHeatingPipeLoss({
    carrierOuterDiameterMm: 114.3,
    casingOuterDiameterMm: 225,
    trenchLengthM: 1000,
    burialDepthM: 0.8,
    pipeSeparationM: 0.4,
    supplyTempC: 90,
    returnTempC: 50,
    groundTempC: 8,
    waterMassFlowKgPerS: 12.0,
  });

  // Supply loses more heat than return; total trench loss for Series-2 DN100 at 90/50 C is ~24-32 W/m
  assert.ok(res.supplyHeatLossWPerM > res.returnHeatLossWPerM);
  assert.ok(res.totalLinearHeatLossWPerM > 20 && res.totalLinearHeatLossWPerM < 36);
  // Exact total loss = 2 * (T_mean - T_g) / R_sym
  const exactTotalWPerM =
    (2 * (70 - 8)) / res.resistances.symmetricalResistanceMKPerW;
  assert.ok(Math.abs(res.totalLinearHeatLossWPerM - exactTotalWPerM) < 1e-9);
  // Over 1 km carrying ~2 MW, supply temp drop is < 0.5 K and thermal efficiency > 98%
  assert.ok(res.supplyTempDropK > 0.1 && res.supplyTempDropK < 0.6);
  assert.ok(res.transmissionEfficiency > 0.98);
});
