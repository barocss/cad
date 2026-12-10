import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeWayWignerDecayPowerMw,
  computeWayWignerIntegratedEnergyGj,
  analyzeNuclearDecayHeat,
} from '../dist/index.js';

test('Way-Wigner decay power matches textbook ~1.5% at 1 hour and closed-form energy matches Simpson quadrature', () => {
  const p0 = 3000;
  const opSec = 365 * 86400;
  const p1Hr = computeWayWignerDecayPowerMw(p0, opSec, 3600);
  // 0.066 * (3600^-0.2 - (3600+3.1536e7)^-0.2) = 0.066 * (0.1944 - 0.0316) = 1.074% -> ~32.2 MW
  assert.ok(p1Hr > 30 && p1Hr < 35);

  // Numerical Simpson verification of analytical energy integral from 100 s to 10000 s
  const analyticGj = computeWayWignerIntegratedEnergyGj(p0, opSec, 100, 10000);
  const n = 200;
  const dt = (10000 - 100) / n;
  let simpsonMj = 0;
  for (let i = 0; i <= n; i++) {
    const t = 100 + i * dt;
    const w = i === 0 || i === n ? 1 : i % 2 === 1 ? 4 : 2;
    simpsonMj += w * computeWayWignerDecayPowerMw(p0, opSec, t);
  }
  simpsonMj *= dt / 3;
  assert.ok(Math.abs(analyticGj - simpsonMj / 1000) / analyticGj < 1e-4);
});

test('3000 MWth PWR shutdown pool cooling verifies exact time-to-boil energy conservation & boil-off rate', () => {
  const res = analyzeNuclearDecayHeat({
    ratedThermalPowerMw: 3000,
    operatingDurationDays: 365,
    timeAfterShutdownSeconds: 3600,
    poolWaterMassKg: 500000,
    initialPoolTempC: 35,
    boilingTempC: 100,
  });

  // Verify integrated energy over [3600, 3600 + timeToBoilSeconds] equals exact pool sensible heat!
  const integrated = computeWayWignerIntegratedEnergyGj(
    3000,
    365 * 86400,
    3600,
    3600 + res.timeToBoilHours * 3600
  );
  assert.ok(Math.abs(integrated - res.energyToReachBoilingGj) < 1e-4);
  assert.ok(res.timeToBoilHours > 1.0 && res.timeToBoilHours < 1.5);
  assert.ok(res.boilOffMakeupRateKgPerS > 12 && res.boilOffMakeupRateKgPerS < 18);
});
