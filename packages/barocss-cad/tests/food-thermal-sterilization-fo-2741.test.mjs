import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeBigelowLethalRate,
  analyzeThermalSterilizationFo,
} from '../dist/index.js';

describe('Wave 80-3: Food & Bioprocess Thermal Sterilization F_0 & Cook-Value (#2741)', () => {
  it('computes exact lethal rate L(T), 12D commercial sterility F_0, and Cook-value C_0', () => {
    assert.ok(Math.abs(computeBigelowLethalRate(121.1, 121.1, 10) - 1.0) < 1e-12);
    assert.ok(Math.abs(computeBigelowLethalRate(131.1, 121.1, 10) - 10.0) < 1e-12);

    // Standard retort batch cycle: come-up 20 min (70 -> 121.1 C), hold 5 min at 121.1 C, cool 15 min
    const retort = analyzeThermalSterilizationFo({
      profilePoints: [
        { timeMin: 0, tempC: 70 },
        { timeMin: 20, tempC: 121.1 },
        { timeMin: 25, tempC: 121.1 },
        { timeMin: 40, tempC: 70 },
      ],
      referenceTempC: 121.1,
      zValueC: 10.0,
      dValueAtRefMin: 0.21,
      targetLogReductions: 12,
    });

    // Hold alone contributes 5.0 min F_0, plus come-up and cool-down ramps add ~3 min
    assert.ok(retort.integratedLethalityFoMin > 7.0 && retort.integratedLethalityFoMin < 10.0);
    assert.ok(retort.achievedLogReductions > 30);
    assert.equal(retort.meetsSterilityTarget, true);
    assert.ok(retort.cookValueC0Min > 40);
  });

  it('demonstrates HTST/UHT superior sterilization-to-cooking selectivity over long retort holds', () => {
    // Low-temp long hold (115 C for 25 min -> F_0 ~ 6.1 min)
    const retortLow = analyzeThermalSterilizationFo({
      profilePoints: [
        { timeMin: 0, tempC: 115 },
        { timeMin: 25, tempC: 115 },
      ],
    });
    // UHT high-temp short hold (135 C for 0.25 min -> F_0 ~ 6.1 min, much lower Cook-value!)
    const uht = analyzeThermalSterilizationFo({
      profilePoints: [
        { timeMin: 0, tempC: 135 },
        { timeMin: 0.25, tempC: 135 },
      ],
    });
    const underProcessed = analyzeThermalSterilizationFo({
      profilePoints: [
        { timeMin: 0, tempC: 110 },
        { timeMin: 10, tempC: 110 },
      ],
    });

    assert.equal(retortLow.meetsSterilityTarget, true);
    assert.equal(uht.meetsSterilityTarget, true);
    assert.ok(uht.cookValueC0Min < retortLow.cookValueC0Min * 0.1);
    assert.ok(uht.sterilizationToCookRatio > retortLow.sterilizationToCookRatio * 10);
    assert.equal(underProcessed.meetsSterilityTarget, false);

    assert.throws(() =>
      analyzeThermalSterilizationFo({
        profilePoints: [
          { timeMin: 5, tempC: 120 },
          { timeMin: 5, tempC: 121 },
        ],
      })
    );
  });
});
