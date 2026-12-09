import test from 'node:test';
import assert from 'node:assert/strict';

import { analyzeCycloneSeparator } from '../dist/index.js';

test('Wave 27 Item 3 (#2417) — Industrial Cyclone Dust Separator (Stairmand / Lapple / Swift)', async (t) => {
  await t.test('evaluates Stairmand HE vs Swift HT cut diameter d50, pressure drop, and grade efficiency', () => {
    const bins = [
      { diameterUm: 2, massFraction: 0.1 },
      { diameterUm: 5, massFraction: 0.25 },
      { diameterUm: 10, massFraction: 0.35 },
      { diameterUm: 25, massFraction: 0.3 },
    ];

    const stairmand = analyzeCycloneSeparator({
      family: 'stairmand-he',
      bodyDiameterM: 0.6,
      gasFlowRateM3s: 0.65, // a=0.3, b=0.12 => area=0.036 m^2 => v_i = 18.06 m/s
      particleDensityKgM3: 2500,
      particleBins: bins,
    });

    assert.ok(Math.abs(stairmand.inletVelocityMs - 0.65 / (0.3 * 0.12)) < 1e-9);
    assert.equal(stairmand.inletVelocityInDesignWindow, true);
    // Stairmand HE: N_e = (1.5 + 1.25)/0.5 = 5.5 turns
    assert.ok(Math.abs(stairmand.effectiveVortexTurnsNe - 5.5) < 1e-9);
    // d_50 ~= 3.5..4.5 um for 0.6 m Stairmand HE at 18 m/s
    assert.ok(stairmand.cutDiameterD50Um > 3.0 && stairmand.cutDiameterD50Um < 4.5);
    // H_v = 16 * 0.5 * 0.2 / 0.25 = 6.4 => dP = 0.5 * 1.204 * 18.06^2 * 6.4 = 1256 Pa
    assert.ok(Math.abs(stairmand.velocityHeadCountHv - 6.4) < 1e-9);
    assert.ok(stairmand.pressureDropPa > 1200 && stairmand.pressureDropPa < 1320);
    assert.ok(stairmand.overallCollectionEfficiency !== null && stairmand.overallCollectionEfficiency > 0.78);

    // Swift high-throughput cyclone at same body diameter & flow has lower pressure drop and larger d50
    const swift = analyzeCycloneSeparator({
      family: 'swift-ht',
      bodyDiameterM: 0.6,
      gasFlowRateM3s: 0.65,
      particleDensityKgM3: 2500,
      particleBins: bins,
    });
    assert.ok(swift.pressureDropPa < stairmand.pressureDropPa);
    assert.ok(swift.cutDiameterD50Um > stairmand.cutDiameterD50Um);
  });

  await t.test('verifies exact Lapple 50% efficiency identity at particle diameter == d50', () => {
    const base = analyzeCycloneSeparator({
      family: 'lapple-gp',
      bodyDiameterM: 0.8,
      gasFlowRateM3s: 1.5,
      particleDensityKgM3: 2000,
    });
    const check = analyzeCycloneSeparator({
      family: 'lapple-gp',
      bodyDiameterM: 0.8,
      gasFlowRateM3s: 1.5,
      particleDensityKgM3: 2000,
      particleBins: [{ diameterUm: base.cutDiameterD50Um, massFraction: 1.0 }],
    });
    assert.ok(Math.abs((check.overallCollectionEfficiency ?? 0) - 0.5) < 1e-12);
  });
});
