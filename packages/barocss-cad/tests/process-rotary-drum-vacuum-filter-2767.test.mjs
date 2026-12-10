import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeRotaryDrumVacuumFilter } from '../dist/index.js';

describe('Wave 84-1: Continuous Rotary Drum Vacuum Filter Sizing (#2767)', () => {
  const baseFilter = {
    vacuumPressureDropPa: 65000,
    filtrateViscosityPaS: 0.001,
    specificCakeResistanceMPerKg: 8e9,
    mediumResistancePerM: 2e10,
    solidsPerFiltrateKgPerM3: 140,
    submergenceFraction: 0.35,
    drumSpeedRpm: 0.5, // 120 s cycle, 42 s filtration
    cakeDryBulkDensityKgPerM3: 1100,
    targetFiltrateRateM3PerHr: 25,
  };

  it('matches Ruth constant-pressure filtration and sizes drum area & dischargeable cake thickness', () => {
    const res = analyzeRotaryDrumVacuumFilter(baseFilter);

    assert.ok(Math.abs(res.cycleTimeS - 120) < 1e-9);
    assert.ok(Math.abs(res.filtrationTimeS - 42) < 1e-9);
    assert.ok(res.specificFiltrateFluxM3PerM2Hr > 1.5 && res.specificFiltrateFluxM3PerM2Hr < 5.0);
    assert.ok(res.formedCakeThicknessMm > 5.0);
    assert.equal(res.isCakeDischargeable, true);
    assert.ok(res.requiredDrumAreaM2 > 5 && res.requiredDrumAreaM2 < 20);
    assert.ok(Math.abs(res.totalDrySolidsRateKgPerHr - 25 * 140) < 1e-6);
  });

  it('increases specific throughput with faster drum speed while thinning filter cake below discharge limit', () => {
    const slow = analyzeRotaryDrumVacuumFilter({ ...baseFilter, drumSpeedRpm: 0.25 });
    const fast = analyzeRotaryDrumVacuumFilter({ ...baseFilter, drumSpeedRpm: 4.0 });

    assert.ok(fast.specificFiltrateFluxM3PerM2Hr > slow.specificFiltrateFluxM3PerM2Hr * 2.0);
    assert.ok(fast.requiredDrumAreaM2 < slow.requiredDrumAreaM2 * 0.5);
    assert.ok(fast.formedCakeThicknessMm < slow.formedCakeThicknessMm * 0.5);
    assert.equal(fast.isCakeDischargeable, false);

    assert.throws(() =>
      analyzeRotaryDrumVacuumFilter({ ...baseFilter, submergenceFraction: 0.95 })
    );
  });
});
