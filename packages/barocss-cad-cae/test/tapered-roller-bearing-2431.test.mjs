import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  iso281ReliabilityFactor,
  evaluatePairedTaperedRollerBearings,
} from '../src/index.ts';

describe('Wave 29 Item 4 (#2431) — ISO 281 Paired Tapered Roller Bearing System', () => {
  const brg30208 = {
    dynamicRatingC_N: 73500,
    staticRatingC0_N: 68000,
    factorE: 0.37,
    factorY: 1.6,
    factorY0: 0.9,
    pressureCenterOffsetMM: 16,
  };

  it('routes induced axial forces and external thrust per ISO 281 / SKF cases', () => {
    // Symmetric bearings: FrA = 6000 N (FiA = 1875 N), FrB = 10000 N (FiB = 3125 N), Ka = +2500 N toward A
    // Since FiB + Ka = 5625 >= FiA = 1875 => FaB = 3125 N, FaA = 5625 N
    const resO = evaluatePairedTaperedRollerBearings({
      arrangement: 'back-to-back-O',
      bearingA: { ...brg30208, radialLoadN: 6000 },
      bearingB: { ...brg30208, radialLoadN: 10000 },
      externalAxialLoadN: 2500,
      speedRpm: 1200,
      centerSpacingMM: 120,
    });

    assert.equal(resO.effectiveLoadCenterSpreadMM, 152);
    assert.ok(Math.abs(resO.bearingA.inducedAxialLoadN - 1875) < 1e-6);
    assert.ok(Math.abs(resO.bearingB.inducedAxialLoadN - 3125) < 1e-6);
    assert.ok(Math.abs(resO.bearingB.actualAxialLoadN - 3125) < 1e-6);
    assert.ok(Math.abs(resO.bearingA.actualAxialLoadN - 5625) < 1e-6);
    // Equilibrium check: FaA - FaB == Ka
    assert.ok(Math.abs(resO.bearingA.actualAxialLoadN - resO.bearingB.actualAxialLoadN - 2500) < 1e-6);

    // Bearing A: FaA/FrA = 5625/6000 = 0.9375 > e=0.37 => P_A = 0.4*6000 + 1.6*5625 = 11400 N
    assert.equal(resO.bearingA.axiallyLoaded, true);
    assert.ok(Math.abs(resO.bearingA.equivalentDynamicLoadN - 11400) < 1e-6);
    // Bearing B: FaB/FrB = 3125/10000 = 0.3125 <= e=0.37 => P_B = FrB = 10000 N
    assert.equal(resO.bearingB.axiallyLoaded, false);
    assert.ok(Math.abs(resO.bearingB.equivalentDynamicLoadN - 10000) < 1e-6);

    // Bearing A has higher equivalent load => shorter life => governs
    assert.equal(resO.governingBearing, 'A');
    assert.ok(resO.systemL10hHours < resO.bearingA.l10hHours);
    assert.ok(resO.minStaticSafetyFactor > 5);
  });

  it('handles SKF Case 1c where large induced load on A overrides small external Ka', () => {
    // FrA = 12000 N (FiA = 3750 N), FrB = 4000 N (FiB = 1250 N), Ka = +1000 N
    // FiB + Ka = 2250 < FiA = 3750 => FaA = 3750 N, FaB = 3750 - 1000 = 2750 N
    const resX = evaluatePairedTaperedRollerBearings({
      arrangement: 'face-to-face-X',
      bearingA: { ...brg30208, radialLoadN: 12000 },
      bearingB: { ...brg30208, radialLoadN: 4000 },
      externalAxialLoadN: 1000,
      speedRpm: 1500,
      centerSpacingMM: 120,
      reliability: 0.95,
    });

    assert.equal(resX.effectiveLoadCenterSpreadMM, 88);
    assert.ok(Math.abs(resX.bearingA.actualAxialLoadN - 3750) < 1e-6);
    assert.ok(Math.abs(resX.bearingB.actualAxialLoadN - 2750) < 1e-6);
    assert.ok(resX.reliabilityFactorA1 > 0.6 && resX.reliabilityFactorA1 < 0.66);
    assert.ok(resX.systemLnahHours < resX.systemL10hHours);
  });

  it('validates reliability bounds and X-arrangement negative spread rejection', () => {
    assert.equal(iso281ReliabilityFactor(0.9), 1.0);
    assert.throws(() => iso281ReliabilityFactor(0.99999), /reliability/i);
    assert.throws(
      () =>
        evaluatePairedTaperedRollerBearings({
          arrangement: 'face-to-face-X',
          bearingA: { ...brg30208, radialLoadN: 5000 },
          bearingB: { ...brg30208, radialLoadN: 5000 },
          externalAxialLoadN: 0,
          speedRpm: 1000,
          centerSpacingMM: 20, // < 16 + 16 = 32
        }),
      /Effective load-center spread/i,
    );
  });

  it('matches ISO 281:2007 Table 1 a_1 reliability factors and rejects NaN loads instead of silently dropping bearings (#5196)', () => {
    // ISO 281:2007 Table 1: a1(0.95)=0.64, a1(0.99)=0.25, a1(0.999)=0.093
    assert.ok(Math.abs(iso281ReliabilityFactor(0.95) - 0.64) < 0.005, `a1(0.95)=${iso281ReliabilityFactor(0.95)}`);
    assert.ok(Math.abs(iso281ReliabilityFactor(0.99) - 0.25) < 0.005, `a1(0.99)=${iso281ReliabilityFactor(0.99)}`);
    assert.ok(Math.abs(iso281ReliabilityFactor(0.999) - 0.093) < 0.002, `a1(0.999)=${iso281ReliabilityFactor(0.999)}`);

    assert.throws(
      () =>
        evaluatePairedTaperedRollerBearings({
          arrangement: 'back-to-back-O',
          bearingA: { ...brg30208, radialLoadN: Number.NaN },
          bearingB: { ...brg30208, radialLoadN: 5000 },
          externalAxialLoadN: 0,
          speedRpm: 1200,
          centerSpacingMM: 120,
        }),
      RangeError,
    );
    assert.throws(
      () =>
        evaluatePairedTaperedRollerBearings({
          arrangement: 'back-to-back-O',
          bearingA: { ...brg30208, radialLoadN: 5000 },
          bearingB: { ...brg30208, radialLoadN: 5000 },
          externalAxialLoadN: Number.NaN,
          speedRpm: 1200,
          centerSpacingMM: 120,
        }),
      RangeError,
    );
  });
});
