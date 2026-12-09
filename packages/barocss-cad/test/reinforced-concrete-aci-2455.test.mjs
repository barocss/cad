import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateRcBeamAci318 } from '../dist/index.js';

describe('Wave 33 Item 1 (#2455) — ACI 318-19 Reinforced Concrete Flexural & Shear Beam', () => {
  it('evaluates a tension-controlled 300x500 mm RC beam with #10M stirrups per ACI 318-19', () => {
    // b = 300 mm, d = 500 mm, f'c = 28 MPa (beta1 = 0.85), fy = 420 MPa, As = 1500 mm^2 (3-25M bars)
    // a = 1500*420 / (0.85*28*300) = 88.235 mm, c = 103.806 mm, eps_t = 0.003*(396.194/103.806) = 0.01145 -> tension-controlled (phi = 0.90)
    // M_n = 1500*420*(500 - 44.118)*1e-6 = 287.21 kN·m, phi*M_n = 258.49 kN·m
    const res = evaluateRcBeamAci318({
      widthMM: 300,
      effectiveDepthMM: 500,
      concreteFcMPa: 28,
      steelFyMPa: 420,
      tensionSteelAreaMM2: 1500,
      factoredMomentKNm: 220,
      factoredShearKN: 200,
      stirrupAreaMM2: 142, // 2-leg #10M
      stirrupSpacingMM: 200,
    });

    assert.equal(res.beta1, 0.85);
    assert.equal(res.behavior, 'tension-controlled');
    assert.equal(res.phiFlexure, 0.9);
    assert.ok(Math.abs(res.stressBlockDepthMM - 88.235) < 0.05);
    assert.ok(Math.abs(res.designMomentCapacityKNm - 258.49) < 0.2);
    assert.equal(res.flexurePass, true);
    assert.equal(res.shearPass, true);
    assert.equal(res.overallPass, true);
    // V_c = 0.17 * sqrt(28) * 300 * 500 * 1e-3 = 134.93 kN; V_s = 142 * 420 * 500 / 200 * 1e-3 = 149.1 kN
    assert.ok(Math.abs(res.concreteShearVcKN - 134.93) < 0.2);
    assert.ok(Math.abs(res.stirrupShearVsKN - 149.1) < 0.2);
  });

  it('reduces phi in over-reinforced transition/compression-controlled sections and checks beta1 for HSC', () => {
    const overReinf = evaluateRcBeamAci318({
      widthMM: 300,
      effectiveDepthMM: 450,
      concreteFcMPa: 42, // beta1 = 0.85 - 0.05*(14/7) = 0.75
      steelFyMPa: 420,
      tensionSteelAreaMM2: 5200,
      factoredMomentKNm: 500,
      factoredShearKN: 100,
    });
    assert.ok(Math.abs(overReinf.beta1 - 0.75) < 1e-9);
    assert.notEqual(overReinf.behavior, 'tension-controlled');
    assert.ok(overReinf.phiFlexure < 0.9);
  });

  it('fails stirrup spacing check when spacing exceeds d/2', () => {
    const badSpacing = evaluateRcBeamAci318({
      widthMM: 300,
      effectiveDepthMM: 500,
      concreteFcMPa: 28,
      steelFyMPa: 420,
      tensionSteelAreaMM2: 1500,
      factoredMomentKNm: 150,
      factoredShearKN: 120,
      stirrupAreaMM2: 142,
      stirrupSpacingMM: 350, // > d/2 = 250 mm
    });
    assert.equal(badSpacing.stirrupSpacingPass, false);
    assert.equal(badSpacing.shearPass, false);
  });
});
