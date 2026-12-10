import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeRockSlopePlanarHoek } from '../dist/index.js';

describe('Wave 79-1: Hoek & Bray (1981) Planar Rock Slope Sliding Stability (#2736)', () => {
  const baseBench = {
    slopeHeightM: 30,
    slopeFaceAngleDeg: 65,
    failurePlaneAngleDeg: 35,
    rockUnitWeightKnPerM3: 26,
    jointCohesionKpa: 90,
    jointFrictionAngleDeg: 32,
    tensionCrackDepthM: 8,
    waterDepthInCrackM: 0,
  };

  it('computes dry planar bench block weight, resisting/driving forces, and FS accurately', () => {
    const dry = analyzeRockSlopePlanarHoek(baseBench);

    assert.ok(dry.slidingPlaneAreaM2PerM > 35 && dry.slidingPlaneAreaM2PerM < 42);
    assert.ok(dry.blockWeightKnPerM > 8000);
    assert.equal(dry.crackWaterThrustKnPerM, 0);
    assert.equal(dry.baseWaterUpliftKnPerM, 0);
    assert.ok(dry.factorOfSafety > 1.2);
    assert.ok(Math.abs(dry.optimalBoltPlungeAngleDeg - (32 - 35)) < 1e-9);
  });

  it('reduces FS under water-filled tension crack & seismic k_h, and sizes stabilizing rockbolts', () => {
    const dry = analyzeRockSlopePlanarHoek(baseBench);
    const wetSeismic = analyzeRockSlopePlanarHoek({
      ...baseBench,
      waterDepthInCrackM: 6,
      seismicCoeffKh: 0.15,
      targetFactorOfSafety: 1.5,
    });

    assert.ok(wetSeismic.crackWaterThrustKnPerM > 150);
    assert.ok(wetSeismic.baseWaterUpliftKnPerM > 1000);
    assert.ok(wetSeismic.factorOfSafety < dry.factorOfSafety);
    assert.equal(wetSeismic.isSlopeStable, false);
    assert.ok(wetSeismic.requiredAdditionalBoltForceKnPerM > 0);

    // Applying the exact required rockbolt force brings FS right to targetFactorOfSafety = 1.5
    const reinforced = analyzeRockSlopePlanarHoek({
      ...baseBench,
      waterDepthInCrackM: 6,
      seismicCoeffKh: 0.15,
      targetFactorOfSafety: 1.5,
      rockboltForceKnPerM: wetSeismic.requiredAdditionalBoltForceKnPerM,
    });
    assert.ok(Math.abs(reinforced.factorOfSafety - 1.5) < 1e-6);
    assert.equal(reinforced.isSlopeStable, true);

    assert.throws(() =>
      analyzeRockSlopePlanarHoek({ ...baseBench, failurePlaneAngleDeg: 70 })
    );
  });
});
