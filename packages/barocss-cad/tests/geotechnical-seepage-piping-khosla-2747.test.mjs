import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeSeepagePipingKhosla } from '../dist/index.js';

describe('Wave 81-2: Dam & Sheet-Pile Seepage, Khosla Exit Gradient & Lane Creep (#2747)', () => {
  it('reproduces classic Khosla (1936) exit gradient G_E ~ 0.159 and uplift fractions for b=20m, d=5m, H=4m', () => {
    const res = analyzeSeepagePipingKhosla({
      apronLengthM: 20,
      downstreamCutoffDepthM: 5,
      upstreamCutoffDepthM: 4,
      totalHydraulicHeadM: 4,
      soilSpecificGravityGs: 2.65,
      soilVoidRatio: 0.65,
      requiredPipingSafetyFactor: 5.0,
      requiredLaneCreepRatio: 6.0,
    });

    assert.equal(res.khoslaAlpha, 4);
    assert.ok(Math.abs(res.khoslaLambda - (1 + Math.sqrt(17)) / 2) < 1e-12);
    assert.ok(Math.abs(res.exitHydraulicGradientGe - 0.1591) < 0.001);
    assert.ok(Math.abs(res.criticalHydraulicGradientIc - 1.0) < 1e-9);
    assert.ok(res.pipingSafetyFactor > 6.2 && res.pipingSafetyFactor < 6.4);
    assert.ok(res.upliftFractionApronInnerPhiE > res.upliftFractionPileTipPhiD);
    assert.ok(res.upliftFractionApronInnerPhiE > 0.3 && res.upliftFractionApronInnerPhiE < 0.5);
    assert.ok(res.requiredApronThicknessAtJunctionM > 1.0);
    assert.ok(res.laneWeightedCreepRatio > 6.0);
    assert.equal(res.isSeepageSafe, true);
  });

  it('flags piping failure when downstream cutoff depth is too shallow for high hydraulic head', () => {
    const shallowCutoff = analyzeSeepagePipingKhosla({
      apronLengthM: 12,
      downstreamCutoffDepthM: 1.5,
      totalHydraulicHeadM: 6.0,
      requiredPipingSafetyFactor: 5.0,
      requiredLaneCreepRatio: 6.0,
    });
    const deepCutoff = analyzeSeepagePipingKhosla({
      apronLengthM: 12,
      downstreamCutoffDepthM: 6.0,
      upstreamCutoffDepthM: 6.0,
      totalHydraulicHeadM: 6.0,
      requiredPipingSafetyFactor: 5.0,
      requiredLaneCreepRatio: 6.0,
    });

    assert.equal(shallowCutoff.isSeepageSafe, false);
    assert.ok(shallowCutoff.exitHydraulicGradientGe > deepCutoff.exitHydraulicGradientGe * 2.2);
    assert.ok(deepCutoff.pipingSafetyFactor > shallowCutoff.pipingSafetyFactor * 2.2);

    assert.throws(() =>
      analyzeSeepagePipingKhosla({
        apronLengthM: 15,
        downstreamCutoffDepthM: 0,
        totalHydraulicHeadM: 4,
      })
    );
  });
});
