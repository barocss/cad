import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeConcreteGravityDam } from '../dist/index.js';

test('40 m drained concrete gravity dam passes overturning, sliding & middle-third kern checks', () => {
  // Classic USBR gravity dam profile: H = 40 m, crest = 5 m, base = 32 m (B/H = 0.80), hw = 36 m
  const res = analyzeConcreteGravityDam({
    damHeightM: 40,
    crestWidthM: 5,
    baseWidthM: 32,
    headwaterDepthM: 36,
    tailwaterDepthM: 2,
    drainageEfficiency: 0.55,
    baseFrictionCoeffMu: 0.75,
    allowableBearingStressKpa: 3000,
  });

  // Concrete weight = 0.5 * (5 + 32) * 40 * 23.5 = 17,390 kN/m
  assert.ok(Math.abs(res.concreteWeightKnPerM - 17390) < 1.0);
  // Headwater thrust = 0.5 * 9.81 * 36^2 = 6356.88 kN/m
  assert.ok(Math.abs(res.headwaterForceKnPerM - 6356.88) < 0.5);
  assert.ok(res.overturningSafetyFactor > 1.8);
  assert.ok(res.slidingFrictionOnlySafetyFactor > 1.5);
  assert.equal(res.isWithinMiddleThird, true);
  assert.ok(res.heelBearingStressKpa >= 0);
  assert.ok(res.toeBearingStressKpa > res.heelBearingStressKpa && res.toeBearingStressKpa < 1500);
  assert.equal(res.passesAllChecks, true);
});

test('undrained uplift and Westergaard seismic loading reduce stability safety factors', () => {
  const base = {
    damHeightM: 40,
    crestWidthM: 5,
    baseWidthM: 30,
    headwaterDepthM: 37,
    baseFrictionCoeffMu: 0.75,
  };
  const drainedStatic = analyzeConcreteGravityDam({ ...base, drainageEfficiency: 0.6, seismicHorizontalCoeff: 0 });
  const undrainedSeismic = analyzeConcreteGravityDam({ ...base, drainageEfficiency: 0, seismicHorizontalCoeff: 0.15 });

  assert.ok(undrainedSeismic.upliftForceKnPerM > drainedStatic.upliftForceKnPerM * 1.4);
  assert.ok(undrainedSeismic.westergaardHydrodynamicKnPerM > 1000);
  assert.ok(undrainedSeismic.overturningSafetyFactor < drainedStatic.overturningSafetyFactor * 0.75);
  assert.ok(undrainedSeismic.slidingFrictionOnlySafetyFactor < drainedStatic.slidingFrictionOnlySafetyFactor * 0.7);
});
