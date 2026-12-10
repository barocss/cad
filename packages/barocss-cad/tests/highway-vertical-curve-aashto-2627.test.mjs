import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeStoppingSightDistanceM,
  analyzeHighwayVerticalCurveAashto,
} from '../dist/index.js';

test('AASHTO Green Book Stopping Sight Distance matches textbook 100 km/h table value (~183 m)', () => {
  // V = 100 km/h, t_r = 2.5 s, a = 3.4 m/s^2, G = 0% -> 69.5 + 113.6 = 183.1 m (AASHTO Table 3-1: 185 m rounded)
  const ssd100 = computeStoppingSightDistanceM({ designSpeedKmh: 100 });
  assert.ok(Math.abs(ssd100 - 183.1) < 1.0);

  // Downhill (-5%) increases stopping distance compared to level grade
  const ssdDownhill = computeStoppingSightDistanceM({
    designSpeedKmh: 100,
    gradePct: -5,
  });
  assert.ok(ssdDownhill > ssd100 + 15);
});

test('Crest & sag vertical curves match AASHTO K-values and exact parabolic turning points', () => {
  // 100 km/h crest vertical curve from +3.0% to -2.0% (A = 5.0%), PVI at sta 1000 m, elev 120 m
  // AASHTO K_crest at 100 km/h = 183.1^2 / 658 = 51.0 m/% -> L_min = 255 m
  const crest = analyzeHighwayVerticalCurveAashto({
    designSpeedKmh: 100,
    grade1Pct: 3.0,
    grade2Pct: -2.0,
    pviStationM: 1000,
    pviElevationM: 120,
    curveLengthM: 300,
  });
  assert.equal(crest.curveType, 'crest');
  assert.equal(crest.passesAashtoSightCriteria, true);
  assert.ok(Math.abs(crest.minKValueMPerPct - 51.0) < 0.8);
  // High point x_turn = -3.0 * 300 / (-5.0) = 180 m from PVC (sta 850 + 180 = 1030 m)
  assert.ok(Math.abs(crest.turningPointStationM - 1030) < 1e-9);
  // Mid-curve external offset E = A*L/800 = 5 * 300 / 800 = 1.875 m
  assert.ok(Math.abs(crest.midCurveOffsetM - 1.875) < 1e-9);

  // 100 km/h sag vertical curve from -3.0% to +2.0% (A = 5.0%), K_sag ~ 183.1^2 / (120 + 3.5*183.1) = 44.1 m/%
  const sag = analyzeHighwayVerticalCurveAashto({
    designSpeedKmh: 100,
    grade1Pct: -3.0,
    grade2Pct: 2.0,
    curveLengthM: 250,
  });
  assert.equal(sag.curveType, 'sag');
  assert.equal(sag.passesAashtoSightCriteria, true);
  assert.ok(Math.abs(sag.minKValueMPerPct - 44.1) < 1.0);
  assert.ok(sag.turningPointStationM !== null);
});
