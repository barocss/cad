import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { analyzeRotatingAnnularDisk } from '../dist/index.js';

describe('Wave 19 Item 1 (#2368) — Rotating Flywheel & Turbine Disk Centrifugal Stress', () => {
  it('verifies exact Lamé-Kirsch solid-vs-pinhole 2x hoop stress concentration paradox, kinetic energy, and burst speed', () => {
    const common = {
      outerRadiusMM: 200,
      thicknessMM: 25,
      speedRPM: 10000,
      densityKgPerM3: 7850,
      elasticModulusMPa: 205000,
      poissonsRatio: 0.30,
      yieldStrengthMPa: 600,
    };

    // 1. Solid disk (ri = 0): exact center stress = (3 + nu)/8 * rho * omega^2 * ro^2
    const solid = analyzeRotatingAnnularDisk({ ...common, innerRadiusMM: 0 });
    const omega = (2 * Math.PI * 10000) / 60;
    const expectedSolidPeak = ((3 + 0.3) / 8) * 7850 * 1e-12 * omega * omega * 200 * 200;
    assert.equal(solid.isSolidDisk, true);
    assert.ok(Math.abs(solid.maxHoopStressMPa - expectedSolidPeak) < 1e-9);
    assert.ok(Math.abs(solid.maxRadialStressMPa - expectedSolidPeak) < 1e-9);
    assert.ok(Math.abs(solid.maxVonMisesStressMPa - expectedSolidPeak) < 1e-9);
    assert.ok(solid.kineticEnergyKJ > 100);
    assert.ok(solid.outerRimGrowthMM > 0.05);

    // 2. Classic elasticity paradox: drilling a tiny central pinhole (ri = 0.5 mm) DOUBLES peak hoop stress!
    const pinhole = analyzeRotatingAnnularDisk({ ...common, innerRadiusMM: 0.5 });
    assert.equal(pinhole.isSolidDisk, false);
    assert.ok(
      Math.abs(pinhole.maxHoopStressMPa / solid.maxHoopStressMPa - 2.0) < 0.001,
      `pinhole hoop ratio=${pinhole.maxHoopStressMPa / solid.maxHoopStressMPa}`,
    );
    // Elastic yield speed drops by exact 1/sqrt(2) due to 2x stress concentration!
    assert.ok(Math.abs(solid.elasticYieldSpeedRPM / pinhole.elasticYieldSpeedRPM - Math.SQRT2) < 0.005);
  });

  it('verifies exact annular disk boundary conditions with shrink-fit bore pressure and outer turbine-blade rim pull', () => {
    const turbine = analyzeRotatingAnnularDisk({
      innerRadiusMM: 50,
      outerRadiusMM: 180,
      thicknessMM: 20,
      speedRPM: 12000,
      densityKgPerM3: 4430, // Ti-6Al-4V turbine disk
      elasticModulusMPa: 114000,
      poissonsRatio: 0.34,
      yieldStrengthMPa: 880,
      innerBorePressureMPa: 40,       // compressive shrink-fit at bore -> sr(ri) === -40 MPa
      outerRimRadialStressMPa: 85,    // centrifugal blade pull at rim -> sr(ro) === +85 MPa
      profileSampleCount: 21,
    });
    const atBore = turbine.radialProfile[0];
    const atRim = turbine.radialProfile[turbine.radialProfile.length - 1];
    assert.ok(Math.abs(atBore.radialStressMPa - -40) < 1e-9);
    assert.ok(Math.abs(atRim.radialStressMPa - 85) < 1e-9);
    assert.ok(turbine.innerBoreGrowthMM > 0 && turbine.outerRimGrowthMM > 0);
    assert.ok(turbine.yieldSafetyFactor > 1.5);
    assert.ok(turbine.elasticYieldSpeedRPM > 12000);
    const omega12 = (2 * Math.PI * 12000) / 60;
    const expectedSpecWhPerKg = (0.25 * omega12 * omega12 * (0.18 ** 2 + 0.05 ** 2)) / 3600;
    assert.ok(Math.abs(turbine.specificEnergyWhPerKg - expectedSpecWhPerKg) < 1e-9);
  });
});
