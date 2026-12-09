import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeWinterEffectiveWidth,
  computeEdgeStiffenedFlangeK,
  analyzeColdFormedSteelCSection,
} from '../dist/index.js';

test('Winter effective width matches AISI S100 lambda <= 0.673 and local buckling reduction', () => {
  // Stocky stiffened element (w/t = 20, k = 4, Fy = 345 MPa, E = 203000 MPa):
  // lambda = (1.052/2) * 20 * sqrt(345/203000) ≈ 0.4337 <= 0.673 => rho = 1
  const stocky = computeWinterEffectiveWidth(40, 2.0, 345, 4.0, 203000);
  assert.equal(stocky.isFullyEffective, true);
  assert.equal(stocky.reductionFactorRho, 1.0);
  assert.equal(stocky.effectiveWidthMm, 40);

  // Slender stiffened element (w/t = 60, k = 4, Fy = 345 MPa):
  // lambda ≈ 1.301 => rho = (1 - 0.22/1.301)/1.301 ≈ 0.639
  const slender = computeWinterEffectiveWidth(60, 1.0, 345, 4.0, 203000);
  assert.equal(slender.isFullyEffective, false);
  assert.ok(slender.slendernessLambda > 1.25 && slender.slendernessLambda < 1.35);
  assert.ok(slender.reductionFactorRho > 0.60 && slender.reductionFactorRho < 0.68);
  assert.ok(slender.effectiveWidthMm < slender.flatWidthMm);
});

test('AISI S100 600S162-54 lipped C-stud local buckling vs unlipped track', () => {
  // Standard 600S162-54 stud: D = 152.4 mm, B = 41.3 mm, lip = 12.7 mm, t = 1.438 mm, Grade 50
  const stud = analyzeColdFormedSteelCSection({
    depthMm: 152.4,
    flangeWidthMm: 41.3,
    lipLengthMm: 12.7,
    thicknessMm: 1.438,
    grade: 'grade50',
    appliedMomentKnM: 3.0,
    appliedAxialKn: 10.0,
  });

  // Gross area ~ 340-390 mm^2, Ix ~ 1.2-1.5e6 mm^4, phiMn ~ 4.5-6.5 kN*m
  assert.ok(stud.grossAreaMm2 > 320 && stud.grossAreaMm2 < 400);
  assert.ok(stud.grossInertiaIxMm4 > 1.1e6 && stud.grossInertiaIxMm4 < 1.6e6);
  assert.ok(stud.effectiveInertiaIxEffMm4 <= stud.grossInertiaIxMm4);
  assert.ok(stud.designMomentPhiMnKnM > 4.0 && stud.designMomentPhiMnKnM < 7.5);
  assert.ok(stud.stubColumnDesignPhiPnKn > 55 && stud.stubColumnDesignPhiPnKn < 110);
  assert.equal(stud.passesDesign, true);

  // Unlipped track (lip = 0) has unstiffened flange k = 0.43 and much lower flexural capacity
  const track = analyzeColdFormedSteelCSection({
    depthMm: 152.4,
    flangeWidthMm: 41.3,
    lipLengthMm: 0,
    thicknessMm: 1.438,
    grade: 'grade50',
  });
  assert.equal(track.flangeEffective.bucklingCoeffK, 0.43);
  assert.ok(track.designMomentPhiMnKnM < stud.designMomentPhiMnKnM * 0.85);
});

test('edge stiffener buckling coefficient k increases with stiffening lip depth', () => {
  const kNoLip = computeEdgeStiffenedFlangeK(50, 0, 1.2, 345);
  const kSmallLip = computeEdgeStiffenedFlangeK(50, 6, 1.2, 345);
  const kDeepLip = computeEdgeStiffenedFlangeK(50, 14, 1.2, 345);
  assert.equal(kNoLip, 0.43);
  assert.ok(kSmallLip > kNoLip);
  assert.ok(kDeepLip >= kSmallLip && kDeepLip <= 4.0);
});
