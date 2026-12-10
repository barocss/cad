import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeScsCurveNumberRunoffMm,
  analyzeHydrologyScsCn,
} from '../dist/index.js';

test('SCS Curve Number yields zero runoff when P <= Ia and exact textbook runoff for CN=80, P=100 mm', () => {
  // CN = 80 -> S = 25400/80 - 254 = 63.5 mm, Ia = 12.7 mm
  const dry = computeScsCurveNumberRunoffMm(10, 80);
  assert.equal(dry.directRunoffDepthMm, 0);

  const storm = computeScsCurveNumberRunoffMm(100, 80);
  assert.ok(Math.abs(storm.potentialRetentionSMm - 63.5) < 1e-9);
  assert.ok(Math.abs(storm.initialAbstractionIaMm - 12.7) < 1e-9);
  const expectedQ = Math.pow(100 - 12.7, 2) / (100 - 12.7 + 63.5);
  assert.ok(Math.abs(storm.directRunoffDepthMm - expectedQ) < 1e-9);
});

test('2.5 km2 urbanizing catchment preserves exact triangular hydrograph volume & computes TR-55 detention storage', () => {
  const res = analyzeHydrologyScsCn({
    watershedAreaKm2: 2.5,
    curveNumberCn: 82,
    rainfallDepthMm: 120,
    flowPathLengthM: 1800,
    averageSlopeMPerM: 0.02,
    detentionOutflowRatio: 0.45,
  });

  // Exact triangular unit hydrograph volume conservation: 0.5 * Qp * Tb * 3600 == totalRunoffVolumeM3
  const hydrographVolM3 = 0.5 * res.peakDischargeM3PerS * res.hydrographBaseTimeHours * 3600;
  assert.ok(Math.abs(hydrographVolM3 - res.totalRunoffVolumeM3) / res.totalRunoffVolumeM3 < 1e-9);
  assert.ok(res.timeOfConcentrationMin > 20 && res.timeOfConcentrationMin < 40);
  assert.ok(res.peakDischargeM3PerS > 50 && res.peakDischargeM3PerS < 150);
  assert.ok(res.detentionStorageRatio > 0.25 && res.detentionStorageRatio < 0.4);
  assert.ok(res.requiredDetentionVolumeM3 > 0 && res.requiredDetentionVolumeM3 < res.totalRunoffVolumeM3);
});
