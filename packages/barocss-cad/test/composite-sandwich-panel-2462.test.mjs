import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCompositeSandwichPanel } from '../dist/index.js';

describe('Wave 34 Item 1 (#2462) — Composite Sandwich Panel Mechanics & Failure Modes', () => {
  it('computes CFRP-honeycomb sandwich flexural/shear deflection and five failure modes', () => {
    // 1000 mm span, 200 mm wide, 1.0 mm CFRP facesheets (Ef=70 GPa), 20 mm Nomex honeycomb (Gc=45 MPa, Ecz=140 MPa)
    const res = evaluateCompositeSandwichPanel({
      loadCase: 'simply-supported-center',
      spanMM: 1000,
      widthMM: 200,
      facesheetThicknessMM: 1.0,
      coreThicknessMM: 20,
      totalLoadN: 4000,
      facesheetModulusMPa: 70000,
      facesheetStrengthMPa: 550,
      coreShearModulusMPa: 45,
      coreFlatwiseModulusMPa: 140,
      coreShearStrengthMPa: 1.8,
      honeycombCellSizeMM: 4.8,
    });

    assert.equal(res.totalThicknessMM, 22);
    assert.equal(res.centroidDistanceMM, 21);
    assert.ok(res.bendingDeflectionMM > 0 && res.shearDeflectionMM > 0);
    assert.ok(res.shearDeflectionFraction > 0.1 && res.shearDeflectionFraction < 0.5);
    // Max moment = 4000*1000/4 = 1e6 N·mm -> sigma_f = 1e6 / (200*1*21) = 238.1 MPa
    assert.ok(Math.abs(res.facesheetStressMPa - 238.095) < 0.1);
    // Max shear = 2000 N -> tau_c = 2000 / (200*21) = 0.476 MPa
    assert.ok(Math.abs(res.coreShearStressMPa - 0.4762) < 0.01);
    assert.ok(res.wrinklingStressMPa > 300);
    assert.ok(res.dimplingStressMPa > 5000);
    assert.ok(res.minSafetyFactor > 1.3);
  });

  it('identifies core-shear governing failure on short stubby foam-core beams', () => {
    const stubby = evaluateCompositeSandwichPanel({
      loadCase: 'simply-supported-center',
      spanMM: 200,
      widthMM: 100,
      facesheetThicknessMM: 1.5,
      coreThicknessMM: 25,
      totalLoadN: 6000,
      facesheetModulusMPa: 70000,
      facesheetStrengthMPa: 600,
      coreShearModulusMPa: 25,
      coreFlatwiseModulusMPa: 60,
      coreShearStrengthMPa: 0.9,
    });
    assert.equal(stubby.governingFailureMode, 'core-shear');
    assert.equal(stubby.passesAllModes, false);
    assert.ok(stubby.shearDeflectionFraction > 0.6);
  });

  it('supports UDL and cantilever load cases with cantilever deflecting > 16x more than center SS', () => {
    const common = {
      spanMM: 800,
      widthMM: 150,
      facesheetThicknessMM: 1.0,
      coreThicknessMM: 15,
      totalLoadN: 1000,
      facesheetModulusMPa: 65000,
      facesheetStrengthMPa: 500,
      coreShearModulusMPa: 50,
      coreFlatwiseModulusMPa: 150,
      coreShearStrengthMPa: 2.0,
    };
    const ss = evaluateCompositeSandwichPanel({ ...common, loadCase: 'simply-supported-center' });
    const cant = evaluateCompositeSandwichPanel({ ...common, loadCase: 'cantilever-tip' });
    assert.ok(Math.abs(cant.bendingDeflectionMM / ss.bendingDeflectionMM - 16) < 1e-6);
    assert.ok(Math.abs(cant.shearDeflectionMM / ss.shearDeflectionMM - 4) < 1e-6);
  });
});
