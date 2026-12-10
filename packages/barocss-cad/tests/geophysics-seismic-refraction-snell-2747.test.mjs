import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeTwoLayerTravelTimes,
  analyzeSeismicRefraction,
} from '../dist/index.js';

describe('Wave 81-1: Multi-Layer Seismic Refraction & Rock Rippability (#2747)', () => {
  it('inverts exact 2-layer and 3-layer thicknesses and matches forward head-wave crossover time', () => {
    // True 2-layer synthetic model: V1 = 600 m/s, V2 = 2400 m/s, h1 = 12 m
    const v1 = 600;
    const v2 = 2400;
    const h1True = 12;
    const cos12 = Math.sqrt(1 - (v1 / v2) * (v1 / v2));
    const ti2 = (2 * h1True * cos12) / v1;

    const inv2 = analyzeSeismicRefraction({
      layer1VelocityVpMPerS: v1,
      layer2VelocityVpMPerS: v2,
      layer2InterceptTimeS: ti2,
    });

    assert.ok(Math.abs(inv2.layer1ThicknessM - h1True) < 1e-9);
    assert.ok(Math.abs(inv2.criticalAngle12Deg - (Math.asin(0.25) * 180) / Math.PI) < 1e-9);
    assert.equal(inv2.rippabilityClass, 'marginal');

    // At crossover distance x_c, direct and refracted travel times are strictly identical
    const atCross = computeTwoLayerTravelTimes(inv2.crossoverDistance12M, v1, v2, inv2.layer1ThicknessM);
    assert.ok(atCross.refractedTimeS !== null);
    assert.ok(Math.abs(atCross.directTimeS - atCross.refractedTimeS) < 1e-9);

    // 3-layer synthetic model: add bedrock V3 = 4800 m/s with h2 = 20 m
    const v3 = 4800;
    const h2True = 20;
    const cos13 = Math.sqrt(1 - (v1 / v3) * (v1 / v3));
    const cos23 = Math.sqrt(1 - (v2 / v3) * (v2 / v3));
    const ti3 = (2 * h1True * cos13) / v1 + (2 * h2True * cos23) / v2;

    const inv3 = analyzeSeismicRefraction({
      layer1VelocityVpMPerS: v1,
      layer2VelocityVpMPerS: v2,
      layer2InterceptTimeS: ti2,
      layer3VelocityVpMPerS: v3,
      layer3InterceptTimeS: ti3,
      refractorShearVelocityVsMPerS: 2771.281292, // Vp/Vs = sqrt(3) -> Poisson ratio = 0.25
      refractorDensityKgPerM3: 2650,
    });

    assert.ok(inv3.layer2ThicknessM !== null && Math.abs(inv3.layer2ThicknessM - h2True) < 1e-6);
    assert.ok(inv3.totalDepthToLayer3M !== null && Math.abs(inv3.totalDepthToLayer3M - 32) < 1e-6);
    assert.ok(inv3.dynamicPoissonRatio !== null && Math.abs(inv3.dynamicPoissonRatio - 0.25) < 1e-4);
    assert.ok(inv3.dynamicYoungModulusMpa !== null && inv3.dynamicYoungModulusMpa > 40000);
    assert.equal(inv3.rippabilityClass, 'non_rippable_blasting_required');
  });

  it('classifies soft weathered rock as rippable and rejects inverted velocity layers', () => {
    const soft = analyzeSeismicRefraction({
      layer1VelocityVpMPerS: 450,
      layer2VelocityVpMPerS: 1400,
      layer2InterceptTimeS: 0.025,
    });
    assert.equal(soft.rippabilityClass, 'rippable');

    assert.throws(() =>
      analyzeSeismicRefraction({
        layer1VelocityVpMPerS: 2000,
        layer2VelocityVpMPerS: 1500,
        layer2InterceptTimeS: 0.02,
      })
    );
  });
});
