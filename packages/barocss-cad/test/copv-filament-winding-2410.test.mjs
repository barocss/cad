import test from 'node:test';
import assert from 'node:assert/strict';

import { analyzeCopvFilamentWinding } from '../dist/index.js';

test('Wave 26 Item 4 (#2410) — Composite Overwrapped Pressure Vessel (COPV) Filament Winding', async (t) => {
  await t.test('sizes a 700 bar Type IV hydrogen COPV using geodesic helical + hoop netting analysis', () => {
    const h2Tank = analyzeCopvFilamentWinding({
      innerRadiusMm: 180,
      cylinderLengthMm: 900,
      polarBossRadiusMm: 45, // asin(45/180) = 14.48 deg geodesic winding
      operatingPressureMpa: 70, // 700 bar H2
      burstSafetyFactor: 2.25, // P_burst = 157.5 MPa
      compositeFiberStrengthMpa: 2400,
      compositeDensityKgM3: 1580,
      linerAndBossMassKg: 6.5,
    });

    assert.ok(Math.abs(h2Tank.designBurstPressureMpa - 157.5) < 1e-9);
    assert.ok(Math.abs(h2Tank.balancedNettingAngleDeg - 54.7356) < 1e-3);
    assert.ok(Math.abs(h2Tank.geodesicDomeAngleDeg - 14.4775) < 1e-3);
    // Helical thickness = 157.5 * 180 / (2 * 2400 * cos^2(14.4775 deg)) = 6.30 mm
    assert.ok(Math.abs(h2Tank.helicalLayerThicknessMm - 6.3) < 0.05);
    // Hoop carries most of circumferential pressure (~11.42 mm)
    assert.ok(h2Tank.hoopLayerThicknessMm > 11.0 && h2Tank.hoopLayerThicknessMm < 12.0);
    assert.ok(h2Tank.internalVolumeLiters > 105 && h2Tank.internalVolumeLiters < 120);
    // Vasiliev netting theoretical PV/W = (1/3)*sigma_u/(rho*g) = 51.6 km; finite-thickness shell ~45..54 km
    assert.ok(h2Tank.compositePerformanceFactorKm > 44 && h2Tank.compositePerformanceFactorKm < 54);
    assert.ok(h2Tank.overallPerformanceFactorKm > 35 && h2Tank.overallPerformanceFactorKm < h2Tank.compositePerformanceFactorKm);
  });

  await t.test('verifies zero hoop reinforcement is required at the exact 54.74 deg balanced netting angle', () => {
    const balanced = analyzeCopvFilamentWinding({
      innerRadiusMm: 150,
      cylinderLengthMm: 600,
      polarBossRadiusMm: 40,
      operatingPressureMpa: 35,
      burstSafetyFactor: 2.0,
      helicalAngleDeg: Math.atan(Math.SQRT2) * (180 / Math.PI),
      compositeFiberStrengthMpa: 2000,
    });

    assert.ok(balanced.hoopLayerThicknessMm < 1e-12);
    // At alpha = 54.7356 deg, cos^2(alpha) = 1/3 => t_hel = 3 * P_b * R / (2 * sigma_u)
    const expectedHel = (3 * 70 * 150) / (2 * 2000);
    assert.ok(Math.abs(balanced.helicalLayerThicknessMm - expectedHel) < 1e-9);
  });
});
