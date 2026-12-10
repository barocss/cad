import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeOrbitViewAndEclipse,
  analyzeSatelliteThermalBalance,
} from '../dist/index.js';

test('LEO and GEO orbit geometry matches exact view factor Fe, period, and eclipse fraction', () => {
  // ISS 400 km LEO at beta = 0 deg: period ~ 92.6 min, eclipse ~ 36 min (~39%), Fe ~ 0.331
  const leo = computeOrbitViewAndEclipse({ orbitAltitudeKm: 400, betaAngleDeg: 0 });
  assert.ok(Math.abs(leo.orbitalPeriodMin - 92.6) < 0.4);
  assert.ok(Math.abs(leo.planetViewFactor - 0.3307) < 0.002);
  assert.ok(leo.eclipseFraction > 0.35 && leo.eclipseFraction < 0.42);

  // Sun-synchronous dawn-dusk orbit (beta = 75 deg > rho_e = 70.2 deg): zero eclipse!
  const dawnDusk = computeOrbitViewAndEclipse({ orbitAltitudeKm: 400, betaAngleDeg: 75 });
  assert.equal(dawnDusk.eclipseFraction, 0);

  // GEO 35786 km: period ~ 1436 min (23.93 h), Fe ~ 0.0056, max eclipse ~ 70 min (~4.9%)
  const geo = computeOrbitViewAndEclipse({ orbitAltitudeKm: 35786, betaAngleDeg: 0 });
  assert.ok(Math.abs(geo.orbitalPeriodMin - 1436) < 5);
  assert.ok(geo.planetViewFactor > 0.005 && geo.planetViewFactor < 0.0065);
  assert.ok(geo.eclipseDurationMin > 65 && geo.eclipseDurationMin < 75);
});

test('LEO microsatellite radiative balance computes hot/cold temperatures, radiator area & heater power', () => {
  // 1 m cube spacecraft (A_total = 6 m^2, A_proj = 1.5 m^2) at 550 km LEO
  const res = analyzeSatelliteThermalBalance({
    orbitAltitudeKm: 550,
    betaAngleDeg: 0,
    totalSurfaceAreaM2: 6.0,
    projectedSolarAreaM2: 1.5,
    solarAbsorptance: 0.35,
    irEmittance: 0.75,
    internalPowerHotW: 150,
    internalPowerColdW: 20,
    maxAllowableTempC: 45,
    minAllowableTempC: -10,
  });

  // Hot sunlit equilibrium should be well above cold eclipse equilibrium
  assert.ok(res.hotEquilibriumTempC > res.coldEquilibriumTempC + 50);
  // Typical LEO smallsat hot equilibrium ~ 0 to 40 C, cold eclipse ~ -60 to -20 C
  assert.ok(res.hotEquilibriumTempC > -10 && res.hotEquilibriumTempC < 50);
  assert.ok(res.coldEquilibriumTempC < -20 && res.coldEquilibriumTempC > -90);
  // Needs survival heater in cold umbra eclipse to stay above -10 C
  assert.ok(res.requiredSurvivalHeaterW > 100);
  // Dedicated OSR radiator area to reject 150 W at 45 C is ~ 0.3 - 0.6 m^2
  assert.ok(res.requiredRadiatorAreaM2 > 0.25 && res.requiredRadiatorAreaM2 < 0.65);
});
