import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LASER_MATERIAL_OPTIONS,
  TURNING_MATERIAL_OPTIONS,
  runLaserOpticsCalc,
  runTurningOperationCalc,
} from '../src/ui/manufactureTurningLaserModel';

test('CNC Turning Economics computes Kienzle forces, Ra finish, and Gilbert min-cost Vc across all 6 alloys (#3047)', () => {
  for (const mat of TURNING_MATERIAL_OPTIONS) {
    const res = runTurningOperationCalc({
      material: mat.id,
      workpieceDiameterMM: 50,
      cutLengthMM: 120,
      cuttingSpeedMPerMin: 150,
      feedPerRevMM: 0.22,
      depthOfCutMM: 1.5,
      toolNoseRadiusMM: 0.8,
    });
    assert.ok(res.tangentialForceFcN > 0);
    assert.ok(res.requiredMotorPowerKW > 0);
    assert.ok(res.theoreticalRoughnessRaUM > 0);
    assert.ok((res.minCostCuttingSpeedMPerMin ?? 0) > 0);
    assert.ok((res.costPerPart ?? 0) > 0);
  }
});

test('ISO 11146 Laser Optics evaluates Fiber vs CO2 spot size and cut speed across all 5 materials (#3047)', () => {
  for (const mat of LASER_MATERIAL_OPTIONS) {
    const fiber = runLaserOpticsCalc({
      sourceId: 'fiber-1070',
      material: mat.id,
      laserPowerW: 3000,
      plateThicknessMM: 3,
      focalLengthMM: 125,
      collimatedBeamMM: 20,
    });
    const co2 = runLaserOpticsCalc({
      sourceId: 'co2-10600',
      material: mat.id,
      laserPowerW: 3000,
      plateThicknessMM: 3,
      focalLengthMM: 125,
      collimatedBeamMM: 20,
    });
    assert.ok(fiber.focusedSpotDiameterUm < co2.focusedSpotDiameterUm, '1070nm fiber focuses tighter than 10.6um CO2');
    assert.ok(fiber.estimatedCutSpeedMPerMin > 0 && co2.estimatedCutSpeedMPerMin > 0);
  }
});
