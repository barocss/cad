import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCircularOrbit,
  evaluateOrbitalTransfer,
} from '../dist/index.js';

describe('Wave 34 Item 3 (#2462) — Spacecraft Orbital Mechanics & Transfer Delta-V', () => {
  it('reproduces ISS 400 km LEO and 35786 km GEO circular velocities, periods & eclipse', () => {
    const leo = evaluateCircularOrbit({ body: 'earth', altitudeKm: 400 });
    // ISS: v ~ 7.669 km/s, T ~ 92.56 min, max eclipse ~ 36 min
    assert.ok(Math.abs(leo.circularVelocityKmPerS - 7.669) < 0.01);
    assert.ok(Math.abs(leo.orbitalPeriodMin - 92.56) < 0.2);
    assert.ok(leo.maxEclipseDurationMin > 34 && leo.maxEclipseDurationMin < 38);

    const geo = evaluateCircularOrbit({ body: 'earth', altitudeKm: 35786 });
    // GEO sidereal day ~ 1436.07 min (23.934 h), v ~ 3.075 km/s
    assert.ok(Math.abs(geo.orbitalPeriodMin - 1436.1) < 1.0);
    assert.ok(Math.abs(geo.circularVelocityKmPerS - 3.075) < 0.01);
  });

  it('reproduces classic LEO (200 km) -> GEO (35786 km) Hohmann delta-v (~3.935 km/s) & Tsiolkovsky sizing', () => {
    const gto = evaluateOrbitalTransfer({
      body: 'earth',
      initialAltitudeKm: 200,
      targetAltitudeKm: 35786,
      specificImpulseSec: 320,
      dryMassKg: 1000,
    });

    // Classic Curtis / Vallado LEO-GEO Hohmann: dv1 ~ 2.457 km/s, dv2 ~ 1.478 km/s, total ~ 3.935 km/s, t ~ 5.26 h
    assert.ok(Math.abs(gto.deltaV1KmPerS - 2.457) < 0.02, `dv1=${gto.deltaV1KmPerS}`);
    assert.ok(Math.abs(gto.deltaV2KmPerS - 1.478) < 0.02, `dv2=${gto.deltaV2KmPerS}`);
    assert.ok(Math.abs(gto.totalHohmannDeltaVKmPerS - 3.935) < 0.03);
    assert.ok(Math.abs(gto.hohmannTransferTimeHours - 5.26) < 0.05);
    assert.ok(gto.propellantMassFraction > 0.7 && gto.propellantMassFraction < 0.75);
    assert.ok(gto.initialWetMassKg > 3400 && gto.initialWetMassKg < 3700);
  });

  it('demonstrates bi-elliptic transfer beats Hohmann when r2/r1 > 11.94', () => {
    // r1 = 6378 + 200 = 6578 km, r2 = 20 * r1 => target altitude = 125182 km (ratio = 20 > 11.94)
    const highRatio = evaluateOrbitalTransfer({
      body: 'earth',
      initialAltitudeKm: 200,
      targetAltitudeKm: 125182,
      biEllipticApoapsisAltitudeKm: 400000,
    });
    assert.equal(highRatio.biEllipticBetterThanHohmann, true);
    assert.ok(highRatio.biEllipticDeltaVKmPerS < highRatio.totalHohmannDeltaVKmPerS);
  });
});
