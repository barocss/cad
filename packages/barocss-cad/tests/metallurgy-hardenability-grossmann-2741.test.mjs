import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeSteelHardenabilityGrossmann } from '../dist/index.js';

describe('Wave 80-4: ASTM A255 Grossmann Steel Hardenability & Weldability (#2741)', () => {
  it('reproduces ASM Handbook AISI 4140 and AISI 1040 ideal critical diameters D_I', () => {
    const aisi4140 = analyzeSteelHardenabilityGrossmann({
      carbonPct: 0.4,
      manganesePct: 0.85,
      siliconPct: 0.25,
      chromiumPct: 0.95,
      molybdenumPct: 0.2,
      astmGrainSize: 7,
      quenchSeverityHPerIn: 0.45, // agitated oil
      barDiameterMm: 60,
    });
    const aisi1040 = analyzeSteelHardenabilityGrossmann({
      carbonPct: 0.4,
      manganesePct: 0.75,
      siliconPct: 0.2,
      astmGrainSize: 7,
      quenchSeverityHPerIn: 0.45,
      barDiameterMm: 60,
    });

    // AISI 4140 D_I ~ 4.4 - 5.0 in (112 - 127 mm); through-hardens 60 mm bar in oil
    assert.ok(aisi4140.idealCriticalDiameterIn > 4.2 && aisi4140.idealCriticalDiameterIn < 5.2);
    assert.ok(aisi4140.actualCriticalDiameterMm > 65);
    assert.equal(aisi4140.achievesThroughHardening, true);
    assert.equal(aisi4140.weldabilityClass, 'high_preheat_and_pwht');

    // Plain carbon AISI 1040 D_I ~ 0.8 - 1.0 in; cannot through-harden 60 mm bar in oil
    assert.ok(aisi1040.idealCriticalDiameterIn > 0.75 && aisi1040.idealCriticalDiameterIn < 1.05);
    assert.equal(aisi1040.achievesThroughHardening, false);
    assert.ok(aisi4140.idealCriticalDiameterMm > aisi1040.idealCriticalDiameterMm * 4);
  });

  it('increases actual critical diameter with higher quench severity H and classifies low-carbon weldable steel', () => {
    const oilQuench = analyzeSteelHardenabilityGrossmann({
      carbonPct: 0.35,
      manganesePct: 0.8,
      chromiumPct: 0.5,
      quenchSeverityHPerIn: 0.35,
    });
    const waterQuench = analyzeSteelHardenabilityGrossmann({
      carbonPct: 0.35,
      manganesePct: 0.8,
      chromiumPct: 0.5,
      quenchSeverityHPerIn: 1.5,
    });
    const mildStructural = analyzeSteelHardenabilityGrossmann({
      carbonPct: 0.16,
      manganesePct: 1.1,
      siliconPct: 0.25,
    });

    assert.ok(Math.abs(oilQuench.idealCriticalDiameterIn - waterQuench.idealCriticalDiameterIn) < 1e-12);
    assert.ok(waterQuench.actualCriticalDiameterMm > oilQuench.actualCriticalDiameterMm * 1.4);
    assert.equal(mildStructural.weldabilityClass, 'good');
    assert.ok(mildStructural.carbonEquivalentIiw < 0.4);
    assert.ok(mildStructural.itoBessyoPcm < 0.25);

    assert.throws(() =>
      analyzeSteelHardenabilityGrossmann({ carbonPct: 0, manganesePct: 0.8 })
    );
  });
});
