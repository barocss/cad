import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  vleVaporFromLiquid,
  vleLiquidFromVapor,
  evaluateMcCabeThiele,
} from '../dist/index.js';

describe('Wave 32 Item 3 (#2449) — Binary Distillation Column McCabe-Thiele Solver', () => {
  it('inverts constant-alpha VLE exactly and matches Fenske/Underwood/McCabe-Thiele benchmark', () => {
    const y = vleVaporFromLiquid(0.4, 2.5);
    assert.ok(Math.abs(vleLiquidFromVapor(y, 2.5) - 0.4) < 1e-12);

    // Classic benzene-toluene benchmark: alpha = 2.5, z_F = 0.50 (q=1 sat liquid), x_D = 0.95, x_B = 0.05
    // Fenske N_min = ln((0.95/0.05)*(0.95/0.05)) / ln(2.5) = 2 * ln(19) / ln(2.5) = 6.427
    // Pinch at q=1: x_p = 0.5, y_p = 2.5*0.5 / (1 + 1.5*0.5) = 0.7143 => R_min = (0.95 - 0.7143)/(0.7143 - 0.5) = 1.10
    const res = evaluateMcCabeThiele({
      relativeVolatility: 2.5,
      feedMoleFraction: 0.5,
      distillateMoleFraction: 0.95,
      bottomsMoleFraction: 0.05,
      feedQualityQ: 1.0,
      refluxMultiplier: 1.4,
      feedFlowKmolPerH: 100,
      overallTrayEfficiency: 0.7,
    });

    assert.ok(Math.abs(res.distillateFlowKmolPerH - 50) < 1e-9);
    assert.ok(Math.abs(res.bottomsFlowKmolPerH - 50) < 1e-9);
    assert.ok(Math.abs(res.fenskeMinStages - 6.427) < 0.01);
    assert.ok(Math.abs(res.minRefluxRatio - 1.1) < 0.005, `Rmin=${res.minRefluxRatio}`);
    assert.ok(res.theoreticalStagesExact > 10 && res.theoreticalStagesExact < 15, `N=${res.theoreticalStagesExact}`);
    // Gilliland estimate closely tracks exact McCabe-Thiele stage count
    assert.ok(Math.abs(res.gillilandEstimatedStages - res.theoreticalStagesExact) < 1.5);
    assert.ok(res.optimalFeedStage >= 4 && res.optimalFeedStage <= 9);
    assert.ok(res.actualTraysExcludingReboiler > res.theoreticalStagesRounded);
  });

  it('handles saturated vapor feed (q = 0) with higher minimum reflux than saturated liquid (q = 1)', () => {
    const liq = evaluateMcCabeThiele({
      relativeVolatility: 2.4,
      feedMoleFraction: 0.45,
      distillateMoleFraction: 0.92,
      bottomsMoleFraction: 0.08,
      feedQualityQ: 1.0,
      refluxRatio: 3.0,
    });
    const vap = evaluateMcCabeThiele({
      relativeVolatility: 2.4,
      feedMoleFraction: 0.45,
      distillateMoleFraction: 0.92,
      bottomsMoleFraction: 0.08,
      feedQualityQ: 0.0,
      refluxRatio: 3.0,
    });

    assert.ok(vap.minRefluxRatio > liq.minRefluxRatio);
    assert.ok(vap.theoreticalStagesExact > liq.theoreticalStagesExact);
  });

  it('rejects reflux ratio below R_min and invalid mole fraction ordering', () => {
    assert.throws(
      () =>
        evaluateMcCabeThiele({
          relativeVolatility: 2.5,
          feedMoleFraction: 0.5,
          distillateMoleFraction: 0.95,
          bottomsMoleFraction: 0.05,
          refluxRatio: 0.9,
        }),
      /must strictly exceed minRefluxRatio/,
    );
    assert.throws(
      () =>
        evaluateMcCabeThiele({
          relativeVolatility: 2.5,
          feedMoleFraction: 0.96,
          distillateMoleFraction: 0.95,
          bottomsMoleFraction: 0.05,
        }),
      /Mole fractions/,
    );
  });
});
