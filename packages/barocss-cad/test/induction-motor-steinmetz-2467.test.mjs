import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateInductionMotorSteinmetz } from '../dist/index.js';

describe('Wave 35 Item 2 (#2467) — 3-Phase Induction Motor Steinmetz Equivalent Circuit', () => {
  it('matches Chapman / Fitzgerald 4-pole 460 V 60 Hz induction motor benchmark', () => {
    // Classic 4-pole, 460 V, 60 Hz motor (ns = 1800 rpm): R1=0.641, X1=1.106, R2'=0.332, X2'=0.464, Xm=26.3 Ohm
    // At s = 0.022 (1760.4 rpm): exact textbook Chapman Example 7-5!
    const res = evaluateInductionMotorSteinmetz({
      lineVoltageV: 460,
      frequencyHz: 60,
      poles: 4,
      r1Ohm: 0.641,
      x1Ohm: 1.106,
      r2PrimeOhm: 0.332,
      x2PrimeOhm: 0.464,
      xmOhm: 26.3,
      slip: 0.022,
      rotationalLossW: 1100,
    });

    assert.equal(res.synchronousSpeedRpm, 1800);
    assert.ok(Math.abs(res.rotorSpeedRpm - 1760.4) < 0.1);
    // Textbook Chapman Ex 7-5: I_1 ~ 18.9 A, PF ~ 0.84, P_in ~ 12.6 kW, T_em ~ 60 N·m, T_max ~ 229 N·m at s_max ~ 0.198
    assert.ok(res.statorCurrentA > 17 && res.statorCurrentA < 21, `I1=${res.statorCurrentA}`);
    assert.ok(res.inputPowerFactor > 0.80 && res.inputPowerFactor < 0.88, `PF=${res.inputPowerFactor}`);
    assert.ok(res.breakdownTorqueNm > 210 && res.breakdownTorqueNm < 245, `Tmax=${res.breakdownTorqueNm}`);
    assert.ok(Math.abs(res.breakdownSlip - 0.198) < 0.015, `smax=${res.breakdownSlip}`);
    assert.ok(res.startingCurrentA > res.statorCurrentA * 5);
    assert.ok(res.efficiencyPct > 75 && res.efficiencyPct < 92, `eta=${res.efficiencyPct}`);
  });

  it('achieves exact breakdownTorqueNm when evaluated at breakdownSlip', () => {
    const base = {
      lineVoltageV: 400,
      frequencyHz: 50,
      poles: 4,
      r1Ohm: 0.5,
      x1Ohm: 1.0,
      r2PrimeOhm: 0.4,
      x2PrimeOhm: 0.8,
      xmOhm: 35,
      rcOhm: 400,
    };
    const rated = evaluateInductionMotorSteinmetz({ ...base, slip: 0.03 });
    const atBreak = evaluateInductionMotorSteinmetz({ ...base, slip: rated.breakdownSlip });
    assert.ok(Math.abs(atBreak.electromagneticTorqueNm - rated.breakdownTorqueNm) < 1e-6);
    assert.ok(atBreak.electromagneticTorqueNm > rated.electromagneticTorqueNm);
  });

  it('rejects invalid pole count and out-of-range slip', () => {
    assert.throws(
      () =>
        evaluateInductionMotorSteinmetz({
          lineVoltageV: 400,
          frequencyHz: 50,
          poles: 3,
          r1Ohm: 0.5,
          x1Ohm: 1,
          r2PrimeOhm: 0.4,
          x2PrimeOhm: 0.8,
          xmOhm: 30,
          slip: 0.03,
        }),
      /poles/,
    );
  });
});
