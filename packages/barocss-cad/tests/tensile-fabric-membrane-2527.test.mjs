import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeAnticlasticMembrane,
  analyzePneumaticCushion,
} from '../dist/index.js';

test('Anticlastic hypar PTFE membrane warp/weft equilibrium, wrinkling detection & edge cable tension', () => {
  // Symmetric 16 m x 16 m hypar canopy, 1.6 m rise/sag (10% sag ratio), PTFE Type III (120 kN/m ult)
  const mem = analyzeAnticlasticMembrane({
    warpSpanM: 16,
    warpRiseM: 1.6,
    weftSpanM: 16,
    weftSagM: 1.6,
    warpPrestressKNPerM: 4.0,
    weftPrestressKNPerM: 4.0,
    warpUltimateStrengthKNPerM: 120,
    weftUltimateStrengthKNPerM: 120,
    downwardSnowPressureKPa: 0.75,
    upwardWindSuctionKPa: 1.1,
    edgeCableSpanM: 12,
    edgeCableScallopDepthM: 1.2,
  });

  // Equal spans/curvatures & equal prestress -> zero prestress imbalance!
  assert.ok(mem.prestressImbalanceKPa < 1e-12);
  // R = 16^2 / (8 * 1.6) + 0.8 = 20.8 m
  assert.ok(Math.abs(mem.warpRadiusOfCurvatureM - 20.8) < 1e-9);
  // Snow increases weft tension; wind uplift increases warp tension
  assert.ok(mem.weftTensionSnowKNPerM > 4.0);
  assert.ok(mem.warpTensionWindKNPerM > 4.0);
  assert.ok(mem.warpSafetyFactor > 4.0 && mem.weftSafetyFactor > 4.0);
  assert.equal(mem.compliant, true);
  assert.ok(mem.peakEdgeCableTensionKN !== null && mem.peakEdgeCableTensionKN > 250);
});

test('Pressurized ETFE pneumatic pillow cushion stress and spherical vs cylindrical tension factor', () => {
  const pillow = analyzePneumaticCushion({
    shape: 'cylindrical-pillow',
    spanM: 4.0,
    riseM: 0.4,
    internalPressurePa: 400,
    externalPeakLoadPa: 800,
    foilThicknessMM: 0.25,
    foilYieldStressMPa: 20,
  });
  const dome = analyzePneumaticCushion({
    shape: 'spherical-dome',
    spanM: 4.0,
    riseM: 0.4,
    internalPressurePa: 400,
    externalPeakLoadPa: 800,
    foilThicknessMM: 0.25,
    foilYieldStressMPa: 20,
  });

  // Spherical membrane tension N = pR/2 is exactly half cylindrical N = pR!
  assert.ok(Math.abs(dome.membraneTensionKNPerM / pillow.membraneTensionKNPerM - 0.5) < 1e-12);
  assert.ok(dome.yieldSafetyFactor > 1.5);
  assert.equal(dome.compliant, true);
});
