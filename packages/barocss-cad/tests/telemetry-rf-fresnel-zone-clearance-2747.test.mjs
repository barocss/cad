import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeKnifeEdgeDiffractionLossDb,
  analyzeRfFresnelClearance,
} from '../dist/index.js';

describe('Wave 81-4: Microwave RF Link Fresnel Zone Clearance & ITU-R P.526 Diffraction (#2747)', () => {
  it('computes exact 1st Fresnel radius, Earth bulge, grazing 6 dB knife-edge loss, and FSPL', () => {
    // Theoretical knife-edge grazing (v = 0) loss ~ 6.03 dB; clear (v = -1) = 0 dB
    assert.ok(Math.abs(computeKnifeEdgeDiffractionLossDb(0) - 6.03) < 0.1);
    assert.equal(computeKnifeEdgeDiffractionLossDb(-1.0), 0);

    // 20 km link at 6 GHz, mid-path obstacle at d1 = 10 km, k = 4/3 -> bulge = 5.886 m
    const clearLink = analyzeRfFresnelClearance({
      frequencyGhz: 6.0,
      totalDistanceKm: 20,
      obstacleDistanceFromTxKm: 10,
      txAntennaElevationM: 120,
      rxAntennaElevationM: 120,
      obstacleElevationM: 90,
      earthRadiusFactorK: 4 / 3,
    });

    assert.ok(Math.abs(clearLink.earthBulgeM - 100 / (12.742 * (4 / 3))) < 1e-4);
    assert.ok(clearLink.firstFresnelRadiusM > 15 && clearLink.firstFresnelRadiusM < 17);
    assert.ok(clearLink.fresnelClearanceRatio > 1.0);
    assert.equal(clearLink.meetsFresnelClearance, true);
    assert.equal(clearLink.knifeEdgeDiffractionLossDb, 0);
    assert.equal(clearLink.additionalSymmetricalTowerHeightM, 0);
    assert.ok(clearLink.freeSpacePathLossDb > 133 && clearLink.freeSpacePathLossDb < 135);
  });

  it('detects sub-refractive k=2/3 obstruction, computes diffraction loss, and sizes tower height extension', () => {
    const obstructed = analyzeRfFresnelClearance({
      frequencyGhz: 6.0,
      totalDistanceKm: 20,
      obstacleDistanceFromTxKm: 10,
      txAntennaElevationM: 120,
      rxAntennaElevationM: 120,
      obstacleElevationM: 112,
      earthRadiusFactorK: 2 / 3, // severe sub-refraction doubles earth bulge to ~11.8 m!
    });

    assert.equal(obstructed.meetsFresnelClearance, false);
    assert.ok(obstructed.netClearanceM < 0);
    assert.ok(obstructed.diffractionParameterV > 0);
    assert.ok(obstructed.knifeEdgeDiffractionLossDb > 8);
    assert.ok(obstructed.totalPathLossDb > obstructed.freeSpacePathLossDb + 8);
    assert.ok(obstructed.additionalSymmetricalTowerHeightM > 10);

    // Raising both towers by additionalSymmetricalTowerHeightM exactly achieves 60% Fresnel clearance
    const raised = analyzeRfFresnelClearance({
      frequencyGhz: 6.0,
      totalDistanceKm: 20,
      obstacleDistanceFromTxKm: 10,
      txAntennaElevationM: 120 + obstructed.additionalSymmetricalTowerHeightM,
      rxAntennaElevationM: 120 + obstructed.additionalSymmetricalTowerHeightM,
      obstacleElevationM: 112,
      earthRadiusFactorK: 2 / 3,
    });
    assert.equal(raised.meetsFresnelClearance, true);
    assert.ok(Math.abs(raised.fresnelClearanceRatio - 0.6) < 1e-6);

    assert.throws(() =>
      analyzeRfFresnelClearance({
        frequencyGhz: 6,
        totalDistanceKm: 20,
        obstacleDistanceFromTxKm: 20,
        txAntennaElevationM: 100,
        rxAntennaElevationM: 100,
        obstacleElevationM: 80,
      })
    );
  });
});
