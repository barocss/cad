import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeOsmoticPressureBar,
  evaluateReverseOsmosis,
} from '../dist/index.js';

describe('Wave 36 Item 4 (#2475) — Reverse Osmosis (RO) Desalination & Osmotic Pressure', () => {
  it('matches seawater NaCl osmotic pressure (~27.6 bar at 35,000 ppm, 25 C)', () => {
    const piSea = computeOsmoticPressureBar(35000, 25);
    assert.ok(Math.abs(piSea - 27.6) < 0.8, `piSea=${piSea}`);
  });

  it('sizes a 60 bar SWRO train and shows PX energy recovery cuts SEC roughly in half', () => {
    const base = {
      feedSalinityPpm: 35000,
      feedTempC: 25,
      feedPressureBar: 62,
      feedFlowM3PerH: 200,
      recoveryFraction: 0.45,
      waterPermeabilityLmhPerBar: 1.5,
      saltRejectionFraction: 0.996,
      pumpEfficiency: 0.82,
    };
    const noErd = evaluateReverseOsmosis({ ...base, erdEfficiency: 0 });
    const withErd = evaluateReverseOsmosis({ ...base, erdEfficiency: 0.95 });

    assert.equal(noErd.thermodynamicallyFeasible, true);
    assert.equal(noErd.permeateFlowM3PerH, 90);
    assert.ok(noErd.permeateSalinityPpm < 350, `Cp=${noErd.permeateSalinityPpm}`);
    assert.ok(noErd.brineSalinityPpm > 62000 && noErd.brineSalinityPpm < 65000);
    assert.ok(noErd.permeateFluxLmh > 10 && noErd.permeateFluxLmh < 30);
    // Industry benchmark: SWRO SEC ~ 4.2-4.8 kWh/m^3 without ERD, ~ 2.0-2.5 kWh/m^3 with 95% PX ERD!
    assert.ok(noErd.specificEnergyKwhPerM3 > 4.0 && noErd.specificEnergyKwhPerM3 < 5.2, `SEC0=${noErd.specificEnergyKwhPerM3}`);
    assert.ok(withErd.specificEnergyKwhPerM3 > 1.8 && withErd.specificEnergyKwhPerM3 < 2.6, `SEC_erd=${withErd.specificEnergyKwhPerM3}`);
    assert.ok(withErd.specificEnergyKwhPerM3 < noErd.specificEnergyKwhPerM3 * 0.55);
  });

  it('flags thermodynamic infeasibility when feed pressure is below brine osmotic pressure', () => {
    const lowP = evaluateReverseOsmosis({
      feedSalinityPpm: 35000,
      feedPressureBar: 35, // brine at 45% recovery has osmotic pressure ~ 50 bar!
      feedFlowM3PerH: 100,
      recoveryFraction: 0.45,
    });
    assert.equal(lowP.thermodynamicallyFeasible, false);
  });
});
