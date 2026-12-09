import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CYCLONE_GEOMETRY_PRESETS,
  computeLappleGradeEfficiency,
  analyzeCycloneSeparator,
} from '../dist/index.js';

test('Stairmand high-efficiency vs high-throughput cyclone d50 cut-point and Shepherd-Lapple deltaP', () => {
  assert.ok(CYCLONE_GEOMETRY_PRESETS['stairmand-high-efficiency'].inletWidthRatioB === 0.2);

  // At particle diameter == d50, Lapple grade efficiency is identically 50%
  assert.equal(computeLappleGradeEfficiency(5.0, 5.0), 0.5);
  assert.ok(computeLappleGradeEfficiency(25.0, 5.0) > 0.96);

  const psd = [
    { diameterUm: 2, massFraction: 0.1 },
    { diameterUm: 5, massFraction: 0.2 },
    { diameterUm: 10, massFraction: 0.3 },
    { diameterUm: 25, massFraction: 0.4 },
  ];

  // D = 0.8 m, Q = 1.2 m^3/s air (inlet area = 0.5*0.2*0.64 = 0.064 m^2 -> v_i = 18.75 m/s)
  const highEff = analyzeCycloneSeparator({
    bodyDiameterM: 0.8,
    geometry: 'stairmand-high-efficiency',
    gasFlowRateM3PerS: 1.2,
    gasDensityKgPerM3: 1.2,
    gasViscosityPaS: 1.81e-5,
    particleDensityKgPerM3: 2650,
    particleSizeDistribution: psd,
  });

  assert.ok(Math.abs(highEff.inletVelocityMPerS - 18.75) < 1e-6);
  assert.equal(highEff.inletVelocityInRecommendedRange, true);
  // Stairmand HE: N_e = (1/0.5)*(1.5 + 2.5/2) = 5.5 turns
  assert.ok(Math.abs(highEff.effectiveVortexTurnsNe - 5.5) < 1e-9);
  // Shepherd-Lapple N_H = 16 * 0.5 * 0.2 / 0.25 = 6.4 velocity heads
  assert.ok(Math.abs(highEff.velocityHeadsNH - 6.4) < 1e-9);
  assert.ok(highEff.cutDiameterD50Um > 2.5 && highEff.cutDiameterD50Um < 6.0);
  assert.ok(highEff.pressureDropPa > 1200 && highEff.pressureDropPa < 1500);
  assert.ok(highEff.overallCollectionEfficiency !== null && highEff.overallCollectionEfficiency > 0.75);

  // High-throughput cyclone at same body diameter & flow has lower deltaP but coarser d50 cut point
  const highThru = analyzeCycloneSeparator({
    bodyDiameterM: 0.8,
    geometry: 'stairmand-high-throughput',
    gasFlowRateM3PerS: 1.2,
    gasDensityKgPerM3: 1.2,
    gasViscosityPaS: 1.81e-5,
    particleDensityKgPerM3: 2650,
    particleSizeDistribution: psd,
  });
  assert.ok(highThru.pressureDropPa < highEff.pressureDropPa * 0.3);
  assert.ok(highThru.cutDiameterD50Um > highEff.cutDiameterD50Um * 2);
  assert.ok(highThru.overallCollectionEfficiency < highEff.overallCollectionEfficiency);
});
