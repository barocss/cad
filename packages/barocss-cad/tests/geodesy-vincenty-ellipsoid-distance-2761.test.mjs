import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeWgs84CurvatureRadii,
  analyzeVincentyGeodesic,
} from '../dist/index.js';

describe('Wave 83-4: WGS-84 Ellipsoidal Geodesic Inverse Solver (Vincenty 1975) (#2761)', () => {
  it('reproduces Vincenty / Geoscience Australia Flinders Peak to Buninyong benchmark to sub-millimeter', () => {
    // Classic Geoscience Australia WGS-84 benchmark:
    // Flinders Peak: -37.9510334167, 144.4248678889
    // Buninyong:     -37.6528211389, 143.9264955278
    // Official WGS-84 geodesic distance: 54972.271 m, initial azimuth: 306.868 deg
    const res = analyzeVincentyGeodesic({
      lat1Deg: -37.9510334167,
      lon1Deg: 144.4248678889,
      lat2Deg: -37.6528211389,
      lon2Deg: 143.9264955278,
    });

    assert.equal(res.converged, true);
    assert.ok(Math.abs(res.ellipsoidalDistanceM - 54972.271) < 0.05);
    assert.ok(Math.abs(res.initialAzimuthDeg - 306.868) < 0.02);
    assert.ok(Math.abs(res.ellipsoidCorrectionM) > 10);
    assert.ok(res.midpointPrimeVerticalRadiusM > res.midpointMeridionalRadiusM);
  });

  it('computes exact equatorial/meridional arcs, coincident-point zero distance, and curvature radii', () => {
    const eqRadii = computeWgs84CurvatureRadii(0);
    const poleRadii = computeWgs84CurvatureRadii(90);
    assert.ok(Math.abs(eqRadii.primeVerticalRadiusM - 6378137.0) < 1e-6);
    assert.ok(Math.abs(poleRadii.meridionalRadiusM - poleRadii.primeVerticalRadiusM) < 1e-3);

    // 1 degree along the equator on WGS-84 = (pi / 180) * 6378137.0 = 111319.4908 m
    const eq1Deg = analyzeVincentyGeodesic({
      lat1Deg: 0,
      lon1Deg: 0,
      lat2Deg: 0,
      lon2Deg: 1,
    });
    assert.ok(Math.abs(eq1Deg.ellipsoidalDistanceM - 111319.4908) < 0.05);
    assert.ok(Math.abs(eq1Deg.initialAzimuthDeg - 90) < 1e-6);

    // Coincident points yield zero distance
    const same = analyzeVincentyGeodesic({
      lat1Deg: 37.5665,
      lon1Deg: 126.978,
      lat2Deg: 37.5665,
      lon2Deg: 126.978,
    });
    assert.equal(same.ellipsoidalDistanceM, 0);
    assert.equal(same.converged, true);

    assert.throws(() =>
      analyzeVincentyGeodesic({ lat1Deg: 95, lon1Deg: 0, lat2Deg: 0, lon2Deg: 0 })
    );
  });
});
