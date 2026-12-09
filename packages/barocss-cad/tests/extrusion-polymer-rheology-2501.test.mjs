import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeTemperatureShiftedK,
  analyzePolymerExtrusionDie,
} from '../dist/index.js';

const HDPE_MELT = {
  name: 'HDPE Extrusion Grade',
  consistencyIndexKPaSn: 18000,
  powerLawIndexN: 0.45,
  referenceTempC: 190,
  activationEnergyJPerMol: 32000,
  meltDensityKgPerM3: 760,
  specificHeatJPerKgK: 2300,
  criticalShearStressPa: 1.4e5,
};

test('Newtonian limit (n = 1) matches exact Hagen-Poiseuille capillary and slit pressure drop', () => {
  const newtonian = {
    consistencyIndexKPaSn: 500, // 500 Pa*s constant viscosity
    powerLawIndexN: 1.0,
    referenceTempC: 200,
    meltDensityKgPerM3: 1000,
    specificHeatJPerKgK: 2000,
  };

  // Capillary: D = 4 mm (R = 2 mm), L = 40 mm, Q = 2 cm^3/s
  const cap = analyzePolymerExtrusionDie({
    geometry: { kind: 'capillary', diameterMM: 4, landLengthMM: 40 },
    material: newtonian,
    meltTempC: 200,
    volumetricFlowCm3PerS: 2.0,
  });
  assert.equal(cap.rabinowitschFactor, 1.0);
  // Hagen-Poiseuille: dP = 8 * mu * L * Q / (pi * R^4)
  const expectedCapMPa = ((8 * 500 * 0.04 * 2e-6) / (Math.PI * Math.pow(0.002, 4))) * 1e-6;
  assert.ok(Math.abs(cap.landPressureDropMPa - expectedCapMPa) < 1e-9);

  // Slit: W = 100 mm, H = 2 mm, L = 30 mm, Q = 10 cm^3/s -> dP = 12 * mu * L * Q / (W * H^3)
  const slit = analyzePolymerExtrusionDie({
    geometry: { kind: 'slit', widthMM: 100, gapHeightMM: 2, landLengthMM: 30 },
    material: newtonian,
    meltTempC: 200,
    volumetricFlowCm3PerS: 10.0,
  });
  assert.equal(slit.rabinowitschFactor, 1.0);
  const expectedSlitMPa = ((12 * 500 * 0.03 * 10e-6) / (0.1 * Math.pow(0.002, 3))) * 1e-6;
  assert.ok(Math.abs(slit.landPressureDropMPa - expectedSlitMPa) < 1e-9);
});

test('Shear-thinning HDPE annular pipe die shows Arrhenius viscosity drop, Rabinowitsch > 1, and sharkskin check', () => {
  // Raising temperature from 190 C to 220 C reduces K(T)
  const k190 = computeTemperatureShiftedK(HDPE_MELT, 190);
  const k220 = computeTemperatureShiftedK(HDPE_MELT, 220);
  assert.equal(k190, 18000);
  assert.ok(k220 < k190 * 0.75);

  const pipeDie = analyzePolymerExtrusionDie({
    geometry: {
      kind: 'annular',
      outerDiameterMM: 50,
      innerDiameterMM: 42,
      landLengthMM: 80,
    },
    material: HDPE_MELT,
    meltTempC: 200,
    volumetricFlowCm3PerS: 60,
    bagleyEntranceCorrection: 2.0,
  });

  // For n = 0.45 in slit/annular flow, Rabinowitsch factor = (2*0.45 + 1)/(3*0.45) = 1.9 / 1.35 = 1.4074
  assert.ok(Math.abs(pipeDie.rabinowitschFactor - (2 * 0.45 + 1) / (3 * 0.45)) < 1e-9);
  assert.ok(pipeDie.totalPressureDropMPa > pipeDie.landPressureDropMPa);
  assert.ok(pipeDie.adiabaticTempRiseC > 2 && pipeDie.adiabaticTempRiseC < 30);
  assert.ok(pipeDie.hydraulicPowerW > 100);

  // Pushing high throughput triggers melt fracture / sharkskin risk
  const fastDie = analyzePolymerExtrusionDie({
    geometry: { kind: 'capillary', diameterMM: 3, landLengthMM: 30 },
    material: HDPE_MELT,
    meltTempC: 190,
    volumetricFlowCm3PerS: 20,
  });
  assert.equal(fastDie.sharkskinRisk, true);
  assert.ok(fastDie.shearStressRatioToCritical !== null && fastDie.shearStressRatioToCritical > 1.0);
});
