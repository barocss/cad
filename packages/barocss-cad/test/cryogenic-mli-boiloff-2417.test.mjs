import test from 'node:test';
import assert from 'node:assert/strict';

import { analyzeCryogenicMliTank } from '../dist/index.js';

test('Wave 27 Item 4 (#2417) — Cryogenic Tank MLI Heat Leak & Daily Boil-Off Rate', async (t) => {
  await t.test('evaluates a 5000 L liquid hydrogen (LH2) MLI vacuum-jacketed dewar under high vacuum', () => {
    const lh2 = analyzeCryogenicMliTank({
      cryogen: 'lh2',
      liquidVolumeLiters: 5000, // 354.25 kg LH2
      mliSurfaceAreaM2: 18,
      mliLayerCount: 50,
      layerDensityPerCm: 18,
      warmBoundaryTempK: 295,
      vacuumPressurePa: 1.33e-3, // 1e-5 Torr high vacuum
      installationDegradationFactor: 1.5,
      structuralSupportHeatLeakW: 4.0,
    });

    assert.ok(Math.abs(lh2.cryogenMassKg - 354.25) < 0.1);
    // High-vacuum 50-layer MLI ideal flux is sub-1 W/m^2 (~0.4..0.9 W/m^2)
    assert.ok(lh2.idealMliHeatFluxWm2 > 0.25 && lh2.idealMliHeatFluxWm2 < 1.2);
    assert.ok(lh2.totalHeatLeakW > 10 && lh2.totalHeatLeakW < 40);
    // Daily boil-off rate for well-insulated 5000 L LH2 tank ~ 0.6..2.0 %/day
    assert.ok(lh2.dailyBoilOffPercent > 0.4 && lh2.dailyBoilOffPercent < 2.2);
    assert.ok(lh2.fullEvaporationHoldDays > 45);
  });

  await t.test('shows dramatic residual-gas conduction heat-leak jump when vacuum degrades to 1e-2 Torr', () => {
    const goodVac = analyzeCryogenicMliTank({
      cryogen: 'ln2',
      liquidVolumeLiters: 1000,
      mliSurfaceAreaM2: 6,
      mliLayerCount: 40,
      vacuumPressurePa: 1.33e-3, // 1e-5 Torr
    });
    const softVac = analyzeCryogenicMliTank({
      cryogen: 'ln2',
      liquidVolumeLiters: 1000,
      mliSurfaceAreaM2: 6,
      mliLayerCount: 40,
      vacuumPressurePa: 1.33, // 1e-2 Torr degraded vacuum
    });

    assert.ok(softVac.residualGasFluxWm2 > goodVac.residualGasFluxWm2 * 500);
    assert.ok(softVac.dailyBoilOffPercent > goodVac.dailyBoilOffPercent * 4);
  });
});
