import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractTecParameters,
  evaluateTecOperatingPoint,
  solveCoupledTecHeatsink,
} from '../src/index.ts';

describe('Wave 29 Item 3 (#2431) — Thermoelectric Cooler (Peltier TEC) & Coupled Heatsink', () => {
  const tec12706 = extractTecParameters({
    iMaxA: 6.0,
    vMaxV: 15.4,
    deltaTMaxK: 66,
    hotSideRefTempC: 27,
  });

  it('extracts textbook Bi2Te3 parameters and recovers Q_c = 0 at (I_max, deltaT_max)', () => {
    assert.ok(tec12706.seebeckVPerK > 0.05 && tec12706.seebeckVPerK < 0.053);
    assert.ok(tec12706.resistanceOhm > 1.9 && tec12706.resistanceOhm < 2.1);
    assert.ok(tec12706.ztAtRef > 0.68 && tec12706.ztAtRef < 0.76);
    assert.ok(tec12706.qMaxW > 54 && tec12706.qMaxW < 59);

    // Verify exact consistency: at T_h = 27 C, T_c = -39 C (deltaT = 66 K), I = 6.0 A => Q_c == 0, V == V_max
    const limitPt = evaluateTecOperatingPoint({
      params: tec12706,
      currentA: 6.0,
      coldSideTempC: -39,
      hotSideTempC: 27,
    });
    assert.ok(Math.abs(limitPt.coolingPowerW) < 1e-6);
    assert.ok(Math.abs(limitPt.voltageV - 15.4) < 1e-6);
  });

  it('maximizes COP at optimalCopCurrentA for a given deltaT', () => {
    const base = evaluateTecOperatingPoint({
      params: tec12706,
      currentA: 2.0,
      coldSideTempC: 10,
      hotSideTempC: 40,
    });
    const opt = evaluateTecOperatingPoint({
      params: tec12706,
      currentA: base.optimalCopCurrentA,
      coldSideTempC: 10,
      hotSideTempC: 40,
    });
    const higher = evaluateTecOperatingPoint({
      params: tec12706,
      currentA: base.optimalCopCurrentA * 1.4,
      coldSideTempC: 10,
      hotSideTempC: 40,
    });

    assert.ok(opt.cop > base.cop - 1e-6);
    assert.ok(opt.cop > higher.cop);
    assert.ok(Math.abs(opt.cop - opt.maxCopAtDeltaT) < 0.03);
    // Energy balance Q_h = Q_c + P_elec
    assert.ok(Math.abs(opt.hotSideRejectionW - (opt.coolingPowerW + opt.electricalPowerW)) < 1e-9);
  });

  it('solves coupled TEC + heatsink equilibrium exactly and shows better heatsink lowers T_c', () => {
    const goodSink = solveCoupledTecHeatsink({
      params: tec12706,
      currentA: 3.5,
      coldSideLoadW: 15,
      ambientTempC: 25,
      heatsinkResistanceKPerW: 0.4,
      coldInterfaceResistanceKPerW: 0.1,
    });
    const poorSink = solveCoupledTecHeatsink({
      params: tec12706,
      currentA: 3.5,
      coldSideLoadW: 15,
      ambientTempC: 25,
      heatsinkResistanceKPerW: 1.5,
      coldInterfaceResistanceKPerW: 0.1,
    });

    assert.equal(goodSink.thermallyStable, true);
    assert.equal(goodSink.withinHotSideLimit, true);
    assert.ok(goodSink.coldSideTempC < 15, `Tc=${goodSink.coldSideTempC}`);
    assert.ok(goodSink.coldSideTempC < poorSink.coldSideTempC);
    // Cross-check equilibrium: plug solved (Tc, Th) back into evaluateTecOperatingPoint => Q_c == 15 W!
    const verify = evaluateTecOperatingPoint({
      params: tec12706,
      currentA: 3.5,
      coldSideTempC: goodSink.coldSideTempC,
      hotSideTempC: goodSink.hotSideTempC,
    });
    assert.ok(Math.abs(verify.coolingPowerW - 15) < 1e-6);
    const expectedTh = 25 + goodSink.hotSideRejectionW * 0.4;
    assert.ok(Math.abs(goodSink.hotSideTempC - expectedTh) < 1e-6);
  });

  it('guards thermal runaway above absolute zero and zeroes COP in runaway or reverse heat-leak regimes (#5234)', () => {
    // 1. Electro-thermal positive feedback runaway (R_hs = 10 K/W, I = 6.0 A => det >= 0)
    const runaway = solveCoupledTecHeatsink({
      params: tec12706,
      currentA: 6.0,
      coldSideLoadW: 10,
      ambientTempC: 25,
      heatsinkResistanceKPerW: 10.0,
    });
    assert.equal(runaway.thermallyStable, false);
    assert.equal(runaway.withinHotSideLimit, false);
    assert.equal(runaway.cop, 0);
    assert.ok(Number.isFinite(runaway.coldSideTempC) && runaway.coldSideTempC > -273.15);
    assert.ok(Number.isFinite(runaway.hotSideTempC) && runaway.hotSideTempC > 25);

    // 2. Reverse heat-leak regime (Tc > Th, deltaTK < 0) where Seebeck back-EMF cancels I*R
    const reverseLeak = solveCoupledTecHeatsink({
      params: tec12706,
      currentA: 0.5,
      coldSideLoadW: 18,
      ambientTempC: 25,
      heatsinkResistanceKPerW: 0.4,
    });
    assert.equal(reverseLeak.thermallyStable, true);
    assert.ok(reverseLeak.coldSideTempC > reverseLeak.hotSideTempC);
    assert.ok(reverseLeak.deltaTK < 0);
    assert.equal(reverseLeak.cop, 0);
  });
});
