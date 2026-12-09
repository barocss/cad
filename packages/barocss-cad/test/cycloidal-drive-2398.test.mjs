import test from 'node:test';
import assert from 'node:assert/strict';

import { analyzeCycloidalDrive } from '../dist/index.js';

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
});
