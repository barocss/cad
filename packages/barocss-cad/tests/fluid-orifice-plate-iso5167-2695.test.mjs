import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeReaderHarrisGallagherC,
  analyzeOrificePlateIso5167,
} from '../dist/index.js';

test('Reader-Harris/Gallagher discharge coefficient matches ISO 5167-2 benchmark (~0.605) for beta=0.6, Re=1e6', () => {
  const cCorner = computeReaderHarrisGallagherC(0.6, 1e6, 200, 'corner');
  const cFlange = computeReaderHarrisGallagherC(0.6, 1e6, 200, 'flange');
  const cD2 = computeReaderHarrisGallagherC(0.6, 1e6, 200, 'd_and_d2');
  for (const c of [cCorner, cFlange, cD2]) {
    assert.ok(c > 0.60 && c < 0.615, `C=${c}`);
  }
});

test('ISO 5167-2 liquid water and compressible natural-gas orifice meters verify convergence, expansibility & permanent loss', () => {
  const water = analyzeOrificePlateIso5167({
    pipeInnerDiameterMm: 200,
    orificeBoreDiameterMm: 120,
    tappingType: 'flange',
    differentialPressureKpa: 45,
    upstreamPressureKpa: 500,
    fluidDensityKgPerM3: 998,
    dynamicViscosityPaS: 1.0e-3,
    fluidPhase: 'liquid',
  });

  assert.equal(water.betaRatio, 0.6);
  assert.equal(water.expansibilityFactorEpsilon, 1.0);
  assert.equal(water.withinIso5167Bounds, true);
  assert.ok(water.dischargeCoeffC > 0.60 && water.dischargeCoeffC < 0.615);
  assert.ok(water.massFlowRateKgPerS > 65 && water.massFlowRateKgPerS < 75);
  // Permanent pressure loss for beta=0.6 is classically ~62-64% of Delta_p
  assert.ok(water.permanentLossFraction > 0.6 && water.permanentLossFraction < 0.66);
  assert.ok(Math.abs(water.orificeVelocityMPerS / water.pipeVelocityMPerS - 1 / (0.6 * 0.6)) < 1e-9);

  // Compressible air/gas orifice meter has epsilon < 1.0
  const gas = analyzeOrificePlateIso5167({
    pipeInnerDiameterMm: 150,
    orificeBoreDiameterMm: 90,
    tappingType: 'd_and_d2',
    differentialPressureKpa: 25,
    upstreamPressureKpa: 800,
    fluidDensityKgPerM3: 9.5,
    dynamicViscosityPaS: 1.8e-5,
    fluidPhase: 'gas',
    isentropicExponentKappa: 1.4,
  });
  assert.ok(gas.expansibilityFactorEpsilon > 0.985 && gas.expansibilityFactorEpsilon < 1.0);
  assert.equal(gas.withinIso5167Bounds, true);
});
