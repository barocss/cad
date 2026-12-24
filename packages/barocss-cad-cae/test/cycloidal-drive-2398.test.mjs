import test from 'node:test';
import assert from 'node:assert/strict';

import { analyzeCycloidalDrive } from '../src/index.ts';

test('Wave 24 Item 2 (#2398) — Cycloidal Pin-Wheel Speed Reducer (Epitrochoid & Roller Contact)', async (t) => {
  await t.test('generates an undercut-free 17:1 cycloidal disc profile and computes multi-roller Hertzian contact', () => {
    const drive = analyzeCycloidalDrive({
      lobeCount: 17, // z2 = 18 ring pins, 17:1 ratio
      pinCircleRadiusMm: 54,
      eccentricityMm: 2.0, // K1 = 2 * 18 / 54 = 0.6667 (ideal 0.45..0.85)
      pinRollerRadiusMm: 4.0,
      discThicknessMm: 14,
      outputTorqueNm: 180,
      profileSampleCount: 360,
    });

    assert.equal(drive.reductionRatio, 17);
    assert.equal(drive.ringPinCount, 18);
    assert.ok(Math.abs(drive.shorteningRatioK1 - 2 / 3) < 1e-12);
    assert.equal(drive.undercutFree, true);
    assert.equal(drive.profilePointsMm.length, 360);
    // Disc outer radius ~= Rp - rr + e = 52 mm, root radius ~= Rp - rr - e = 48 mm
    assert.ok(Math.abs(drive.discOuterRadiusMm - 52) < 0.2);
    assert.ok(Math.abs(drive.discRootRadiusMm - 48) < 0.2);
    // 8 active torque-carrying pins out of 18 (sin(phi) > 0 for k=1..8)
    assert.equal(drive.activePinCount, 8);
    assert.ok(drive.maxPinContactForceN > 500 && drive.maxPinContactForceN < 1800);
    assert.ok(drive.maxHertzContactStressMpa > 400 && drive.maxHertzContactStressMpa < 1600);
  });

  await t.test('flags undercutting when pin roller radius exceeds minimum convex epitrochoid curvature radius', () => {
    const undercut = analyzeCycloidalDrive({
      lobeCount: 17,
      pinCircleRadiusMm: 54,
      eccentricityMm: 2.7, // K1 = 0.90 -> very sharp convex cusps
      pinRollerRadiusMm: 7.0, // oversized roller causes undercut
      discThicknessMm: 14,
      outputTorqueNm: 180,
    });
    assert.equal(undercut.undercutFree, false);
  });

  await t.test('high-ratio z1=360 with default 360 profile samples avoids Nyquist aliasing and catches undercut (#5281)', () => {
    const z1 = 360;
    const z2 = 361;
    const Rp = 100;
    const K1 = 0.75;
    const e = (K1 * Rp) / z2;
    const rr = 3.0;
    const drive = analyzeCycloidalDrive({
      lobeCount: z1,
      pinCircleRadiusMm: Rp,
      eccentricityMm: e,
      pinRollerRadiusMm: rr,
      discThicknessMm: 15,
      outputTorqueNm: 250,
    });

    const exactToothDepth = 2 * e;
    const exactMaxPsiDeg = (Math.asin(K1) * 180) / Math.PI; // 48.5904 deg
    // Undercut profile does not collapse to 0 depth (outer - root >= 2*e; cusp protrudes further when rr > rho_min)
    assert.ok(
      drive.discOuterRadiusMm - drive.discRootRadiusMm >= exactToothDepth - 1e-6,
      `expected non-collapsed tooth depth >= ${exactToothDepth.toFixed(6)}, got ${(drive.discOuterRadiusMm - drive.discRootRadiusMm).toFixed(6)}`,
    );
    assert.ok(
      Math.abs(drive.maxPressureAngleDeg - exactMaxPsiDeg) < 1e-6,
      `expected maxPressureAngleDeg=${exactMaxPsiDeg.toFixed(4)}, got ${drive.maxPressureAngleDeg.toFixed(4)}`,
    );
    // Exact Litvin minimum convex curvature radius for z1=360, Rp=100, K1=0.75 is 0.946803 mm < rr=3.0 mm
    assert.ok(
      Math.abs(drive.minConvexCurvatureRadiusMm - 0.946803) < 1e-4,
      `expected minConvexCurvatureRadiusMm~=0.9468, got ${drive.minConvexCurvatureRadiusMm}`,
    );
    assert.equal(drive.undercutFree, false);

    // Safe high-ratio case (z1=180, smaller roller rr=0.5 mm < rho_min)
    const safeHigh = analyzeCycloidalDrive({
      lobeCount: 180,
      pinCircleRadiusMm: 100,
      eccentricityMm: (0.65 * 100) / 181,
      pinRollerRadiusMm: 0.5,
      discThicknessMm: 15,
      outputTorqueNm: 250,
    });
    assert.equal(safeHigh.undercutFree, true);
    assert.ok(Math.abs(safeHigh.maxPressureAngleDeg - (Math.asin(0.65) * 180) / Math.PI) < 1e-6);
  });
});
