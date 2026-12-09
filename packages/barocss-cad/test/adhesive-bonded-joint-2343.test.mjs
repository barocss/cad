import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  STRUCTURAL_ADHESIVES,
  analyzeSingleLapAdhesiveJoint,
  analyzeDoubleLapAdhesiveJoint,
} from '../dist/index.js';

describe('Wave 15 Item 1 (#2343) — Structural Adhesive Lap Joints (Volkersen & Goland-Reissner)', () => {
  it('verifies exact Volkersen shear-lag equilibrium, symmetric concentration factor, and Goland-Reissner peel stress', () => {
    const adh = STRUCTURAL_ADHESIVES['epoxy-toughened'];
    const L = 25;
    const b = 25;
    const F = 5000; // tau_avg = 8 MPa
    const ta = 0.2;
    const E = 70000;
    const t = 2.0;

    const res = analyzeSingleLapAdhesiveJoint({
      adhesive: 'epoxy-toughened',
      tensileLoadN: F,
      widthMM: b,
      overlapLengthMM: L,
      bondlineThicknessMM: ta,
      adherend1ModulusMPa: E,
      adherend1ThicknessMM: t,
      profileSampleCount: 101,
    });

    // Exact Volkersen omega & symmetric edge concentration factor (omega*L/2) / tanh(omega*L/2)
    const expectedOmega = Math.sqrt((adh.shearModulusMPa / ta) * (2 / (E * t)));
    const halfWL = 0.5 * expectedOmega * L;
    const expectedScf = halfWL / Math.tanh(halfWL);
    assert.ok(Math.abs(res.averageShearStressMPa - 8.0) < 1e-12);
    assert.ok(Math.abs(res.volkersenOmegaPerMM - expectedOmega) < 1e-12);
    assert.ok(Math.abs(res.shearConcentrationFactor - expectedScf) < 1e-9);
    assert.ok(res.maxShearStressMPa > res.averageShearStressMPa * 2.0);
    assert.ok(res.minShearStressMPa < res.averageShearStressMPa);

    // Numerical trapezoidal integral of shearProfile must equal averageShearStressMPa (force equilibrium!)
    let integral = 0;
    for (let i = 1; i < res.shearProfile.length; i++) {
      const dx = res.shearProfile[i].xMM - res.shearProfile[i - 1].xMM;
      integral += 0.5 * (res.shearProfile[i - 1].shearStressMPa + res.shearProfile[i].shearStressMPa) * dx;
    }
    assert.ok(Math.abs(integral / L - res.averageShearStressMPa) / res.averageShearStressMPa < 0.005);

    // Goland-Reissner k lies in (0, 1) and predicts significant edge peel stress
    assert.ok(res.golandReissnerMomentFactorK > 0.2 && res.golandReissnerMomentFactorK < 1.0);
    assert.ok(res.maxPeelStressMPa > res.averageShearStressMPa);

    // Compliant polyurethane adhesive lowers shear-lag peaking vs stiff epoxy
    const pu = analyzeSingleLapAdhesiveJoint({
      adhesive: 'polyurethane-structural',
      tensileLoadN: F,
      widthMM: b,
      overlapLengthMM: L,
      bondlineThicknessMM: ta,
      adherend1ModulusMPa: E,
      adherend1ThicknessMM: t,
    });
    assert.ok(pu.shearConcentrationFactor < res.shearConcentrationFactor);
  });

  it('verifies symmetric double-lap joint cuts average shear in half and captures stiffness-imbalance peak shifting', () => {
    const balanced = analyzeDoubleLapAdhesiveJoint({
      adhesive: 'epoxy-toughened',
      tensileLoadN: 5000,
      widthMM: 25,
      overlapLengthMM: 25,
      bondlineThicknessMM: 0.2,
      innerAdherendModulusMPa: 70000,
      innerAdherendThicknessMM: 4.0,
      outerStrapModulusMPa: 70000,
      outerStrapThicknessMM: 2.0, // E_i*t_i == 2*E_o*t_o -> psi = 1.0 balanced!
      profileSampleCount: 21,
    });
    assert.ok(Math.abs(balanced.averageShearStressMPa - 4.0) < 1e-12);
    assert.ok(Math.abs(balanced.stiffnessBalanceRatioPsi - 1.0) < 1e-12);
    // Symmetric ends have identical shear stress when psi = 1
    const leftEnd = balanced.shearProfile[0].shearStressMPa;
    const rightEnd = balanced.shearProfile[balanced.shearProfile.length - 1].shearStressMPa;
    assert.ok(Math.abs(leftEnd - rightEnd) < 1e-9);

    // Unbalanced double-lap (stiff steel inner plate, thinner aluminum straps -> psi > 1) shifts peak to x = +L/2
    const unbalanced = analyzeDoubleLapAdhesiveJoint({
      adhesive: 'epoxy-toughened',
      tensileLoadN: 5000,
      widthMM: 25,
      overlapLengthMM: 25,
      bondlineThicknessMM: 0.2,
      innerAdherendModulusMPa: 205000,
      innerAdherendThicknessMM: 4.0,
      outerStrapModulusMPa: 70000,
      outerStrapThicknessMM: 1.5,
      profileSampleCount: 21,
    });
    assert.ok(unbalanced.stiffnessBalanceRatioPsi > 3.0);
    const uLeft = unbalanced.shearProfile[0].shearStressMPa;
    const uRight = unbalanced.shearProfile[unbalanced.shearProfile.length - 1].shearStressMPa;
    assert.ok(uRight > uLeft * 2.0, `unbalanced peak shifted to stiffer end: right=${uRight} vs left=${uLeft}`);
  });
});
