import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateVleConstantAlpha,
  computeRayleighRemainingFraction,
  analyzeBatchDistillationRayleigh,
} from '../dist/index.js';

describe('Wave 79-4: Chemical Engineering Binary Batch Distillation Rayleigh Solver (#2736)', () => {
  it('satisfies exact Rayleigh integral, overall & component mole balances, and VLE purity bounds', () => {
    const res = analyzeBatchDistillationRayleigh({
      initialChargeKmol: 100,
      initialLightMoleFraction: 0.5,
      finalBottomLightMoleFraction: 0.2,
      relativeVolatilityAlpha: 2.5,
      molarLatentHeatKjPerMol: 35,
      batchDurationHours: 4.0,
    });

    const wRatio = computeRayleighRemainingFraction(0.5, 0.2, 2.5);
    assert.ok(Math.abs(res.finalBottomMolesKmol - 100 * wRatio) < 1e-9);
    assert.ok(Math.abs(res.finalBottomMolesKmol + res.distillateRecoveredKmol - 100) < 1e-9);

    // Component mole balance: W0*xW0 = Wf*xWf + D*xD_avg
    const lightBalance =
      res.finalBottomMolesKmol * 0.2 +
      res.distillateRecoveredKmol * res.averageDistillateLightFraction;
    assert.ok(Math.abs(lightBalance - 50) < 1e-9);

    // Cumulative distillate purity lies strictly between final and initial overhead vapor purity
    assert.ok(Math.abs(res.initialOverheadVaporFraction - evaluateVleConstantAlpha(0.5, 2.5)) < 1e-12);
    assert.ok(res.averageDistillateLightFraction > res.finalOverheadVaporFraction);
    assert.ok(res.averageDistillateLightFraction < res.initialOverheadVaporFraction);
    assert.ok(res.lightComponentRecoveryFraction > 0.7);
    assert.ok(res.totalBatchHeatDutyMj > 1500);
    assert.ok(res.averageReboilerPowerKw > 100);
  });

  it('increases distillate purity & light recovery with higher relative volatility alpha and scales duty with reflux', () => {
    const lowAlpha = analyzeBatchDistillationRayleigh({
      initialChargeKmol: 50,
      initialLightMoleFraction: 0.4,
      finalBottomLightMoleFraction: 0.15,
      relativeVolatilityAlpha: 1.8,
    });
    const highAlpha = analyzeBatchDistillationRayleigh({
      initialChargeKmol: 50,
      initialLightMoleFraction: 0.4,
      finalBottomLightMoleFraction: 0.15,
      relativeVolatilityAlpha: 4.5,
    });
    const withReflux = analyzeBatchDistillationRayleigh({
      initialChargeKmol: 50,
      initialLightMoleFraction: 0.4,
      finalBottomLightMoleFraction: 0.15,
      relativeVolatilityAlpha: 4.5,
      refluxRatio: 2.0,
    });

    assert.ok(highAlpha.averageDistillateLightFraction > lowAlpha.averageDistillateLightFraction);
    assert.ok(highAlpha.heavyComponentPotRetentionFraction > lowAlpha.heavyComponentPotRetentionFraction);
    assert.ok(Math.abs(withReflux.totalBatchHeatDutyMj - 3 * highAlpha.totalBatchHeatDutyMj) < 1e-6);

    assert.throws(() =>
      analyzeBatchDistillationRayleigh({
        initialChargeKmol: 50,
        initialLightMoleFraction: 0.3,
        finalBottomLightMoleFraction: 0.4,
        relativeVolatilityAlpha: 2.5,
      })
    );
  });
});
