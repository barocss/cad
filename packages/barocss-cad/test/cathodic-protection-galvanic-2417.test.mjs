import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeGalvanicCoupleRisk,
  analyzeSacrificialAnodeCpDnv,
} from '../dist/index.js';

test('Wave 27 Item 2 (#2417) — Galvanic Corrosion & DNV-RP-B401 Sacrificial Anode CP', async (t) => {
  await t.test('flags severe CFRP-to-aluminum marine galvanic couple vs compatible titanium-to-316L pair', () => {
    // Classic aerospace/marine hazard: Al-6061 rivet (small anode) in large CFRP panel (noble cathode)
    const severe = analyzeGalvanicCoupleRisk({
      materialA: 'al-6061',
      materialB: 'graphite-cfrp',
      areaACm2: 5,
      areaBCm2: 500,
      environment: 'marine-seawater',
    });
    assert.equal(severe.anodicMaterial, 'al-6061');
    assert.equal(severe.cathodicMaterial, 'graphite-cfrp');
    assert.ok(Math.abs(severe.potentialDifferenceMv - 1040) < 1e-6);
    assert.equal(severe.areaRatioAccelerated, true);
    assert.equal(severe.riskLevel, 'severe-risk');
    assert.equal(severe.compatible, false);

    // Titanium & passive 316L stainless: delta = 50 mV <= 150 mV -> compatible
    const ok = analyzeGalvanicCoupleRisk({
      materialA: 'ss316-passive',
      materialB: 'titanium-gr5',
      environment: 'marine-seawater',
    });
    assert.equal(ok.compatible, true);
    assert.equal(ok.riskLevel, 'compatible');
  });

  await t.test('sizes an offshore DNV-RP-B401 Al-Zn-In sacrificial anode array for 20-year marine life', () => {
    const cp = analyzeSacrificialAnodeCpDnv({
      protectedAreaM2: 1200,
      designLifeYears: 20,
      anodeAlloy: 'al-zn-in',
      meanCoatingBreakdown: 0.15,
      finalCoatingBreakdown: 0.3,
      meanCurrentDensityAm2: 0.07,
      finalCurrentDensityAm2: 0.09,
      electrolyteResistivityOhmM: 0.25,
      singleAnodeMassKg: 100,
      singleAnodeLengthM: 1.5,
      singleAnodeRadiusM: 0.08,
      utilizationFactor: 0.9,
    });

    // I_cm = 1200 * 0.15 * 0.07 = 12.6 A, I_cf = 1200 * 0.30 * 0.09 = 32.4 A
    assert.ok(Math.abs(cp.meanCurrentDemandA - 12.6) < 1e-9);
    assert.ok(Math.abs(cp.finalCurrentDemandA - 32.4) < 1e-9);
    // M_tot = 12.6 * 20 * 8760 / (0.9 * 2000) = 1226.4 kg -> 13 anodes by mass
    assert.ok(Math.abs(cp.totalNetAnodeMassRequiredKg - 1226.4) < 0.2);
    assert.equal(cp.anodeCountByMass, 13);
    // Dwight R_a = (0.25 / (2*pi*1.5)) * (ln(6/0.08) - 1) = 0.026526 * 3.3175 = 0.0880 Ohm
    // I_a = (0.25 V) / 0.0880 = 2.84 A -> ceil(32.4 / 2.84) = 12 anodes by current
    assert.ok(Math.abs(cp.singleAnodeResistanceOhm - 0.088) < 0.002);
    assert.equal(cp.recommendedAnodeCount, 13);
    assert.ok(cp.achievedServiceLifeYears >= 20);
  });
});
