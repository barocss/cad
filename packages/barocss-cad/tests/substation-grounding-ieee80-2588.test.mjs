import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeIeee80SurfaceFactorCs,
  computeSverakGridResistance,
  analyzeSubstationGroundingGrid,
} from '../dist/index.js';

test('IEEE Std 80 crushed-rock surface factor Cs and Sverak grid resistance formulas', () => {
  // IEEE 80 Annex B example: rho = 400, rho_s = 2500, h_s = 0.102 m
  // Cs = 1 - 0.09*(1 - 400/2500)/(2*0.102 + 0.09) = 1 - 0.0756 / 0.294 = 0.7429
  const cs = computeIeee80SurfaceFactorCs(400, 2500, 0.102);
  assert.ok(Math.abs(cs - 0.7429) < 0.005);

  // Sverak resistance for 70x70 m grid (A=4900 m^2), L_T = 1540 m, h = 0.5 m, rho = 400 Ohm*m
  const rg = computeSverakGridResistance(400, 4900, 1540, 0.5);
  assert.ok(rg > 2.4 && rg < 2.9);
});

test('HV substation grounding grid passes touch & step safety with perimeter rods and crushed rock', () => {
  // 60 m x 60 m substation grid, D = 6 m spacing, 20 perimeter 3 m rods, rho = 120 Ohm*m, I_G = 5000 A (after split factor)
  const res = analyzeSubstationGroundingGrid({
    gridLengthXM: 60,
    gridWidthYM: 60,
    conductorSpacingDM: 6,
    burialDepthHM: 0.5,
    groundRodCount: 20,
    groundRodLengthM: 3.0,
    soilResistivityOhmM: 120,
    surfaceLayerResistivityOhmM: 3000,
    surfaceLayerThicknessM: 0.12,
    maxGridFaultCurrentA: 5000,
    faultDurationS: 0.5,
    bodyWeightBasis: '70kg',
  });

  assert.equal(res.gridAreaM2, 3600);
  assert.ok(res.sverakGridResistanceOhm > 0.7 && res.sverakGridResistanceOhm < 1.2);
  assert.ok(res.tolerableStepVoltageV > res.tolerableTouchVoltageV * 2);
  assert.equal(res.passesTouchVoltageCheck, true);
  assert.equal(res.passesStepVoltageCheck, true);
  assert.equal(res.passesAllSafetyChecks, true);

  // Severe fault current (35 kA) without sufficient mesh density fails touch voltage check
  const failRes = analyzeSubstationGroundingGrid({
    gridLengthXM: 40,
    gridWidthYM: 40,
    conductorSpacingDM: 10,
    soilResistivityOhmM: 350,
    surfaceLayerResistivityOhmM: 1000,
    surfaceLayerThicknessM: 0.05,
    maxGridFaultCurrentA: 35000,
    faultDurationS: 0.5,
    bodyWeightBasis: '50kg',
  });
  assert.equal(failRes.passesTouchVoltageCheck, false);
  assert.equal(failRes.passesAllSafetyChecks, false);
});
