import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeAsce7ExposureKz,
  computeAsce7ElevationFactorKe,
  computeWindVelocityPressure,
  computeMwfrsExternalCp,
  analyzeBuildingWindLoadAsce7,
} from '../dist/index.js';

test('ASCE 7-22 exposure K_z, elevation K_e, and velocity pressure q_z', () => {
  // At 15 m height, Exposure D > Exposure C > Exposure B
  const kzB = computeAsce7ExposureKz(15, 'B');
  const kzC = computeAsce7ExposureKz(15, 'C');
  const kzD = computeAsce7ExposureKz(15, 'D');
  assert.ok(kzB > 0.70 && kzB < 0.85);
  assert.ok(kzC > 1.05 && kzC < 1.15);
  assert.ok(kzD > 1.25 && kzD < 1.35);
  assert.ok(kzD > kzC && kzC > kzB);

  // Sea level Ke = 1.0, Denver (1600 m) Ke = exp(-0.000119 * 1600) ≈ 0.8266
  assert.equal(computeAsce7ElevationFactorKe(0), 1.0);
  const keDenver = computeAsce7ElevationFactorKe(1600);
  assert.ok(Math.abs(keDenver - Math.exp(-0.000119 * 1600)) < 1e-9);

  // V = 50 m/s, z = 15 m, Exposure C, Kzt = 1.0, Kd = 0.85, sea level:
  // q_z = 0.613 * kzC * 1.0 * 0.85 * 1.0 * 2500
  const qRes = computeWindVelocityPressure({
    basicWindSpeedMPerS: 50,
    heightM: 15,
    exposure: 'C',
  });
  const expectedQz = 0.613 * kzC * 0.85 * 2500;
  assert.ok(Math.abs(qRes.velocityPressurePa - expectedQz) < 1e-6);
});

test('ASCE 7-22 MWFRS Cp interpolation and full building lateral shear & overturning moment', () => {
  // Leeward Cp depends on L/B: -0.5 for L/B<=1, -0.3 at L/B=2, -0.2 for L/B>=4
  assert.equal(computeMwfrsExternalCp(20, 25, 12, 0).leewardWallCp, -0.5);
  assert.ok(Math.abs(computeMwfrsExternalCp(40, 20, 12, 0).leewardWallCp - -0.3) < 1e-9);
  assert.equal(computeMwfrsExternalCp(100, 20, 12, 0).leewardWallCp, -0.2);

  // 30 m wide x 20 m deep x 24 m tall enclosed flat-roof building, V = 55 m/s, Exposure C
  const wind = analyzeBuildingWindLoadAsce7({
    basicWindSpeedMPerS: 55,
    exposure: 'C',
    enclosure: 'enclosed',
    widthPerpendicularBM: 30,
    lengthParallelLM: 20,
    meanRoofHeightM: 24,
    roofSlopeDeg: 0,
    verticalSlices: 24,
  });

  assert.equal(wind.slices.length, 24);
  assert.equal(wind.internalPressureCoeffGCpi, 0.18);
  assert.equal(wind.windwardWallCp, 0.8);
  assert.equal(wind.leewardWallCp, -0.5);

  // Windward external pressure increases monotonically with height above z_min
  assert.ok(wind.slices[23].windwardExternalPa > wind.slices[0].windwardExternalPa);
  // Resultant centroid must be slightly above mid-height (h/2 = 12 m) due to rising windward profile
  assert.ok(wind.resultantHeightM > 12.0 && wind.resultantHeightM < 13.5);
  // Total base shear = sum of slice forces, overturning moment = baseShear * resultantHeight
  assert.ok(wind.baseShearN > 1.2e6 && wind.baseShearN < 2.2e6);
  assert.ok(Math.abs(wind.baseOverturningMomentNM - wind.baseShearN * wind.resultantHeightM) < 1e-3);
  // Flat roof experiences strong upward suction (negative pressure)
  assert.ok(wind.peakRoofUpliftPressurePa < -1500);
  assert.ok(wind.totalRoofUpliftForceN > 8e5);

  // Partially enclosed building has much higher internal pressure (+/- 0.55), increasing roof uplift
  const partial = analyzeBuildingWindLoadAsce7({
    basicWindSpeedMPerS: 55,
    exposure: 'C',
    enclosure: 'partially-enclosed',
    widthPerpendicularBM: 30,
    lengthParallelLM: 20,
    meanRoofHeightM: 24,
    roofSlopeDeg: 0,
    verticalSlices: 24,
  });
  assert.equal(partial.internalPressureCoeffGCpi, 0.55);
  assert.ok(partial.peakRoofUpliftPressurePa < wind.peakRoofUpliftPressurePa);
  // Internal pressures cancel in net total lateral shear!
  assert.ok(Math.abs(partial.baseShearN - wind.baseShearN) < 1e-6);
});
