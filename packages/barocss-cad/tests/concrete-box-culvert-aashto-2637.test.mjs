import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeCulvertOutletHeadLossM,
  analyzeConcreteBoxCulvertHds5,
} from '../dist/index.js';

test('FHWA HDS-5 outlet-control barrel head loss scales quadratically with discharge', () => {
  const hl1 = computeCulvertOutletHeadLossM({
    dischargePerBarrelM3PerS: 6,
    barrelSpanM: 2.0,
    barrelRiseM: 1.5,
    culvertLengthM: 30,
    manningN: 0.012,
    entranceLossKe: 0.5,
  });
  const hl2 = computeCulvertOutletHeadLossM({
    dischargePerBarrelM3PerS: 12,
    barrelSpanM: 2.0,
    barrelRiseM: 1.5,
    culvertLengthM: 30,
    manningN: 0.012,
    entranceLossKe: 0.5,
  });
  assert.ok(Math.abs(hl2 / hl1 - 4.0) < 1e-9);
  assert.ok(hl1 > 0.3 && hl1 < 0.6);
});

test('Highway concrete box culvert distinguishes steep inlet control vs flat submerged outlet control', () => {
  // Steep short 2.0m x 1.5m concrete box culvert (S0 = 2%, low tailwater 0.6 m, Q = 7.5 m^3/s) -> inlet control
  const steepCulvert = analyzeConcreteBoxCulvertHds5({
    designDischargeM3PerS: 7.5,
    barrelCount: 1,
    barrelSpanM: 2.0,
    barrelRiseM: 1.5,
    culvertLengthM: 25,
    barrelSlope: 0.02,
    tailwaterDepthM: 0.6,
  });
  assert.equal(steepCulvert.governingRegime, 'inlet-control');
  assert.ok(steepCulvert.hwToDRatio > 0.8 && steepCulvert.hwToDRatio <= 1.25);
  assert.ok(steepCulvert.outletVelocityMPerS > 2.0);

  // Long flat culvert with high tailwater (S0 = 0.001, L = 80 m, TW = 1.8 m) -> outlet control!
  const flatSubmerged = analyzeConcreteBoxCulvertHds5({
    designDischargeM3PerS: 7.5,
    barrelCount: 1,
    barrelSpanM: 2.0,
    barrelRiseM: 1.5,
    culvertLengthM: 80,
    barrelSlope: 0.001,
    tailwaterDepthM: 1.8,
  });
  assert.equal(flatSubmerged.governingRegime, 'outlet-control');
  assert.ok(flatSubmerged.outletControlHeadwaterM > 2.2);
  assert.equal(flatSubmerged.passesHeadwaterLimit, false);
});
