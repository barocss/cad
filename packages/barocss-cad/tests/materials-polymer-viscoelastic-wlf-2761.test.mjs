import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeWlfShiftFactor,
  analyzePolymerViscoelasticWlf,
} from '../dist/index.js';

describe('Wave 83-2: Polymer Viscoelasticity WLF & Zener Standard Linear Solid (#2761)', () => {
  const basePolymer = {
    rubberyModulusMpa: 10,
    glassyModulusMpa: 1000,
    referenceRelaxationTimeS: 100,
    referenceTempC: 100, // T_g = 100 C
    operatingTempC: 100,
    evaluationTimeS: 100,
    dmaFrequencyHz: 1.0,
  };

  it('computes exact WLF shift factor a_T = 1 at T_ref, Zener E(t)/J(t), and peak tan(delta)', () => {
    const atRef = computeWlfShiftFactor(100, 100);
    assert.equal(atRef.log10At, 0);
    assert.equal(atRef.aT, 1);

    const res = analyzePolymerViscoelasticWlf(basePolymer);

    // At t = tau, E(t) = E_inf + (E_0 - E_inf) * e^-1
    const expectedE = 10 + 990 * Math.exp(-1);
    assert.ok(Math.abs(res.relaxationModulusMpa - expectedE) < 1e-9);
    assert.ok(res.creepCompliancePerMpa > 1 / 1000 && res.creepCompliancePerMpa < 1 / 10);

    // Evaluating DMA exactly at peakDampingFrequencyHz achieves peakLossTangent
    const atPeak = analyzePolymerViscoelasticWlf({
      ...basePolymer,
      dmaFrequencyHz: res.peakDampingFrequencyHz,
    });
    assert.ok(Math.abs(atPeak.lossTangentTanDelta - res.peakLossTangent) < 1e-9);
    assert.ok(atPeak.lossTangentTanDelta > res.lossTangentTanDelta);
  });

  it('accelerates relaxation dramatically above T_g via WLF time-temperature superposition', () => {
    const atTg = analyzePolymerViscoelasticWlf({
      ...basePolymer,
      operatingTempC: 100,
      evaluationTimeS: 1.0,
    });
    const hot = analyzePolymerViscoelasticWlf({
      ...basePolymer,
      operatingTempC: 130, // 30 C above T_g -> a_T << 1
      evaluationTimeS: 1.0,
    });

    assert.ok(hot.wlfShiftFactorAt < 1e-5);
    assert.ok(hot.shiftedRelaxationTimeS < atTg.shiftedRelaxationTimeS * 1e-5);
    assert.ok(hot.relaxationModulusMpa < atTg.relaxationModulusMpa * 0.05);
    assert.ok(hot.peakDampingFrequencyHz > atTg.peakDampingFrequencyHz * 1e5);

    assert.throws(() =>
      analyzePolymerViscoelasticWlf({ ...basePolymer, operatingTempC: 40 }) // below T_g - C2
    );
  });
});
