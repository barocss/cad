import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeHeadedStudStrength,
  analyzeCompositeSteelBeamAisc,
} from '../dist/index.js';

test('AISC 360 Eq. I8-1 headed shear-stud nominal capacity matches steel vs concrete limits', () => {
  // 19 mm stud (Asa = 283.53 mm^2), f'c = 28 MPa, Ec = 26750 MPa, Fu = 450 MPa
  const qnDeck = computeHeadedStudStrength({
    studDiameterMm: 19,
    concreteFcMPa: 28,
    concreteEcMPa: 26750,
    studFuMPa: 450,
    rg: 1.0,
    rp: 0.75,
  });
  // Steel limit: 1.0 * 0.75 * 283.53 * 450 / 1000 = 95.69 kN (< concrete limit 122.7 kN)
  assert.ok(Math.abs(qnDeck - 95.69) < 0.15);

  const qnSolid = computeHeadedStudStrength({
    studDiameterMm: 19,
    concreteFcMPa: 28,
    concreteEcMPa: 26750,
    studFuMPa: 450,
    rg: 1.0,
    rp: 1.0,
  });
  // Concrete limit governs: 0.5 * 283.53 * sqrt(28 * 26750) / 1000 = 122.7 kN
  assert.ok(Math.abs(qnSolid - 122.7) < 0.3);
});

test('AISC 360 composite W18x35 floor beam full vs partial composite action & L/360 deflection', () => {
  // Typical office floor beam: W460x52 (W18x35), span 9.14 m (30 ft), spacing 3.05 m (10 ft)
  // Slab 140 mm total with 51 mm metal deck -> 89 mm solid concrete above deck, f'c = 28 MPa
  const fullComp = analyzeCompositeSteelBeamAisc({
    spanM: 9.14,
    beamSpacingM: 3.05,
    steelDepthMm: 450,
    steelFlangeWidthMm: 152,
    steelFlangeThicknessMm: 10.8,
    steelWebThicknessMm: 7.6,
    steelAreaMm2: 6650,
    steelIxMm4: 2.12e8,
    steelFyMPa: 345,
    totalSlabThicknessMm: 140,
    deckHeightMm: 51,
    concreteFcMPa: 28,
    studDiameterMm: 19,
    studsPerHalfSpan: 26, // 26 * 95.7 kN = 2488 kN > As*Fy = 2294 kN -> 100% full composite
    factoredMomentKNm: 580,
    serviceLiveLoadKNPerM: 12.0,
  });

  assert.equal(fullComp.isFullComposite, true);
  assert.equal(fullComp.compositeDegreePct, 100);
  assert.equal(fullComp.pnaLocation, 'concrete-slab');
  // Effective width = min(9140/4 = 2285, 3050) = 2285 mm
  assert.ok(Math.abs(fullComp.effectiveSlabWidthMm - 2285) < 1e-6);
  // Full composite phi*Mn for W460x52 with 140 mm slab is ~ 700 kN*m
  assert.ok(fullComp.designMomentKNm > 650 && fullComp.designMomentKNm < 760);
  assert.ok(fullComp.effectiveIxMm4 > fullComp.transformedIxMm4 * 0.99);
  assert.ok(fullComp.liveLoadDeflectionMm < fullComp.liveDeflectionLimitMm);
  assert.equal(fullComp.passesAiscChecks, true);

  // Partial composite (12 studs/half-span ~ 50% composite) shifts PNA into steel & reduces Mn and I_eff
  const partialComp = analyzeCompositeSteelBeamAisc({
    spanM: 9.14,
    beamSpacingM: 3.05,
    steelDepthMm: 450,
    steelFlangeWidthMm: 152,
    steelFlangeThicknessMm: 10.8,
    steelWebThicknessMm: 7.6,
    steelAreaMm2: 6650,
    steelIxMm4: 2.12e8,
    steelFyMPa: 345,
    totalSlabThicknessMm: 140,
    deckHeightMm: 51,
    concreteFcMPa: 28,
    studDiameterMm: 19,
    studsPerHalfSpan: 12,
    factoredMomentKNm: 520,
    serviceLiveLoadKNPerM: 12.0,
  });

  assert.equal(partialComp.isFullComposite, false);
  assert.ok(partialComp.compositeDegreePct > 45 && partialComp.compositeDegreePct < 55);
  assert.notEqual(partialComp.pnaLocation, 'concrete-slab');
  assert.ok(partialComp.designMomentKNm < fullComp.designMomentKNm);
  assert.ok(partialComp.effectiveIxMm4 < fullComp.effectiveIxMm4);
  assert.ok(partialComp.liveLoadDeflectionMm > fullComp.liveLoadDeflectionMm);
});
