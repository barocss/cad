import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeFootingSoilPressuresKPa,
  analyzeConcreteSpreadFootingAci318,
} from '../dist/index.js';

test('Eccentric spread footing bearing pressure transitions cleanly from middle-third kern to triangular contact', () => {
  // 3.0 m x 3.0 m footing, P = 900 kN:
  // At e = 0.5 m (exact middle-third edge L/6 = 0.5 m): q_min = 0, q_max = 2 * P / (B*L) = 200 kPa
  const kernEdge = computeFootingSoilPressuresKPa({
    lengthM: 3.0,
    widthM: 3.0,
    axialLoadKN: 900,
    momentKNm: 450,
  });
  assert.equal(kernEdge.withinMiddleThirdKern, true);
  assert.ok(Math.abs(kernEdge.maxPressureKPa - 200) < 1e-9);
  assert.ok(Math.abs(kernEdge.minPressureKPa) < 1e-9);

  // Outside kern (e = 0.75 m > 0.5 m): contact length = 3*(1.5 - 0.75) = 2.25 m -> q_max = 2*900/(3*2.25) = 266.67 kPa
  const uplifted = computeFootingSoilPressuresKPa({
    lengthM: 3.0,
    widthM: 3.0,
    axialLoadKN: 900,
    momentKNm: 675,
  });
  assert.equal(uplifted.withinMiddleThirdKern, false);
  assert.ok(Math.abs(uplifted.maxPressureKPa - 266.6667) < 0.01);
});

test('ACI 318-19 3.0m x 3.0m isolated column spread footing verifies bearing, one-way, punching & flexure', () => {
  // 3.0 m x 3.0 m x 600 mm thick footing (d = 510 mm), 450x450 mm column, f'c = 28 MPa, fy = 420 MPa
  // q_all = 200 kPa, Ps = 1100 kN, Ms = 120 kN*m, Pu = 1550 kN, Mu = 170 kN*m
  const res = analyzeConcreteSpreadFootingAci318({
    footingLengthM: 3.0,
    footingWidthM: 3.0,
    footingThicknessMm: 600,
    effectiveDepthMm: 510,
    columnLengthMm: 450,
    columnWidthMm: 450,
    concreteFcMPa: 28,
    rebarFyMPa: 420,
    allowableSoilBearingKPa: 200,
    serviceAxialLoadKN: 1100,
    serviceMomentKNm: 120,
    factoredAxialLoadKN: 1550,
    factoredMomentKNm: 170,
  });

  assert.equal(res.passesAci318Checks, true);
  assert.equal(res.serviceSoilPressures.withinMiddleThirdKern, true);
  assert.ok(res.bearingUtilization > 0.6 && res.bearingUtilization < 0.9);
  assert.ok(res.punchingShearUtilization > 0.3 && res.punchingShearUtilization < 0.9);
  assert.ok(res.oneWayShearUtilization > 0.2 && res.oneWayShearUtilization < 0.8);
  assert.ok(res.requiredFlexuralSteelMm2 >= res.minShrinkageSteelMm2);
  // Size-effect factor at d = 510 mm: sqrt(2 / (1 + 2.04)) = 0.811 < 1.0
  assert.ok(Math.abs(res.sizeEffectFactorLambdaS - Math.sqrt(2 / 3.04)) < 1e-6);
});
