import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeDuctBranchPressureLoss,
  solveFanSystemOperatingPoint,
  applyFanAffinityLaws,
} from '../dist/index.js';

describe('Wave 16 Item 4 (#2349) — ASHRAE HVAC Duct Pressure Drop, Fan Operating Point & Affinity Laws', () => {
  it('evaluates ASHRAE Huebscher equivalent diameter, Haaland Darcy friction, minor losses, and quiet velocity limits', () => {
    // Rectangular 600 x 300 mm galvanized trunk carrying 1.2 m^3/s over 25 m with local elbows (sumK = 1.8)
    const rect = analyzeDuctBranchPressureLoss({
      section: { kind: 'rectangular', widthMM: 600, heightMM: 300 },
      airflowM3PerSec: 1.2,
      lengthM: 25,
      sumLocalLossK: 1.8,
      roughnessMM: 0.09,
    });
    const expectedDh = (2 * 600 * 300) / (600 + 300); // 400 mm
    const expectedDe = (1.30 * Math.pow(600 * 300, 0.625)) / Math.pow(900, 0.25);
    assert.ok(Math.abs(rect.hydraulicDiameterMM - expectedDh) < 1e-12);
    assert.ok(Math.abs(rect.huebscherEquivalentDiameterMM - expectedDe) < 1e-9);
    assert.ok(Math.abs(rect.airVelocityMPerSec - 1.2 / 0.18) < 1e-12); // 6.67 m/s
    assert.equal(rect.passesQuietVelocityLimit, true);
    assert.ok(rect.reynoldsNumber > 1e5);
    assert.ok(rect.darcyFrictionFactor > 0.01 && rect.darcyFrictionFactor < 0.03);
    assert.ok(Math.abs(rect.totalPressureLossPa - (rect.frictionLossPa + rect.minorFittingLossPa)) < 1e-12);

    // Equivalent Huebscher round duct carries same airflow with closely matched friction drop per meter
    const eqRound = analyzeDuctBranchPressureLoss({
      section: { kind: 'round', diameterMM: rect.huebscherEquivalentDiameterMM },
      airflowM3PerSec: 1.2,
      lengthM: 25,
      roughnessMM: 0.09,
    });
    assert.ok(
      Math.abs(eqRound.frictionLossPaPerM - rect.frictionLossPaPerM) / rect.frictionLossPaPerM < 0.05,
      `Huebscher round dP/m=${eqRound.frictionLossPaPerM} vs rect=${rect.frictionLossPaPerM}`,
    );

    // Undersized high-velocity duct trips quiet velocity limit (> 10 m/s)
    const noisy = analyzeDuctBranchPressureLoss({
      section: { kind: 'round', diameterMM: 250 },
      airflowCfm: 2000,
      lengthM: 10,
      maxQuietVelocityMPerSec: 10,
    });
    assert.equal(noisy.passesQuietVelocityLimit, false);
  });

  it('solves exact fan-system operating point intersection and AMCA 210 affinity law speed/diameter scaling', () => {
    // Quadratic fan curve: P_fan(Q) = 600 - 100 * Q^2; System curve: P_sys(Q) = 150 * Q^2
    // Exact analytical intersection: 600 - 100*Q^2 = 150*Q^2 => 250*Q^2 = 600 => Q* = sqrt(2.4), P* = 360 Pa!
    const polyOp = solveFanSystemOperatingPoint({
      fanCurvePolyCoeffs: [600, 0, -100],
      systemResistanceCoeffPaSec2PerM6: 150,
      fanEfficiency: 0.72,
      motorEfficiency: 0.90,
    });
    const expectedQ = Math.sqrt(2.4);
    assert.ok(Math.abs(polyOp.operatingFlowM3PerSec - expectedQ) < 1e-9);
    assert.ok(Math.abs(polyOp.operatingStaticPressurePa - 360) < 1e-9);
    assert.ok(Math.abs(polyOp.airPowerW - expectedQ * 360) < 1e-6);
    assert.ok(Math.abs(polyOp.shaftPowerW - polyOp.airPowerW / 0.72) < 1e-6);

    // Tabulated piecewise-linear fan curve intersection with duct K_sys
    const duct = analyzeDuctBranchPressureLoss({
      section: { kind: 'round', diameterMM: 400 },
      airflowM3PerSec: 1.5,
      lengthM: 30,
      sumLocalLossK: 2.5,
    });
    const tabOp = solveFanSystemOperatingPoint({
      fanCurvePoints: [
        { flowM3PerSec: 0, staticPressurePa: 500 },
        { flowM3PerSec: 1.0, staticPressurePa: 420 },
        { flowM3PerSec: 2.0, staticPressurePa: 260 },
        { flowM3PerSec: 3.0, staticPressurePa: 0 },
      ],
      systemResistanceCoeffPaSec2PerM6: duct.systemResistanceCoeffPaSec2PerM6,
    });
    assert.ok(tabOp.operatingFlowM3PerSec > 1.0 && tabOp.operatingFlowM3PerSec < 3.0);
    assert.ok(tabOp.electricalInputPowerW > tabOp.shaftPowerW && tabOp.shaftPowerW > tabOp.airPowerW);

    // AMCA 210 Fan Affinity Laws: +20% speed -> Q*1.2, P*1.44, Power*1.728!
    const aff = applyFanAffinityLaws({
      baseFlowM3PerSec: 2.0,
      baseStaticPressurePa: 400,
      baseShaftPowerW: 1000,
      baseSpeedRPM: 1000,
      baseImpellerDiameterMM: 500,
      newSpeedRPM: 1200,
    });
    assert.ok(Math.abs(aff.scaledFlowM3PerSec - 2.4) < 1e-12);
    assert.ok(Math.abs(aff.scaledStaticPressurePa - 576) < 1e-12);
    assert.ok(Math.abs(aff.scaledShaftPowerW - 1728) < 1e-12);
  });
});
