import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateMicrostripLine,
  evaluateStripline,
} from '../dist/index.js';

describe('Wave 36 Item 2 (#2475) — PCB RF Microstrip & Stripline Controlled Impedance', () => {
  it('matches 50-Ohm FR4 microstrip benchmark with Hammerstad-Jensen precision', () => {
    // Standard FR4 (er = 4.3, h = 0.20 mm, W = 0.37 mm, 1 oz Cu = 0.035 mm) -> Z_0 ~ 50 Ohm
    const ms = evaluateMicrostripLine({
      traceWidthMM: 0.37,
      substrateHeightMM: 0.20,
      copperThicknessMM: 0.035,
      relativePermittivity: 4.3,
      lossTangent: 0.02,
      frequencyGHz: 5.0,
    });

    assert.ok(Math.abs(ms.characteristicImpedanceOhm - 50) < 2.0, `Z0=${ms.characteristicImpedanceOhm}`);
    assert.ok(ms.effectivePermittivity > 3.1 && ms.effectivePermittivity < 3.5);
    // FR4 microstrip delay ~ 6.0 ps/mm
    assert.ok(ms.propagationDelayPsPerMM > 5.7 && ms.propagationDelayPsPerMM < 6.4);
    // Skin depth in copper at 5 GHz ~ 0.93 um
    assert.ok(Math.abs(ms.skinDepthUm - 0.935) < 0.05, `delta=${ms.skinDepthUm}`);
    assert.ok(ms.totalLossDbPerM > 10 && ms.totalLossDbPerM < 30, `loss=${ms.totalLossDbPerM}`);
    // Verify LC identity: sqrt(L/C) == Z0
    const zFromLC = Math.sqrt((ms.inductanceNhPerM * 1e-9) / (ms.capacitancePfPerM * 1e-12));
    assert.ok(Math.abs(zFromLC - ms.characteristicImpedanceOhm) < 1e-6);
  });

  it('evaluates symmetric 50-Ohm stripline and shows Rogers 4350B has lower loss than FR4', () => {
    const slFr4 = evaluateStripline({
      traceWidthMM: 0.19,
      planeSeparationMM: 0.50,
      copperThicknessMM: 0.035,
      relativePermittivity: 4.2,
      lossTangent: 0.02,
      frequencyGHz: 10.0,
    });
    const slRogers = evaluateStripline({
      traceWidthMM: 0.19,
      planeSeparationMM: 0.50,
      copperThicknessMM: 0.035,
      relativePermittivity: 3.48,
      lossTangent: 0.0037,
      frequencyGHz: 10.0,
    });

    assert.equal(slFr4.effectivePermittivity, 4.2);
    assert.ok(Math.abs(slFr4.characteristicImpedanceOhm - 50) < 3.5, `Z0_sl=${slFr4.characteristicImpedanceOhm}`);
    assert.ok(slRogers.dielectricLossDbPerM < slFr4.dielectricLossDbPerM * 0.25);
    assert.ok(slRogers.characteristicImpedanceOhm > slFr4.characteristicImpedanceOhm);
  });

  it('rejects invalid permittivity and stripline thickness >= half plane separation', () => {
    assert.throws(
      () =>
        evaluateMicrostripLine({
          traceWidthMM: 0.3,
          substrateHeightMM: 0.2,
          relativePermittivity: 0.8,
          frequencyGHz: 1,
        }),
      /relativePermittivity/,
    );
    assert.throws(
      () =>
        evaluateStripline({
          traceWidthMM: 0.2,
          planeSeparationMM: 0.1,
          copperThicknessMM: 0.06,
          relativePermittivity: 4.0,
          frequencyGHz: 1,
        }),
      /copperThicknessMM/,
    );
  });
});
