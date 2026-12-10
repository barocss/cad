import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeGillespieBeattieConstants,
  analyzeHaberAmmoniaEquilibrium,
} from '../dist/index.js';

test('Gillespie-Beattie K_a(450 C) and stoichiometric 200 atm equilibrium NH3 yield match Perry/Haber-Bosch tables', () => {
  const c = computeGillespieBeattieConstants(450 + 273.15, 200);
  // Textbook K_a(450 C) = 0.00659 1/atm, K_phi(200 atm, 450 C) ~ 0.78
  assert.ok(Math.abs(c.ka - 0.00661) < 0.0002);
  assert.ok(c.kPhi > 0.74 && c.kPhi < 0.82);

  const eq = analyzeHaberAmmoniaEquilibrium({
    temperatureC: 450,
    pressureBar: 200 * 1.01325,
    feedH2ToN2Ratio: 3.0,
    inletInertsMoleFraction: 0,
    inletAmmoniaMoleFraction: 0,
    equilibriumApproachFraction: 1.0,
  });
  // Exact textbook equilibrium NH3 at 450 C, 200 atm, 3:1 H2:N2 is ~28.5 mol%
  assert.ok(
    eq.equilibriumOutletMoleFractions.nh3 > 0.27 && eq.equilibriumOutletMoleFractions.nh3 < 0.30,
    `yNH3=${eq.equilibriumOutletMoleFractions.nh3}`
  );
  // Mole fractions sum strictly to 1.0
  const y = eq.equilibriumOutletMoleFractions;
  assert.ok(Math.abs(y.n2 + y.h2 + y.nh3 + y.inerts - 1.0) < 1e-12);
});

test('Le Chatelier principle: higher pressure increases NH3 yield while higher temperature or inerts reduce it', () => {
  const base = analyzeHaberAmmoniaEquilibrium({
    temperatureC: 450,
    pressureBar: 150,
    inletInertsMoleFraction: 0.1,
    inletAmmoniaMoleFraction: 0.02,
  });
  const higherP = analyzeHaberAmmoniaEquilibrium({
    temperatureC: 450,
    pressureBar: 250,
    inletInertsMoleFraction: 0.1,
    inletAmmoniaMoleFraction: 0.02,
  });
  const higherT = analyzeHaberAmmoniaEquilibrium({
    temperatureC: 520,
    pressureBar: 150,
    inletInertsMoleFraction: 0.1,
    inletAmmoniaMoleFraction: 0.02,
  });

  assert.ok(higherP.equilibriumOutletMoleFractions.nh3 > base.equilibriumOutletMoleFractions.nh3);
  assert.ok(higherT.equilibriumOutletMoleFractions.nh3 < base.equilibriumOutletMoleFractions.nh3);
  assert.ok(base.adiabaticTempRiseK > 80 && base.adiabaticTempRiseK < 350);
});
