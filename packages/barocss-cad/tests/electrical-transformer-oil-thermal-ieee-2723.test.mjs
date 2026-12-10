import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeIeeeAgingFactorFaa,
  analyzeTransformerThermalIeee,
} from '../dist/index.js';

describe('Wave 77-4: IEEE Std C57.91 Power Transformer Thermal & Insulation Aging (#2723)', () => {
  it('reproduces IEEE C57.91 reference hot-spot aging F_AA = 1.0 at 110 C and rated steady-state temps', () => {
    assert.ok(Math.abs(computeIeeeAgingFactorFaa(110, 110) - 1.0) < 1e-12);
    assert.ok(computeIeeeAgingFactorFaa(120, 110) > 2.5 && computeIeeeAgingFactorFaa(120, 110) < 3.0);

    const rated = analyzeTransformerThermalIeee({
      coolingClass: 'ONAN',
      ratedPowerMva: 50,
      loadFactorK: 1.0,
      ambientTempC: 30,
      ratedTopOilRiseK: 55,
      ratedHotSpotGradientK: 25,
      lossRatioR: 6.0,
    });

    // At K = 1.0, steady-state Theta_TO = 30 + 55 = 85 C and Theta_H = 85 + 25 = 110 C
    assert.ok(Math.abs(rated.topOilTempC - 85) < 1e-9);
    assert.ok(Math.abs(rated.hotSpotTempC - 110) < 1e-9);
    assert.ok(Math.abs(rated.agingAccelerationFactorFaa - 1.0) < 1e-9);
    assert.ok(Math.abs(rated.maxNormalLifeLoadFactorK - 1.0) < 1e-3);
    assert.ok(rated.maxEmergencyLoadFactorK > 1.2);
    assert.equal(rated.withinNormalLoadingLimits, true);
  });

  it('captures transient oil heating lag and flags severe overload aging acceleration', () => {
    const transient1h = analyzeTransformerThermalIeee({
      coolingClass: 'ONAF',
      ratedPowerMva: 100,
      loadFactorK: 1.35,
      initialLoadFactorKi: 0.7,
      loadDurationHours: 1.0,
      oilTimeConstantHours: 3.0,
      ambientTempC: 35,
    });
    const steadyOverload = analyzeTransformerThermalIeee({
      coolingClass: 'ONAF',
      ratedPowerMva: 100,
      loadFactorK: 1.35,
      initialLoadFactorKi: 1.35,
      loadDurationHours: 24,
      ambientTempC: 35,
    });

    // 1-hour step overload has lower top-oil temp than 24-hour steady overload
    assert.ok(transient1h.topOilTempC < steadyOverload.topOilTempC);
    assert.ok(transient1h.hotSpotTempC < steadyOverload.hotSpotTempC);
    assert.ok(steadyOverload.hotSpotTempC > 130);
    assert.ok(steadyOverload.agingAccelerationFactorFaa > 5);
    assert.equal(steadyOverload.withinNormalLoadingLimits, false);
    assert.ok(steadyOverload.projectedLifeYears < 5);

    assert.throws(() =>
      analyzeTransformerThermalIeee({
        coolingClass: 'ONAN',
        ratedPowerMva: -10,
        loadFactorK: 1.0,
        ambientTempC: 30,
      })
    );
  });
});
