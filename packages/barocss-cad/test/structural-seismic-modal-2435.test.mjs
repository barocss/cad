import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateAsce7EquivalentLateralForce,
  computeRayleighPeriod,
  cqcCorrelationCoefficient,
  combineModalResponses,
} from '../dist/index.js';

describe('Wave 30 Item 2 (#2435) — ASCE 7 Seismic Base Shear & Multi-Mode SRSS/CQC', () => {
  it('computes ASCE 7 ELF base shear, vertical distribution k, story shears & overturning moment', () => {
    // 4-story frame: S_DS = 1.0, S_D1 = 0.6, R = 8, Ie = 1.0, T = 0.8 s
    // C_s base = 1.0/8 = 0.125; C_s max = 0.6/(0.8*8) = 0.09375 -> governs!
    // k = 1 + 0.5*(0.8 - 0.5) = 1.15
    const res = evaluateAsce7EquivalentLateralForce({
      sds: 1.0,
      sd1: 0.6,
      responseModFactorR: 8,
      importanceFactorIe: 1.0,
      fundamentalPeriodSec: 0.8,
      stories: [
        { label: 'Floor 1', elevationM: 4, weightKN: 2000 },
        { label: 'Floor 2', elevationM: 8, weightKN: 2000 },
        { label: 'Floor 3', elevationM: 12, weightKN: 2000 },
        { label: 'Roof', elevationM: 16, weightKN: 1500 },
      ],
    });

    assert.equal(res.totalWeightKN, 7500);
    assert.ok(Math.abs(res.seismicResponseCoeffCs - 0.09375) < 1e-9);
    assert.ok(Math.abs(res.baseShearKN - 7500 * 0.09375) < 1e-6);
    assert.ok(Math.abs(res.verticalExponentK - 1.15) < 1e-9);

    // Sum of lateral story forces must equal base shear; bottom story cumulative shear equals base shear
    const sumFx = res.storyForces.reduce((s, f) => s + f.lateralForceKN, 0);
    assert.ok(Math.abs(sumFx - res.baseShearKN) < 1e-6);
    assert.ok(Math.abs(res.storyForces[0].cumulativeShearKN - res.baseShearKN) < 1e-6);
    assert.ok(res.baseOverturningMomentKNM > res.baseShearKN * 8);
  });

  it('computes Rayleigh quotient fundamental period accurately for a 1-DOF benchmark', () => {
    // Exact SDOF: k = w / delta => T = 2*pi*sqrt(delta / g)
    const delta = 0.025; // 25 mm static deflection under self weight
    const r = computeRayleighPeriod([{ weightKN: 1000, deflectionM: delta }]);
    const expectedT = 2 * Math.PI * Math.sqrt(delta / 9.80665);
    assert.ok(Math.abs(r.fundamentalPeriodSec - expectedT) < 1e-9);
    assert.ok(Math.abs(r.fundamentalFrequencyHz - 1 / expectedT) < 1e-9);
  });

  it('captures closely spaced modal cross-correlation in CQC vs SRSS', () => {
    // Self-correlation is identically 1
    assert.ok(Math.abs(cqcCorrelationCoefficient(2.0, 2.0, 0.05, 0.05) - 1) < 1e-12);

    // Closely spaced modes (f1 = 2.0 Hz, f2 = 2.05 Hz, zeta = 5%) with opposite-signed responses:
    // CQC significantly reduces combined peak compared to SRSS; same-signed responses increase it!
    const sameSign = combineModalResponses([
      { frequencyHz: 2.0, dampingRatio: 0.05, response: 100 },
      { frequencyHz: 2.05, dampingRatio: 0.05, response: 100 },
    ]);
    const oppSign = combineModalResponses([
      { frequencyHz: 2.0, dampingRatio: 0.05, response: 100 },
      { frequencyHz: 2.05, dampingRatio: 0.05, response: -100 },
    ]);

    assert.ok(sameSign.maxOffDiagonalCorrelation > 0.9);
    assert.ok(sameSign.cqc > sameSign.srss * 1.35);
    assert.ok(sameSign.cqc <= sameSign.abssum + 1e-9);
    assert.ok(oppSign.cqc < oppSign.srss * 0.45);
  });
});
