import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateLaserCuttingOptics } from '../dist/index.js';

describe('Wave 37 Item 3 (#2481) — Industrial Laser Cutting & Gaussian Beam Focus Optics', () => {
  it('computes ISO 11146 spot diameter, Rayleigh range, irradiance & cutting speed for 3 kW fiber laser', () => {
    // 3 kW 1070 nm fiber laser, M^2 = 3.5, Dc = 20 mm, f = 150 mm, 6 mm mild steel
    // d0 = 4 * 3.5 * 1.07e-3 * 150 / (pi * 20) = 0.03576 mm = 35.8 um? Wait: 4*3.5*1.07e-3*150/(pi*20) = 2.247 / 62.83 = 0.03576 mm
    const res = evaluateLaserCuttingOptics({
      laserPowerW: 3000,
      wavelengthNm: 1070,
      beamQualityM2: 3.5,
      collimatedBeamDiameterMM: 20,
      focalLengthMM: 150,
      material: 'mild-steel',
      plateThicknessMM: 6,
      kerfWidthMM: 0.18,
    });

    assert.equal(res.fNumber, 7.5);
    assert.ok(Math.abs(res.focusedSpotDiameterUm - 35.76) < 0.2, `d0=${res.focusedSpotDiameterUm}`);
    assert.ok(res.rayleighRangeMM > 0.2 && res.rayleighRangeMM < 0.5, `zR=${res.rayleighRangeMM}`);
    assert.ok(res.peakIrradianceWPerCm2 > 1e8);
    // P_abs = 0.42 * 3000 = 1260 W; Ev * w * t = 10.5 * 0.18 * 6 = 11.34 J/mm -> v ~ 111 mm/s (~6.7 m/min)
    assert.ok(res.estimatedCutSpeedMPerMin > 5 && res.estimatedCutSpeedMPerMin < 9, `v=${res.estimatedCutSpeedMPerMin}`);
  });

  it('shows CO2 10.6 um laser cuts acrylic far faster than 1 um fiber due to absorptivity', () => {
    const co2 = evaluateLaserCuttingOptics({
      laserPowerW: 150,
      wavelengthNm: 10600,
      beamQualityM2: 1.2,
      collimatedBeamDiameterMM: 12,
      focalLengthMM: 63.5,
      material: 'acrylic',
      plateThicknessMM: 5,
      kerfWidthMM: 0.2,
    });
    const fiber = evaluateLaserCuttingOptics({
      laserPowerW: 150,
      wavelengthNm: 1070,
      beamQualityM2: 1.2,
      collimatedBeamDiameterMM: 12,
      focalLengthMM: 63.5,
      material: 'acrylic',
      plateThicknessMM: 5,
      kerfWidthMM: 0.2,
    });

    assert.ok(co2.focusedSpotDiameterUm > fiber.focusedSpotDiameterUm * 9);
    assert.ok(co2.estimatedCutSpeedMMPerS > fiber.estimatedCutSpeedMMPerS * 5);
  });

  it('rejects unphysical M^2 < 1.0', () => {
    assert.throws(
      () =>
        evaluateLaserCuttingOptics({
          laserPowerW: 1000,
          wavelengthNm: 1070,
          beamQualityM2: 0.8,
          collimatedBeamDiameterMM: 20,
          focalLengthMM: 150,
          material: 'mild-steel',
          plateThicknessMM: 3,
        }),
      /beamQualityM2/,
    );
  });
});
