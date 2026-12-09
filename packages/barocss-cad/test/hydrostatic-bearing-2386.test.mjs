import test from 'node:test';
import assert from 'node:assert/strict';

import { analyzeHydrostaticThrustBearing } from '../dist/index.js';

test('Wave 22 Item 4 (#2386) — Hydrostatic Externally Pressurized Thrust Pad Bearing', async (t) => {
  await t.test('sizes capillary-compensated circular thrust pad load, flow, stiffness, power, and capillary bore', () => {
    const cap = analyzeHydrostaticThrustBearing({
      outerRadiusM: 0.08,
      recessRadiusM: 0.04, // Ro/Ri = 2
      filmThicknessM: 35e-6, // 35 um film
      supplyPressurePa: 4e6, // 40 bar supply
      pressureRatioBeta: 0.5, // optimum for capillary -> Pr = 20 bar
      viscosityPaS: 0.03,
      speedRpm: 1200,
      compensator: 'capillary',
    });

    // A_eff = pi*(0.0064 - 0.0016)/(2*ln(2)) = 0.010878 m^2 => W = 2e6 * 0.010878 = 21,755 N
    assert.ok(Math.abs(cap.loadCapacityN - 21_755) < 25);
    // Stiffness k = 3*W*(1-0.5)/h = 1.5 * 21755 / 35e-6 = 932.4 N/um
    assert.ok(Math.abs(cap.filmStiffnessNPerUm - 932.4) < 2.0);
    // Exact radial Poiseuille flow Q = pi*(35e-6)^3*2e6 / (6*0.03*ln(2)) = 2.159e-6 m^3/s = 0.1296 L/min
    assert.ok(Math.abs(cap.oilFlowRateLpm - 0.1296) < 0.002);
    // Exact Hagen-Poiseuille capillary bore for L/d = 50: d_c ~= 0.404 mm
    assert.ok(cap.requiredCapillaryDiameterMm !== null && Math.abs(cap.requiredCapillaryDiameterMm - 0.404) < 0.01);
    assert.equal(cap.requiredOrificeDiameterMm, null);
    assert.ok(cap.oilTempRiseC > 1 && cap.oilTempRiseC < 300);
  });

  await t.test('verifies orifice compensator delivers higher peak stiffness than capillary at equal supply pressure', () => {
    const capOpt = analyzeHydrostaticThrustBearing({
      outerRadiusM: 0.08,
      recessRadiusM: 0.04,
      filmThicknessM: 35e-6,
      supplyPressurePa: 4e6,
      pressureRatioBeta: 0.5,
      viscosityPaS: 0.03,
      compensator: 'capillary',
    });
    const oriOpt = analyzeHydrostaticThrustBearing({
      outerRadiusM: 0.08,
      recessRadiusM: 0.04,
      filmThicknessM: 35e-6,
      supplyPressurePa: 4e6,
      pressureRatioBeta: 2 / 3,
      viscosityPaS: 0.03,
      compensator: 'orifice',
    });
    const constFlow = analyzeHydrostaticThrustBearing({
      outerRadiusM: 0.08,
      recessRadiusM: 0.04,
      filmThicknessM: 35e-6,
      supplyPressurePa: 4e6,
      pressureRatioBeta: 0.5,
      viscosityPaS: 0.03,
      compensator: 'constant-flow',
    });

    // Analytical ratio: orifice at beta=2/3 has k proportional to beta*2*(1-beta)/(2-beta) = (2/3)*(2/3)/(4/3) = 1/3 = 0.3333
    // capillary at beta=0.5 has k proportional to beta*(1-beta) = 0.25 => orifice is 4/3 = 1.333x stiffer!
    assert.ok(Math.abs(oriOpt.filmStiffnessNPerM / capOpt.filmStiffnessNPerM - 4 / 3) < 1e-9);
    assert.ok(constFlow.filmStiffnessNPerM > oriOpt.filmStiffnessNPerM);
    assert.ok(oriOpt.requiredOrificeDiameterMm !== null && oriOpt.requiredOrificeDiameterMm > 0.3 && oriOpt.requiredOrificeDiameterMm < 3.0);
  });
});
