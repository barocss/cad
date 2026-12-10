import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeLaserCavityThreshold } from '../dist/index.js';

describe('Wave 82-4: Laser Cavity Threshold Gain, Optimal Coupling & Schawlow-Townes (#2754)', () => {
  const ndYagCavity = {
    lasingWavelengthNm: 1064,
    pumpWavelengthNm: 808,
    gainLengthM: 0.05,
    cavityLengthM: 0.25,
    effectiveRefractiveIndex: 1.2,
    internalLossPerM: 0.2,
    rearMirrorReflectivity: 0.999,
    outputCouplerReflectivity: 0.9,
    saturationIntensityWPerM2: 2.9e7,
    modeAreaM2: 1e-6,
    absorbedPumpPowerW: 15,
    modeOverlapEfficiency: 0.85,
  };

  it('computes Nd:YAG cavity FSR, threshold pump power, slope efficiency, CW output & linewidth', () => {
    const res = analyzeLaserCavityThreshold(ndYagCavity);

    assert.ok(Math.abs(res.quantumDefectEfficiency - 808 / 1064) < 1e-9);
    assert.ok(res.freeSpectralRangeMhz > 495 && res.freeSpectralRangeMhz < 505);
    assert.ok(res.photonLifetimeNs > 10 && res.photonLifetimeNs < 25);
    assert.equal(res.isAboveThreshold, true);
    assert.ok(res.thresholdPumpPowerW > 1 && res.thresholdPumpPowerW < 5);
    assert.ok(res.slopeEfficiency > 0.45 && res.slopeEfficiency < 0.65);
    assert.ok(res.outputOpticalPowerW > 5 && res.outputOpticalPowerW < 10);
    assert.ok(res.optimalOutputCouplerReflectivity > 0.7 && res.optimalOutputCouplerReflectivity < 0.95);
    assert.ok(res.schawlowTownesLinewidthHz !== null && res.schawlowTownesLinewidthHz > 0 && res.schawlowTownesLinewidthHz < 1);
  });

  it('reports zero output below threshold and achieves higher CW output near optimal coupling', () => {
    const below = analyzeLaserCavityThreshold({
      ...ndYagCavity,
      absorbedPumpPowerW: 1.0,
    });
    const base = analyzeLaserCavityThreshold(ndYagCavity);
    const overCoupled = analyzeLaserCavityThreshold({
      ...ndYagCavity,
      outputCouplerReflectivity: 0.35, // excessive output loss raises threshold dramatically
    });
    const optimalCoupled = analyzeLaserCavityThreshold({
      ...ndYagCavity,
      outputCouplerReflectivity: base.optimalOutputCouplerReflectivity,
    });

    assert.equal(below.isAboveThreshold, false);
    assert.equal(below.outputOpticalPowerW, 0);
    assert.equal(below.schawlowTownesLinewidthHz, null);

    assert.ok(overCoupled.thresholdPumpPowerW > base.thresholdPumpPowerW * 5);
    assert.ok(optimalCoupled.outputOpticalPowerW >= base.outputOpticalPowerW - 1e-6);

    assert.throws(() =>
      analyzeLaserCavityThreshold({ ...ndYagCavity, pumpWavelengthNm: 1200 })
    );
  });
});
