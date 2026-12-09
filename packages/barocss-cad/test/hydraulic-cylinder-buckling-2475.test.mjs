import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateHydraulicCylinder } from '../dist/index.js';

describe('Wave 36 Item 3 (#2475) — Hydraulic Cylinder Force, Speed & Rod Buckling', () => {
  it('computes differential push/pull/regen forces, speeds, and safe Johnson buckling on short stroke', () => {
    // 100 mm bore, 50 mm rod (area ratio = 100^2 / (100^2 - 50^2) = 4/3 = 1.3333), 500 mm stroke, 200 bar, 40 L/min
    const res = evaluateHydraulicCylinder({
      boreDiameterMM: 100,
      rodDiameterMM: 50,
      strokeMM: 500,
      supplyPressureBar: 200,
      pumpFlowLPerMin: 40,
      mountingStyle: 'pinned-pinned',
      movingMassKg: 800,
      cushionLengthMM: 25,
    });

    assert.ok(Math.abs(res.areaRatio - 4 / 3) < 1e-6);
    // Cap area = 7853.98 mm^2 * 20 MPa * 0.95 = 149225.7 N
    assert.ok(Math.abs(res.pushForceN - 149225.7) < 10);
    assert.ok(Math.abs(res.pullForceN - res.pushForceN * 0.75) < 1);
    assert.ok(Math.abs(res.regenerativePushForceN - res.pushForceN * 0.25) < 1);
    assert.ok(Math.abs(res.retractSpeedMPerS / res.extendSpeedMPerS - 4 / 3) < 1e-6);
    assert.equal(res.bucklingRegime, 'johnson');
    assert.equal(res.passesNfpaBuckling, true);
    assert.equal(res.recommendedStopTubeMM, 0);
    assert.ok(res.cushionDecelPressureBar > 200);
  });

  it('triggers Euler buckling failure & NFPA stop-tube recommendation on long slender pinned rod', () => {
    const longCyl = evaluateHydraulicCylinder({
      boreDiameterMM: 100,
      rodDiameterMM: 45,
      strokeMM: 1800,
      supplyPressureBar: 210,
      pumpFlowLPerMin: 30,
      mountingStyle: 'pinned-pinned',
    });

    assert.equal(longCyl.bucklingRegime, 'euler');
    assert.equal(longCyl.passesNfpaBuckling, false);
    assert.ok(longCyl.bucklingSafetyFactor < 2.0);
    assert.ok(longCyl.recommendedStopTubeMM >= 101.6);
  });

  it('rejects rodDiameter >= boreDiameter', () => {
    assert.throws(
      () =>
        evaluateHydraulicCylinder({
          boreDiameterMM: 80,
          rodDiameterMM: 80,
          strokeMM: 300,
          supplyPressureBar: 160,
          pumpFlowLPerMin: 20,
          mountingStyle: 'fixed-pinned',
        }),
      /boreDiameterMM/,
    );
  });
});
