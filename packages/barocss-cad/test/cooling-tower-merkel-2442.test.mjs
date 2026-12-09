import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  saturatedAirEnthalpyKJPerKg,
  evaluateCoolingTowerMerkel,
} from '../dist/index.js';

describe('Wave 31 Item 2 (#2442) — Evaporative Cooling Tower Merkel Thermal & Water Balance', () => {
  it('matches ASHRAE saturated moist-air enthalpy at 25 C and 35 C', () => {
    const h25 = saturatedAirEnthalpyKJPerKg(25);
    const h35 = saturatedAirEnthalpyKJPerKg(35);
    // ASHRAE Fundamentals: h_s(25 C) ~ 76.5 kJ/kg, h_s(35 C) ~ 129.5 kJ/kg
    assert.ok(Math.abs(h25 - 76.5) < 1.0, `h25=${h25}`);
    assert.ok(Math.abs(h35 - 129.5) < 1.5, `h35=${h35}`);
  });

  it('computes CTI 4-point Chebyshev Merkel number KaV/L and makeup water balance', () => {
    // Classic HVAC cooling tower: 37 C -> 30 C water, 25 C wet-bulb, L = 100 kg/s, G = 90 kg/s, COC = 5
    const res = evaluateCoolingTowerMerkel({
      hotWaterTempC: 37,
      coldWaterTempC: 30,
      ambientWetBulbTempC: 25,
      waterMassFlowKgPerS: 100,
      airMassFlowKgPerS: 90,
      cyclesOfConcentration: 5,
      driftLossFraction: 0.0002,
    });

    assert.equal(res.rangeC, 7);
    assert.equal(res.approachC, 5);
    assert.ok(Math.abs(res.thermalEffectiveness - 7 / 12) < 1e-9);
    assert.ok(Math.abs(res.heatRejectionKW - 100 * 4.186 * 7) < 1e-6);
    assert.equal(res.thermallyFeasible, true);
    // Typical Merkel number for 7 C range / 5 C approach at L/G = 1.11 is ~ 1.1 - 1.5
    assert.ok(res.merkelNumberKaVOverL > 1.0 && res.merkelNumberKaVOverL < 1.7, `Me=${res.merkelNumberKaVOverL}`);
    // Water mass balance: makeup = evap + drift + blowdown, and COC = makeup / (drift + blowdown)
    assert.ok(
      Math.abs(
        res.totalMakeupRateKgPerS -
          (res.evaporationRateKgPerS + res.driftRateKgPerS + res.blowdownRateKgPerS),
      ) < 1e-12,
    );
    const actualCoc = res.totalMakeupRateKgPerS / (res.driftRateKgPerS + res.blowdownRateKgPerS);
    assert.ok(Math.abs(actualCoc - 5) < 1e-9);
  });

  it('flags thermodynamic pinch infeasibility when air flow is starved (excessive L/G)', () => {
    const starved = evaluateCoolingTowerMerkel({
      hotWaterTempC: 40,
      coldWaterTempC: 30,
      ambientWetBulbTempC: 26,
      waterMassFlowKgPerS: 100,
      airMassFlowKgPerS: 30, // L/G = 3.33 -> air line crosses saturation curve!
    });
    assert.equal(starved.thermallyFeasible, false);
    assert.ok(starved.minEnthalpyDrivingForceKJPerKg <= 0);
  });
});
