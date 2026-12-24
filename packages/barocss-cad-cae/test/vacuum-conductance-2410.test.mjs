import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeVacuumTubeConductance,
  analyzeVacuumChamberPumpdown,
} from '../src/index.ts';

test('Wave 26 Item 3 (#2410) — Vacuum Chamber Conductance & Pump-Down Analyzer', async (t) => {
  await t.test('classifies molecular vs viscous regimes and reproduces textbook 121*D^3/L air molecular conductance', () => {
    // High-vacuum DN100 (D=0.1 m), L=1.0 m long tube at 1e-4 Pa air (20 C)
    const mol = analyzeVacuumTubeConductance({
      diameterM: 0.1,
      lengthM: 1.0,
      averagePressurePa: 1e-4,
    });
    assert.equal(mol.flowRegime, 'molecular');
    assert.ok(mol.knudsenNumber > 500);
    // Thin aperture C_a = 11.6 L/(s*cm^2) * (pi*5^2 cm^2) ~= 911 L/s
    assert.ok(mol.apertureConductanceLs > 880 && mol.apertureConductanceLs < 940);
    // Finite tube D=0.1, L=1.0: Clausing = 1/(1 + 7.5) = 1/8.5 => C_mol ~= 107 L/s
    assert.ok(mol.molecularConductanceLs > 100 && mol.molecularConductanceLs < 115);

    // Roughing atmospheric line at 10,000 Pa => viscous laminar Poiseuille
    const visc = analyzeVacuumTubeConductance({
      diameterM: 0.05,
      lengthM: 2.0,
      averagePressurePa: 10_000,
    });
    assert.equal(visc.flowRegime, 'viscous');
    assert.ok(visc.knudsenNumber < 0.01);
    assert.ok(visc.totalConductanceLs > visc.molecularConductanceLs * 10);
  });

  await t.test('computes conductance-limited pumping speed, outgassing base pressure, and pump-down time', () => {
    // 200 L chamber, 2.5 m^2 stainless wall (outgassing 1e-6 Pa*m^3/(s*m^2)), 500 L/s turbo through 500 L/s valve
    const pd = analyzeVacuumChamberPumpdown({
      chamberVolumeL: 200,
      chamberSurfaceAreaM2: 2.5,
      specificOutgassingPaM3sM2: 1e-6,
      pumpSpeedLs: 500,
      manifoldConductanceLs: 500, // S_eff = 250 L/s = 0.25 m^3/s
      initialPressurePa: 10,
      targetPressurePa: 1e-4,
    });

    assert.ok(Math.abs(pd.effectivePumpSpeedLs - 250) < 1e-9);
    assert.ok(Math.abs(pd.conductanceUtilizationFraction - 0.5) < 1e-9);
    // P_ult = 2.5e-6 / 0.25 = 1e-5 Pa
    assert.ok(Math.abs(pd.ultimatePressurePa - 1e-5) < 1e-10);
    assert.equal(pd.targetReachable, true);
    // t = (200/250) * ln((10 - 1e-5)/(1e-4 - 1e-5)) = 0.8 * ln(111111) = 9.29 s
    assert.ok(pd.pumpdownTimeS !== null && Math.abs(pd.pumpdownTimeS - 9.29) < 0.1);

    // Asking for 1e-6 Pa (< P_ult = 1e-5 Pa) is unreachable
    const unreachable = analyzeVacuumChamberPumpdown({
      chamberVolumeL: 200,
      chamberSurfaceAreaM2: 2.5,
      specificOutgassingPaM3sM2: 1e-6,
      pumpSpeedLs: 500,
      manifoldConductanceLs: 500,
      initialPressurePa: 10,
      targetPressurePa: 1e-6,
    });
    assert.equal(unreachable.targetReachable, false);
    assert.equal(unreachable.pumpdownTimeS, null);
  });

  await t.test('converges to exact aperture conductance at UHV L=0 and bounds ultra-thin orifice L->0+ without 1/L divergence (#5283)', () => {
    const uhvOrifice = analyzeVacuumTubeConductance({
      diameterM: 0.05,
      lengthM: 0,
      averagePressurePa: 1e-5,
      tempC: 20,
    });
    assert.equal(uhvOrifice.flowRegime, 'molecular');
    assert.ok(uhvOrifice.knudsenNumber > 1e4);
    assert.ok(
      Math.abs(uhvOrifice.totalConductanceLs - uhvOrifice.apertureConductanceLs) / uhvOrifice.apertureConductanceLs < 1e-3,
      `UHV L=0 conductance must converge to aperture conductance ${uhvOrifice.apertureConductanceLs.toFixed(2)} L/s, got ${uhvOrifice.totalConductanceLs.toFixed(2)} L/s`,
    );
    assert.ok(uhvOrifice.viscousConductanceLs < 0.1, `UHV viscous term must vanish, got ${uhvOrifice.viscousConductanceLs}`);

    for (const L of [0, 1e-11, 1e-8, 1e-5]) {
      const thin = analyzeVacuumTubeConductance({
        diameterM: 0.05,
        lengthM: L,
        averagePressurePa: 100,
        tempC: 20,
      });
      const chokedCeiling = 2 * thin.apertureConductanceLs;
      assert.ok(
        Number.isFinite(thin.totalConductanceLs) && thin.totalConductanceLs <= chokedCeiling + 1e-9,
        `L=${L}: totalConductanceLs=${thin.totalConductanceLs} must not exceed choked ceiling ${chokedCeiling}`,
      );
      assert.ok(
        thin.viscousConductanceLs <= chokedCeiling + 1e-9,
        `L=${L}: viscousConductanceLs=${thin.viscousConductanceLs} must not exceed choked ceiling ${chokedCeiling}`,
      );
    }

    assert.throws(
      () => analyzeVacuumTubeConductance({ diameterM: Number.NaN, lengthM: 0.1, averagePressurePa: 1 }),
      RangeError,
    );
  });
});
