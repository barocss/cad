import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeVehicleLongitudinal } from '../dist/index.js';

describe('Wave 78-3: Automotive / EV Longitudinal Dynamics, Gradeability & Cruise Energy (#2731)', () => {
  const baseEv = {
    vehicleMassKg: 1900,
    frontalAreaM2: 2.3,
    dragCoefficientCd: 0.24,
    rollingResistanceCrr: 0.009,
    peakPowerKw: 250,
    peakShaftTorqueNm: 450,
    overallGearRatio: 9.0,
    tireRadiusM: 0.34,
    drivelineEfficiency: 0.91,
    driveLayout: 'AWD',
    usableBatteryEnergyKwh: 75,
    cruiseSpeedKph: 100,
  };

  it('computes realistic EV sprint, top speed, gradeability, and 100 km/h Wh/km consumption', () => {
    const res = analyzeVehicleLongitudinal(baseEv);

    assert.ok(res.peakDrivetrainTractiveForceN > 10000);
    assert.ok(res.maxClimbableGradePercent > 45);
    assert.ok(res.topSpeedKph > 220 && res.topSpeedKph < 320);
    assert.ok(res.zeroTo100KphTimeS !== null && res.zeroTo100KphTimeS > 3.5 && res.zeroTo100KphTimeS < 6.5);
    assert.ok(res.cruiseEnergyConsumptionWhPerKm > 110 && res.cruiseEnergyConsumptionWhPerKm < 190);
    assert.ok(res.estimatedCruiseRangeKm > 400 && res.estimatedCruiseRangeKm < 700);
  });

  it('captures FWD uphill traction loss vs AWD/RWD and aerodynamic drag sensitivity at high speed', () => {
    const fwdWet = analyzeVehicleLongitudinal({
      ...baseEv,
      driveLayout: 'FWD',
      tireFrictionMu: 0.5,
      peakShaftTorqueNm: 550,
    });
    const rwdWet = analyzeVehicleLongitudinal({
      ...baseEv,
      driveLayout: 'RWD',
      tireFrictionMu: 0.5,
      peakShaftTorqueNm: 550,
    });
    const awdWet = analyzeVehicleLongitudinal({
      ...baseEv,
      driveLayout: 'AWD',
      tireFrictionMu: 0.5,
      peakShaftTorqueNm: 550,
    });
    const highSpeedCruise = analyzeVehicleLongitudinal({
      ...baseEv,
      cruiseSpeedKph: 130,
    });
    const baseCruise = analyzeVehicleLongitudinal(baseEv);

    // On low-mu surfaces, AWD climbs steepest, RWD beats FWD due to uphill/acceleration weight transfer
    assert.ok(awdWet.maxClimbableGradePercent > rwdWet.maxClimbableGradePercent);
    assert.ok(rwdWet.maxClimbableGradePercent > fwdWet.maxClimbableGradePercent);
    assert.equal(fwdWet.isTractionLimitedAtLaunch, true);

    // Aerodynamic drag scales as v^2 -> 130 km/h consumes significantly more Wh/km than 100 km/h
    assert.ok(highSpeedCruise.cruiseEnergyConsumptionWhPerKm > baseCruise.cruiseEnergyConsumptionWhPerKm * 1.35);
    assert.ok(highSpeedCruise.estimatedCruiseRangeKm < baseCruise.estimatedCruiseRangeKm);

    assert.throws(() =>
      analyzeVehicleLongitudinal({ ...baseEv, vehicleMassKg: -100 })
    );
  });
});
