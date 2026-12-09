import test from 'node:test';
import assert from 'node:assert/strict';

import { analyzeMechanicalFaceSeal } from '../dist/index.js';

test('Wave 28 Item 2 (#2423) — Mechanical Face Seal Balance Ratio, PV Limit & Radial Leakage', async (t) => {
  await t.test('demonstrates hydraulic balancing reduces PV heat load vs unbalanced seal at 3 MPa', () => {
    const unbalanced = analyzeMechanicalFaceSeal({
      faceOuterDiameterMm: 70,
      faceInnerDiameterMm: 56,
      balanceDiameterMm: 56, // B = 1.0 unbalanced
      sealedPressureMpa: 3.0,
      springPressureMpa: 0.2,
      speedRpm: 3000,
      allowablePvMpaMs: 17.5,
    });

    const balanced = analyzeMechanicalFaceSeal({
      faceOuterDiameterMm: 70,
      faceInnerDiameterMm: 56,
      balanceDiameterMm: 60.5, // B = (4900 - 3660.25)/(4900 - 3136) = 0.7028 balanced
      sealedPressureMpa: 3.0,
      springPressureMpa: 0.2,
      speedRpm: 3000,
      allowablePvMpaMs: 17.5,
    });

    assert.ok(Math.abs(unbalanced.balanceRatioB - 1.0) < 1e-12);
    assert.equal(unbalanced.isBalancedSeal, false);
    // Unbalanced P_net = 0.2 + 3*(1 - 0.5) = 1.7 MPa, V_m = 9.90 m/s => PV = 16.82 MPa*m/s
    assert.ok(Math.abs(unbalanced.netFaceContactPressureMpa - 1.7) < 1e-9);

    assert.equal(balanced.isBalancedSeal, true);
    assert.ok(balanced.balanceRatioB > 0.68 && balanced.balanceRatioB < 0.73);
    // Balanced seal cuts net contact pressure & heat loss by > 50%
    assert.ok(balanced.pvValueMpaMs < unbalanced.pvValueMpaMs * 0.52);
    assert.ok(balanced.frictionHeatW < unbalanced.frictionHeatW * 0.52);
    assert.equal(balanced.pvPass, true);
    assert.ok(balanced.laminarLeakageMlPerHour > 0.1 && balanced.laminarLeakageMlPerHour < 50);
  });

  await t.test('detects face-opening blow-open risk when seal is over-balanced (B < k)', () => {
    const overBalanced = analyzeMechanicalFaceSeal({
      faceOuterDiameterMm: 70,
      faceInnerDiameterMm: 56,
      balanceDiameterMm: 65, // B = 0.38 < k = 0.5 -> hydraulic force blows seal open at high pressure!
      sealedPressureMpa: 4.0,
      springPressureMpa: 0.15,
      speedRpm: 1800,
    });
    assert.equal(overBalanced.faceOpeningRisk, true);
    assert.equal(overBalanced.pvPass, false);
  });
});
