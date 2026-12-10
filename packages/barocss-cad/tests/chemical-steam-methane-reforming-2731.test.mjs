import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeSmrEquilibriumConstants,
  analyzeSteamMethaneReforming,
} from '../dist/index.js';

describe('Wave 78-1: Steam Methane Reforming (SMR) + WGS Equilibrium (#2731)', () => {
  it('satisfies both SMR and WGS equilibrium quotients and atom balances exactly', () => {
    const res = analyzeSteamMethaneReforming({
      temperatureK: 1123, // 850 C industrial reformer outlet
      pressureBar: 25,
      steamToCarbonRatio: 3.0,
      methaneFeedRateMolPerS: 10.0,
    });

    const { kpSmrBar2, kpWgs } = computeSmrEquilibriumConstants(1123);
    assert.ok(Math.abs(res.kpSmrBar2 - kpSmrBar2) < 1e-9);
    assert.ok(Math.abs(res.kpWgs - kpWgs) < 1e-9);

    // Carbon atom balance: CH4 + CO + CO2 = 10.0 mol/s
    const cOut =
      res.outletFlowMolPerS.ch4 +
      res.outletFlowMolPerS.co +
      res.outletFlowMolPerS.co2;
    assert.ok(Math.abs(cOut - 10.0) < 1e-9);

    // Verify equilibrium quotients Q1 = Kp1 and Q2 = Kp2 to high precision
    const f = res.outletFlowMolPerS;
    const p = 25;
    const q1 =
      (f.co * Math.pow(f.h2, 3) * p * p) /
      (f.ch4 * f.h2o * f.total * f.total);
    const q2 = (f.co2 * f.h2) / (f.co * f.h2o);
    assert.ok(Math.abs(q1 - kpSmrBar2) / kpSmrBar2 < 1e-6);
    assert.ok(Math.abs(q2 - kpWgs) / kpWgs < 1e-6);

    // Industrial SMR at 850 C, 25 bar, S/C = 3 yields high CH4 conversion, safe from coking, endothermic
    assert.ok(res.methaneConversion > 0.70 && res.methaneConversion < 0.99);
    assert.ok(res.h2YieldPerMolCh4 > 2.2);
    assert.equal(res.isCokingSafe, true);
    assert.ok(res.netEndothermicDutyKw > 1000);
  });

  it('captures Le Chatelier temperature, pressure, and low S/C coking shifts', () => {
    const hot = analyzeSteamMethaneReforming({
      temperatureK: 1150,
      pressureBar: 20,
      steamToCarbonRatio: 3.0,
    });
    const cooler = analyzeSteamMethaneReforming({
      temperatureK: 950,
      pressureBar: 20,
      steamToCarbonRatio: 3.0,
    });
    const highP = analyzeSteamMethaneReforming({
      temperatureK: 1150,
      pressureBar: 50,
      steamToCarbonRatio: 3.0,
    });
    const lowSteam = analyzeSteamMethaneReforming({
      temperatureK: 950,
      pressureBar: 20,
      steamToCarbonRatio: 1.2,
    });

    // Endothermic SMR conversion increases with T and decreases with P (2 mol -> 4 mol)
    assert.ok(hot.methaneConversion > cooler.methaneConversion);
    assert.ok(hot.methaneConversion > highP.methaneConversion);
    assert.equal(lowSteam.isCokingSafe, false);

    assert.throws(() =>
      analyzeSteamMethaneReforming({ temperatureK: 200, pressureBar: 10, steamToCarbonRatio: 3 })
    );
  });
});
