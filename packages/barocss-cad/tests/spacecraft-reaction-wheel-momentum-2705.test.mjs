import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeSpacecraftReactionWheel } from '../dist/index.js';

test('550 km LEO Earth-observation satellite verifies 95.6 min period, agile slew torque & magnetorquer dipole sizing', () => {
  const leo = analyzeSpacecraftReactionWheel({
    orbitAltitudeKm: 550,
    principalInertiaMinKgM2: 35,
    principalInertiaMaxKgM2: 65,
    maxOffNadirAngleDeg: 30,
    sunlitSurfaceAreaM2: 4.5,
    surfaceReflectanceQ: 0.6,
    cpCgOffsetM: 0.25,
    residualMagneticDipoleAm2: 0.5,
    slewAngleDeg: 45,
    slewTimeS: 25,
    wheelMaxRpm: 6000,
    marginFactor: 1.5,
    orbitsBetweenDesaturation: 1,
    desaturationDurationS: 600,
  });

  // 550 km circular LEO period ~ 95.65 min, B_eq ~ 23.9 uT
  assert.ok(leo.orbitalPeriodMin > 95.0 && leo.orbitalPeriodMin < 96.3);
  assert.ok(leo.equatorialMagneticFieldUT > 22 && leo.equatorialMagneticFieldUT < 26);
  // Agile 45 deg slew in 25 s requires ~327 mN*m raw -> ~490 mN*m with 1.5x margin
  assert.ok(leo.slewRequiredTorqueMNm > 300 && leo.slewRequiredTorqueMNm < 360);
  assert.ok(leo.sizedWheelTorqueMNm >= 1.5 * leo.slewRequiredTorqueMNm - 1e-9);
  assert.ok(leo.sizedWheelMomentumCapacityNms > 5 && leo.sizedWheelMomentumCapacityNms < 10);
  // Exact wheel kinetic energy identity: E = 0.5 * J * omega^2 == 0.5 * H * omega
  const omega = (2 * Math.PI * 6000) / 60;
  assert.ok(
    Math.abs(0.5 * leo.requiredWheelInertiaKgM2 * omega * omega - leo.storedKineticEnergyAtMaxRpmJ) < 1e-9
  );
  assert.ok(leo.requiredMagnetorquerDipoleAm2 > 2 && leo.requiredMagnetorquerDipoleAm2 < 40);
});

test('Higher GEO altitude drastically reduces gravity-gradient & magnetic torques while increasing orbital period', () => {
  const leo = analyzeSpacecraftReactionWheel({
    orbitAltitudeKm: 500,
    principalInertiaMinKgM2: 40,
    principalInertiaMaxKgM2: 80,
    sunlitSurfaceAreaM2: 6,
    cpCgOffsetM: 0.3,
    residualMagneticDipoleAm2: 0.5,
    slewAngleDeg: 30,
    slewTimeS: 60,
  });
  const geo = analyzeSpacecraftReactionWheel({
    orbitAltitudeKm: 35786,
    principalInertiaMinKgM2: 40,
    principalInertiaMaxKgM2: 80,
    sunlitSurfaceAreaM2: 6,
    cpCgOffsetM: 0.3,
    residualMagneticDipoleAm2: 0.5,
    slewAngleDeg: 30,
    slewTimeS: 60,
  });
  // GEO period ~ 1436 min (sidereal day)
  assert.ok(geo.orbitalPeriodMin > 1430 && geo.orbitalPeriodMin < 1442);
  assert.ok(geo.gravityGradientTorqueMNm < 0.01 * leo.gravityGradientTorqueMNm);
  assert.ok(geo.solarRadiationTorqueMNm > geo.gravityGradientTorqueMNm);
});
