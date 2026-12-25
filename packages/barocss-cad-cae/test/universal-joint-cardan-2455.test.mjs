import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCardanJoint,
  evaluateDoubleCardanDriveline,
} from '../src/index.ts';

describe('Wave 33 Item 4 (#2455) — Hooke/Cardan Universal Joint & Double-Cardan Driveline', () => {
  it('computes exact Cardan velocity fluctuation, peak acceleration & secondary yoke bending couple', () => {
    // At beta = 30 deg: min ratio = cos(30) = 0.866025, max ratio = 1/cos(30) = 1.154701
    // fluctuation = (1.154701 - 0.866025)*100 = 28.8675%
    const res = evaluateCardanJoint({
      jointAngleDeg: 30,
      inputSpeedRpm: 1200,
      inputTorqueNm: 200,
      shaftAngleDeg: 0,
    });

    assert.ok(Math.abs(res.minSpeedRatio - Math.cos(Math.PI / 6)) < 1e-9);
    assert.ok(Math.abs(res.maxSpeedRatio - 1 / Math.cos(Math.PI / 6)) < 1e-9);
    assert.ok(Math.abs(res.instantaneousSpeedRatio - res.maxSpeedRatio) < 1e-9);
    assert.ok(Math.abs(res.speedFluctuationPct - 28.8675) < 0.005);
    assert.ok(Math.abs(res.peakAccelShaftAngleDeg - 37.02) < 0.1, `theta*=${res.peakAccelShaftAngleDeg}`);
    assert.ok(res.peakAngularAccelRadPerS2 > 4000);
    // Secondary yoke bending couple M_sec = T * tan(30 deg) = 115.47 N·m
    assert.ok(Math.abs(res.maxSecondaryBendingCoupleNm - 200 * Math.tan(Math.PI / 6)) < 1e-6);
  });

  it('cancels fluctuations in properly phased double-Cardan driveline and detects phase error', () => {
    const phased = evaluateDoubleCardanDriveline({
      joint1AngleDeg: 8,
      joint2AngleDeg: 8,
      yokePhaseErrorDeg: 0,
      shaftOuterDiameterMM: 76,
      shaftInnerDiameterMM: 71,
      shaftLengthMM: 1400,
      operatingRpm: 3500,
    });
    const outOfPhase = evaluateDoubleCardanDriveline({
      joint1AngleDeg: 8,
      joint2AngleDeg: 8,
      yokePhaseErrorDeg: 90,
      shaftOuterDiameterMM: 76,
      shaftInnerDiameterMM: 71,
      shaftLengthMM: 1400,
      operatingRpm: 3500,
    });

    assert.equal(phased.constantVelocityAchieved, true);
    assert.ok(phased.equivalentTorsionalAngleDeg < 1e-9);
    assert.equal(phased.passesSaeTorsionalGuideline, true);
    // Steel 76x2.5 mm tube over 1400 mm span: first critical speed ~ 6300-6900 rpm
    assert.ok(
      phased.firstCriticalWhirlSpeedRpm > 6000 && phased.firstCriticalWhirlSpeedRpm < 7200,
      `ncr=${phased.firstCriticalWhirlSpeedRpm}`,
    );
    assert.equal(phased.safeWhirlMargin, true);

    // 90 deg yoke phase error doubles angle instead of cancelling: beta_eq = 8 + 8 = 16 deg!
    assert.ok(Math.abs(outOfPhase.equivalentTorsionalAngleDeg - 16) < 1e-6);
    assert.equal(outOfPhase.constantVelocityAchieved, false);
    assert.equal(outOfPhase.passesSaeTorsionalGuideline, false);
  });

  it('rejects out-of-range articulation angles and invalid tube dimensions', () => {
    assert.throws(
      () =>
        evaluateCardanJoint({
          jointAngleDeg: 55,
          inputSpeedRpm: 1000,
          inputTorqueNm: 50,
        }),
      /jointAngleDeg/,
    );
    assert.throws(
      () =>
        evaluateDoubleCardanDriveline({
          joint1AngleDeg: 5,
          joint2AngleDeg: 5,
          shaftOuterDiameterMM: 60,
          shaftInnerDiameterMM: 62,
          shaftLengthMM: 1000,
          operatingRpm: 2000,
        }),
      /shaftOuterDiameterMM/,
    );
  });

  it('matches exact single-joint and compound misphased double-Cardan angular acceleration (#5196)', () => {
    // 1. Single active joint (35 deg + 0 deg at 3000 RPM) must match evaluateCardanJoint identically
    const single = evaluateCardanJoint({
      jointAngleDeg: 35,
      inputSpeedRpm: 3000,
      inputTorqueNm: 100,
    });
    const dblSingle = evaluateDoubleCardanDriveline({
      joint1AngleDeg: 35,
      joint2AngleDeg: 0,
      yokePhaseErrorDeg: 0,
      shaftOuterDiameterMM: 76,
      shaftInnerDiameterMM: 71,
      shaftLengthMM: 1200,
      operatingRpm: 3000,
    });
    assert.ok(
      Math.abs(dblSingle.residualPeakAccelRadPerS2 - single.peakAngularAccelRadPerS2) < 1e-6,
      `double=${dblSingle.residualPeakAccelRadPerS2} vs single=${single.peakAngularAccelRadPerS2}`,
    );

    // 2. 90-deg misphased 30 deg + 30 deg at 3000 RPM: exact compound acceleration ~ 62,132.5 rad/s^2
    const misphased = evaluateDoubleCardanDriveline({
      joint1AngleDeg: 30,
      joint2AngleDeg: 30,
      yokePhaseErrorDeg: 90,
      shaftOuterDiameterMM: 76,
      shaftInnerDiameterMM: 71,
      shaftLengthMM: 1200,
      operatingRpm: 3000,
    });
    assert.ok(
      Math.abs(misphased.residualPeakAccelRadPerS2 - 62132.514) < 1.0,
      `expected ~62132.5 rad/s^2, got ${misphased.residualPeakAccelRadPerS2}`,
    );
  });
});
