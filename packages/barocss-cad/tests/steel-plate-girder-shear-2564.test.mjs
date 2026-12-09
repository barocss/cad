import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computePlateGirderKv,
  computePlateGirderCv2,
  analyzePlateGirderShear,
} from '../dist/index.js';

test('AISC 360 Chapter G plate buckling kv and Cv2 match stiffened & unstiffened limits', () => {
  assert.equal(computePlateGirderKv(4.0), 5.34);
  assert.equal(computePlateGirderKv(Infinity), 5.34);
  // At a/h = 1.0 => k_v = 5.34 + 4 = 9.34
  assert.ok(Math.abs(computePlateGirderKv(1.0) - 9.34) < 1e-9);

  // Stocky web h/tw = 50 (<= 1.1*sqrt(9.34*200000/345) = 80.9) => Cv2 = 1.0
  assert.equal(computePlateGirderCv2(50, 9.34, 345, 200000), 1.0);
  // Slender web h/tw = 160 (> 1.37*73.5 = 100.8) => elastic buckling Cv2 < 0.4
  const cvSlender = computePlateGirderCv2(160, 9.34, 345, 200000);
  assert.ok(cvSlender > 0.25 && cvSlender < 0.45);
});

test('stiffened bridge plate girder Tension-Field Action increases shear capacity above web buckling', () => {
  // 1800 mm deep web, 10 mm thick (h/tw = 180), stiffener spacing a = 2400 mm (a/h = 1.333), Fy = 345 MPa
  const base = {
    webDepthMm: 1800,
    webThicknessMm: 10,
    stiffenerSpacingMm: 2400,
    compFlangeWidthMm: 450,
    compFlangeThicknessMm: 28,
    yieldStressMpa: 345,
    appliedShearVuKn: 1600,
  };

  const withTfa = analyzePlateGirderShear({ ...base, enableTensionFieldAction: true });
  const noTfa = analyzePlateGirderShear({ ...base, enableTensionFieldAction: false });

  // Plastic shear Vp = 0.6 * 345 * 18000 / 1000 = 3726 kN
  assert.ok(Math.abs(withTfa.plasticShearVpKn - 3726) < 1e-6);
  assert.equal(withTfa.tensionFieldEligible, true);
  assert.ok(withTfa.tensionFieldContributionKn > 500);
  assert.ok(withTfa.designShearPhiVnKn > noTfa.designShearPhiVnKn * 1.5);
  assert.equal(withTfa.passesShearCheck, true);
  // Unstiffened/no-TFA buckling-only panel cannot carry 1600 kN
  assert.equal(noTfa.passesShearCheck, false);
});

test('transverse stiffener inertia check flags undersized stiffeners', () => {
  const resFail = analyzePlateGirderShear({
    webDepthMm: 1600,
    webThicknessMm: 10,
    stiffenerSpacingMm: 1600,
    compFlangeWidthMm: 400,
    compFlangeThicknessMm: 25,
    yieldStressMpa: 345,
    appliedShearVuKn: 1800,
    providedStiffenerInertiaMm4: 1e5, // too small
  });
  assert.equal(resFail.passesStiffenerCheck, false);
  assert.ok(resFail.requiredStiffenerInertiaIstMinMm4 > 5e5);

  const resPass = analyzePlateGirderShear({
    webDepthMm: 1600,
    webThicknessMm: 10,
    stiffenerSpacingMm: 1600,
    compFlangeWidthMm: 400,
    compFlangeThicknessMm: 25,
    yieldStressMpa: 345,
    appliedShearVuKn: 1800,
    providedStiffenerInertiaMm4: resFail.requiredStiffenerInertiaIstMinMm4 * 1.2,
  });
  assert.equal(resPass.passesStiffenerCheck, true);
  assert.equal(resPass.passesAllChecks, true);
});
