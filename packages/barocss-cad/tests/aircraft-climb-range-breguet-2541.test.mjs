import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeAircraftPerformance } from '../dist/index.js';

test('narrowbody turbofan jet Breguet range, L/D max, climb and takeoff roll', () => {
  const res = analyzeAircraftPerformance({
    propulsion: 'turbofan-jet',
    wingAreaM2: 125,
    aspectRatio: 9.5,
    oswaldEfficiency: 0.82,
    zeroLiftDragCD0: 0.02,
    takeoffMassKg: 75000,
    cruiseFuelMassKg: 18000,
    cruiseSpeedMPerS: 230, // ~M0.78 at 11 km
    cruiseAirDensityKgPerM3: 0.364,
    specificFuelConsumptionSI: 1.6e-5, // kg/(N*s)
    maxTakeoffThrustOrPowerSI: 240000, // 2 x 120 kN
    maxLiftCoeffCLMax: 2.2,
  });

  // k = 1 / (pi * 9.5 * 0.82) ≈ 0.04086; (L/D)_max = 1 / (2*sqrt(0.02*k)) ≈ 17.49
  assert.ok(Math.abs(res.inducedDragFactorK - 0.04086) < 0.001);
  assert.ok(Math.abs(res.maxLiftToDragRatio - 17.49) < 0.2);
  // Narrowbody jet range with 24% fuel fraction ~ 5000-7500 km
  assert.ok(res.breguetRangeKm > 4500 && res.breguetRangeKm < 8000);
  assert.ok(res.breguetEnduranceHr > 6 && res.breguetEnduranceHr < 12);
  // Stall speed ~ 60-75 m/s, climb rate > 10 m/s, takeoff ground roll 800-2200 m
  assert.ok(res.seaLevelStallSpeedMPerS > 55 && res.seaLevelStallSpeedMPerS < 80);
  assert.ok(res.seaLevelRateOfClimbMPerS > 10);
  assert.ok(res.takeoffGroundRollM > 700 && res.takeoffGroundRollM < 2500);
  // Min power speed < Min drag speed by 3^(-1/4) ≈ 0.7598
  assert.ok(
    Math.abs(res.minPowerSpeedAtCruiseMPerS / res.minDragSpeedAtCruiseMPerS - Math.pow(3, -0.25)) <
      1e-6,
  );
});

test('general aviation propeller aircraft Breguet range & endurance', () => {
  const res = analyzeAircraftPerformance({
    propulsion: 'propeller',
    wingAreaM2: 16.2,
    aspectRatio: 7.4,
    oswaldEfficiency: 0.8,
    zeroLiftDragCD0: 0.028,
    takeoffMassKg: 1150,
    cruiseFuelMassKg: 150,
    cruiseSpeedMPerS: 62,
    cruiseAirDensityKgPerM3: 0.95,
    specificFuelConsumptionSI: 7.5e-8, // kg/(W*s)
    propellerEfficiency: 0.82,
    maxTakeoffThrustOrPowerSI: 134000, // 180 hp
    maxLiftCoeffCLMax: 1.9,
  });

  // GA single-engine range ~ 1200-2500 km, endurance ~ 6-14 hr
  assert.ok(res.breguetRangeKm > 1000 && res.breguetRangeKm < 3000);
  assert.ok(res.breguetEnduranceHr > 5 && res.breguetEnduranceHr < 18);
  assert.ok(res.seaLevelStallSpeedMPerS > 20 && res.seaLevelStallSpeedMPerS < 32);
  assert.ok(res.seaLevelRateOfClimbMPerS > 3 && res.seaLevelRateOfClimbMPerS < 12);
  assert.ok(res.takeoffGroundRollM > 150 && res.takeoffGroundRollM < 700);
});

test('higher aspect ratio increases L/D_max and Breguet range', () => {
  const base = {
    propulsion: 'turbofan-jet',
    wingAreaM2: 100,
    aspectRatio: 7.0,
    oswaldEfficiency: 0.82,
    zeroLiftDragCD0: 0.02,
    takeoffMassKg: 60000,
    cruiseFuelMassKg: 12000,
    cruiseSpeedMPerS: 220,
    cruiseAirDensityKgPerM3: 0.38,
    specificFuelConsumptionSI: 1.65e-5,
    maxTakeoffThrustOrPowerSI: 200000,
  };
  const lowAr = analyzeAircraftPerformance(base);
  const highAr = analyzeAircraftPerformance({ ...base, aspectRatio: 11.5 });
  assert.ok(highAr.maxLiftToDragRatio > lowAr.maxLiftToDragRatio * 1.2);
  assert.ok(highAr.breguetRangeKm > lowAr.breguetRangeKm);
});
