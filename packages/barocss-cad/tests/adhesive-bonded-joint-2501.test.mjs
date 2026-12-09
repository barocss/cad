import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeAdhesiveLapJoint } from '../dist/index.js';

const AL_7075 = {
  modulusMPa: 71700,
  poissonRatio: 0.33,
  thicknessMM: 2.0,
  yieldStrengthMPa: 500,
};

const EPOXY_FM73 = {
  name: 'FM73 Toughened Epoxy',
  modulusMPa: 2300,
  shearModulusMPa: 850,
  thicknessMM: 0.2,
  shearStrengthMPa: 38,
  peelStrengthMPa: 45,
  plasticShearStrainToFailure: 0.35,
};

test('Volkersen shear-lag concentration and Goland-Reissner peel in single-lap vs double-lap joint', () => {
  // Single-lap Al-to-Al bonded joint: 25 mm overlap x 25 mm width, P = 8000 N
  const single = analyzeAdhesiveLapJoint({
    jointKind: 'single-lap',
    adherend1: AL_7075,
    adhesive: EPOXY_FM73,
    overlapLengthMM: 25,
    bondWidthMM: 25,
    appliedLoadN: 8000,
  });

  // Average shear stress = 8000 / (25 * 25) = 12.8 MPa
  assert.ok(Math.abs(single.averageShearStressMPa - 12.8) < 1e-9);
  // Balanced Volkersen concentration factor = beta * coth(beta) > 1
  const expectedK = single.volkersenBetaHalfL / Math.tanh(single.volkersenBetaHalfL);
  assert.ok(Math.abs(single.shearConcentrationFactor - expectedK) < 1e-6);
  assert.ok(single.peakVolkersenShearMPa > single.minVolkersenShearMPa * 2);

  // Goland-Reissner bending factor k in (0, 1) and substantial edge peel stress
  assert.ok(single.golandReissnerBendingFactorK > 0.2 && single.golandReissnerBendingFactorK < 1.0);
  assert.ok(single.peakPeelStressMPa > 10);
  assert.ok(single.hartSmithUltimateLoadN > 15000);
  assert.ok(single.hartSmithSafetyFactor > 1.8);

  // Symmetric double-lap eliminates eccentric peel and roughly doubles ultimate capacity
  const dbl = analyzeAdhesiveLapJoint({
    jointKind: 'double-lap',
    adherend1: { ...AL_7075, thicknessMM: 4.0 },
    adherend2: AL_7075,
    adhesive: EPOXY_FM73,
    overlapLengthMM: 25,
    bondWidthMM: 25,
    appliedLoadN: 8000,
  });
  assert.equal(dbl.golandReissnerBendingFactorK, 0);
  assert.equal(dbl.peakPeelStressMPa, 0);
  assert.ok(Math.abs(dbl.averageShearStressMPa - 6.4) < 1e-9);
  assert.ok(dbl.hartSmithUltimateLoadN > single.hartSmithUltimateLoadN * 1.8);
});

test('Unbalanced adherends skew Volkersen peak shear toward the less stiff adherend end', () => {
  const unbalanced = analyzeAdhesiveLapJoint({
    jointKind: 'single-lap',
    adherend1: { modulusMPa: 200000, thicknessMM: 3.0, yieldStrengthMPa: 400 }, // stiff steel
    adherend2: { modulusMPa: 70000, thicknessMM: 1.5, yieldStrengthMPa: 300 }, // thin Al
    adhesive: EPOXY_FM73,
    overlapLengthMM: 25,
    bondWidthMM: 25,
    appliedLoadN: 6000,
  });

  const leftEnd = unbalanced.profile[0].volkersenShearStressMPa;
  const rightEnd = unbalanced.profile[unbalanced.profile.length - 1].volkersenShearStressMPa;
  // Stiffness imbalance psi = (E1*t1)/(E2*t2) > 1 causes asymmetric end peaks
  assert.ok(Math.abs(rightEnd - leftEnd) > 5.0);
  assert.ok(rightEnd > leftEnd);
});
