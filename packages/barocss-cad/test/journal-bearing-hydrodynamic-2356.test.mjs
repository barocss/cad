import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  ISO_VG_LUBRICANT_OILS,
  evaluateOilDynamicViscosityPaSec,
  analyzeJournalBearingHydrodynamic,
} from '../dist/index.js';

describe('Wave 17 Item 1 (#2356) — Hydrodynamic Journal Bearing Lubrication & Sommerfeld Analyzer', () => {
  it('evaluates ASTM D341 Walther oil viscosity curve and exact Raimondi-Boyd Sommerfeld hydrodynamic metrics', () => {
    // 1. Walther oil viscosity exactly recovers catalog 40 C and 100 C cSt values
    const oil46 = ISO_VG_LUBRICANT_OILS['ISO-VG-46'];
    const mu40 = evaluateOilDynamicViscosityPaSec('ISO-VG-46', 40);
    const mu100 = evaluateOilDynamicViscosityPaSec('ISO-VG-46', 100);
    const rho40 = oil46.densityKgPerM3 - 0.65 * (40 - 15);
    const rho100 = oil46.densityKgPerM3 - 0.65 * (100 - 15);
    assert.ok(Math.abs(mu40 - rho40 * 46e-6) / mu40 < 1e-6);
    assert.ok(Math.abs(mu100 - rho100 * 6.8e-6) / mu100 < 1e-6);
    assert.ok(mu40 > mu100 * 6);

    // 2. Classic turbine journal bearing: d = 60 mm, l = 60 mm (l/d = 1), c = 0.045 mm, W = 5000 N, 1800 RPM, ISO VG 32 @ 60 C
    const res = analyzeJournalBearingHydrodynamic({
      oil: 'ISO-VG-32',
      journalDiameterMM: 60,
      bearingLengthMM: 60,
      radialClearanceMM: 0.045,
      radialLoadN: 5000,
      shaftSpeedRPM: 1800,
      meanFilmTempC: 60,
      compositeRoughnessRaUM: 0.8,
    });
    const expectedP = 5000 / (60 * 60);
    const expectedS = ((30 / 0.045) ** 2) * ((res.dynamicViscosityPaSec * 30) / (expectedP * 1e6));
    assert.ok(Math.abs(res.unitBearingPressureMPa - expectedP) < 1e-12);
    assert.ok(Math.abs(res.sommerfeldNumber - expectedS) < 1e-12);
    assert.ok(res.minFilmThicknessUM > 10 && res.minFilmThicknessUM < 45);
    assert.equal(res.lubricationRegime, 'full-hydrodynamic');
    assert.ok(res.frictionPowerLossW > 20 && res.frictionPowerLossW < 500);
    assert.ok(res.totalOilFlowLpm > res.sideLeakageFlowLpm && res.sideLeakageFlowLpm > 0);
    assert.ok(res.peakFilmPressureMPa > res.unitBearingPressureMPa * 1.5);
    assert.ok(res.oilTemperatureRiseC > 1 && res.oilTemperatureRiseC < 40);
  });

  it('captures Stribeck film collapse under heavy low-speed load and higher leakage for shorter l/d bearings', () => {
    // Heavy slow load with thin oil -> low Sommerfeld number -> boundary/mixed lubrication risk
    const heavySlow = analyzeJournalBearingHydrodynamic({
      oil: 'ISO-VG-10',
      journalDiameterMM: 50,
      bearingLengthMM: 25, // l/d = 0.5
      radialClearanceMM: 0.04,
      radialLoadN: 18000,
      shaftSpeedRPM: 300,
      meanFilmTempC: 85,
      compositeRoughnessRaUM: 1.2,
    });
    assert.ok(heavySlow.lubricationRegime !== 'full-hydrodynamic');
    assert.ok(heavySlow.eccentricityRatio > 0.85);

    // Shorter bearing (l/d = 0.5) has thinner film & higher side leakage fraction than l/d = 1.0 at same unit pressure
    const longB = analyzeJournalBearingHydrodynamic({
      oil: 'ISO-VG-46',
      journalDiameterMM: 60,
      bearingLengthMM: 60,
      radialClearanceMM: 0.05,
      radialLoadN: 6000,
      shaftSpeedRPM: 1500,
    });
    const shortB = analyzeJournalBearingHydrodynamic({
      oil: 'ISO-VG-46',
      journalDiameterMM: 60,
      bearingLengthMM: 30,
      radialClearanceMM: 0.05,
      radialLoadN: 3000, // same unit pressure P = 1.67 MPa, same Sommerfeld S!
      shaftSpeedRPM: 1500,
    });
    assert.ok(Math.abs(longB.sommerfeldNumber - shortB.sommerfeldNumber) < 1e-12);
    assert.ok(shortB.minFilmThicknessUM < longB.minFilmThicknessUM);
    assert.ok(shortB.sideLeakageFlowLpm / shortB.totalOilFlowLpm > longB.sideLeakageFlowLpm / longB.totalOilFlowLpm);
  });
});
