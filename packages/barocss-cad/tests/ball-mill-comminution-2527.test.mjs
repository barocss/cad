import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeMillCriticalSpeedRpm,
  analyzeBondBallMill,
} from '../dist/index.js';

test('Bond ball mill comminution specific energy, critical speed, Rowland EF factors, and pinion power', () => {
  // 4.5 m ID ball mill critical speed = 42.305 / sqrt(4.5) = 19.94 RPM
  const nc = computeMillCriticalSpeedRpm(4.5);
  assert.ok(Math.abs(nc - 42.305 / Math.sqrt(4.5)) < 0.02);

  // Copper ore: Wi = 14 kWh/t, F80 = 3000 um -> P80 = 100 um, 150 t/hr, 4.8 m x 7.5 m overflow ball mill
  const mill = analyzeBondBallMill({
    bondWorkIndexKWhPerTonne: 14.0,
    feedP80Um: 3000,
    productP80Um: 100,
    throughputTonnesPerHr: 150,
    millDiameterInsideLinersM: 4.8,
    millEffectiveLengthM: 7.5,
    fractionCriticalSpeed: 0.74,
    ballChargeFillingFraction: 0.36,
    circuitMode: 'wet-closed',
  });

  // Base Bond energy = 10 * 14 * (1/10 - 1/sqrt(3000)) = 11.444 kWh/t
  const expectedBase = 10 * 14 * (1 / Math.sqrt(100) - 1 / Math.sqrt(3000));
  assert.ok(Math.abs(mill.baseBondEnergyKWhPerTonne - expectedBase) < 1e-9);
  assert.equal(mill.rowlandEF1Dry, 1.0);
  assert.equal(mill.rowlandEF3Diameter, 0.914); // D >= 3.81 m floor
  assert.ok(mill.requiredPinionPowerKW > 1400 && mill.requiredPinionPowerKW < 1800);
  assert.ok(mill.ballChargeMassTonnes > 200 && mill.ballChargeMassTonnes < 260);
  assert.ok(mill.millPowerDrawCapacityKW > mill.requiredPinionPowerKW);
  assert.equal(mill.millSizeAdequate, true);
  // Bond make-up ball size for 3 mm (3000 um) feed ≈ 37.55 mm (~1.5 inch balls)
  assert.ok(mill.recommendedMakeUpBallDiaMM > 32 && mill.recommendedMakeUpBallDiaMM < 44);

  // Dry open-circuit grinding incurs 1.3 * 1.2 = 1.56x higher specific energy!
  const dryOpen = analyzeBondBallMill({
    bondWorkIndexKWhPerTonne: 14.0,
    feedP80Um: 3000,
    productP80Um: 100,
    throughputTonnesPerHr: 150,
    millDiameterInsideLinersM: 4.8,
    millEffectiveLengthM: 7.5,
    circuitMode: 'dry-open',
  });
  assert.ok(Math.abs(dryOpen.adjustedSpecificEnergyKWhPerTonne / mill.adjustedSpecificEnergyKWhPerTonne - 1.56) < 1e-9);
});
