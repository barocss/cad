import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CUTTING_MATERIAL_OPTIONS,
  DEFAULT_CUTTING_PHYSICS_INPUT,
  END_MILL_DIAMETER_PRESETS,
  runMillingCuttingPhysics,
} from '../src/ui/manufactureCuttingPhysicsModel';

test('Manufacture Cutting Physics model evaluates Kienzle forces, deflection, MRR & Taylor tool life', () => {
  assert.equal(CUTTING_MATERIAL_OPTIONS.length, 7);
  assert.ok(END_MILL_DIAMETER_PRESETS.includes(10));

  const al = runMillingCuttingPhysics(DEFAULT_CUTTING_PHYSICS_INPUT);
  assert.ok(al.materialRemovalRateCm3PerMin > 8);
  assert.ok(al.motorSpindlePowerKW > 0 && al.motorSpindlePowerKW < 7.5);
  assert.ok(al.toolDeflectionMicrons > 0);
  assert.ok(al.taylorToolLifeMin > 10);
  assert.ok(al.economicOptimalRpm > 1000);
  assert.equal(al.withinMachineAndToleranceLimits, true, JSON.stringify(al));

  // Titanium at aggressive Al speed produces much higher cutting force and shorter tool life
  const ti = runMillingCuttingPhysics({
    ...DEFAULT_CUTTING_PHYSICS_INPUT,
    material: 'titanium-ti6al4v',
  });
  assert.ok(ti.peakResultantLateralForceN > al.peakResultantLateralForceN * 1.5);
  assert.ok(ti.taylorToolLifeMin < al.taylorToolLifeMin);
});
