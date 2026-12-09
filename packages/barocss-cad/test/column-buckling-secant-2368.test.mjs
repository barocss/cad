import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeEccentricColumnSecant,
  analyzeLateralTorsionalBuckling,
} from '../dist/index.js';

describe('Wave 19 Item 2 (#2368) — Eccentric Column Secant Formula & AISC 360 Lateral-Torsional Buckling', () => {
  it('verifies exact Secant stress, nonlinear eccentric yield load P_yield, lateral bowing, and P-Delta magnification', () => {
    // 50 x 50 mm square steel column, L = 2000 mm, pinned-pinned (K=1), e = 15 mm, P = 120 kN
    const A = 2500;
    const I = (50 ** 4) / 12;
    const res = analyzeEccentricColumnSecant({
      areaMM2: A,
      inertiaMM4: I,
      extremeFiberDistanceMM: 25,
      lengthMM: 2000,
      endConditionK: 1.0,
      eccentricityMM: 15,
      axialLoadN: 120000,
      elasticModulusMPa: 200000,
      yieldStrengthMPa: 250,
    });
    const expectedPcr = (Math.PI ** 2 * 200000 * I) / (2000 ** 2);
    assert.ok(Math.abs(res.eulerBucklingLoadN - expectedPcr) < 1e-6);
    assert.equal(res.isElasticallyBuckled, false);
    assert.ok(res.momentMagnificationB1 > 1.3);
    assert.ok(res.maxLateralDeflectionMM > 3.0);

    // Re-evaluating at exact maxAllowableEccentricLoadN yields maxCompressiveStressMPa === Sy (250 MPa)!
    const atYield = analyzeEccentricColumnSecant({
      areaMM2: A,
      inertiaMM4: I,
      extremeFiberDistanceMM: 25,
      lengthMM: 2000,
      endConditionK: 1.0,
      eccentricityMM: 15,
      axialLoadN: res.maxAllowableEccentricLoadN,
      elasticModulusMPa: 200000,
      yieldStrengthMPa: 250,
    });
    assert.ok(Math.abs(atYield.maxCompressiveStressMPa - 250) < 1e-4);
    assert.ok(Math.abs(atYield.loadSafetyFactor - 1.0) < 1e-6);

    // Zero eccentricity recovers concentric min(Sy*A, P_cr)
    const concentric = analyzeEccentricColumnSecant({
      areaMM2: A,
      inertiaMM4: I,
      extremeFiberDistanceMM: 25,
      lengthMM: 2000,
      eccentricityMM: 0,
      axialLoadN: 100000,
      elasticModulusMPa: 200000,
      yieldStrengthMPa: 250,
    });
    assert.ok(Math.abs(concentric.maxAllowableEccentricLoadN - Math.min(250 * A, expectedPcr)) < 1.0);
  });

  it('verifies AISC 360-22 I-beam Lateral-Torsional Buckling across plastic, inelastic, and elastic zones', () => {
    // Wide-flange steel I-beam (~W250x49): d=250, bf=200, tf=11, tw=7.4, E=200000, Sy=345 MPa
    const base = {
      sectionDepthMM: 250,
      flangeWidthMM: 200,
      flangeThicknessMM: 11,
      webThicknessMM: 7.4,
      elasticModulusMPa: 200000,
      yieldStrengthMPa: 345,
      appliedMomentNmm: 100e6,
    };

    // 1. Short braced span (Lb = 1500 mm < Lp) -> full plastic moment Mp
    const plastic = analyzeLateralTorsionalBuckling({ ...base, unbracedLengthMM: 1500 });
    assert.equal(plastic.ltbZone, 'plastic-yielding');
    assert.ok(Math.abs(plastic.nominalFlexuralStrengthMnNmm - plastic.plasticMomentMpNmm) < 1e-6);
    assert.ok(plastic.limitingLengthLpMM > 1800 && plastic.limitingLengthLrMM > plastic.limitingLengthLpMM * 2.5);

    // 2. Intermediate unbraced span (Lp < Lb < Lr) -> inelastic LTB
    const midLb = 0.5 * (plastic.limitingLengthLpMM + plastic.limitingLengthLrMM);
    const inelastic = analyzeLateralTorsionalBuckling({ ...base, unbracedLengthMM: midLb });
    assert.equal(inelastic.ltbZone, 'inelastic-ltb');
    assert.ok(inelastic.nominalFlexuralStrengthMnNmm < plastic.plasticMomentMpNmm);

    // 3. Long unbraced span (Lb > Lr) -> elastic LTB governed by Timoshenko Mcr; Cb = 1.5 raises elastic capacity 1.5x
    const longLb = plastic.limitingLengthLrMM * 1.5;
    const elastic1 = analyzeLateralTorsionalBuckling({ ...base, unbracedLengthMM: longLb, momentGradientFactorCb: 1.0 });
    const elastic15 = analyzeLateralTorsionalBuckling({ ...base, unbracedLengthMM: longLb, momentGradientFactorCb: 1.5 });
    assert.equal(elastic1.ltbZone, 'elastic-ltb');
    assert.ok(Math.abs(elastic1.nominalFlexuralStrengthMnNmm - elastic1.elasticCriticalMomentMcrNmm) < 1e-6);
    assert.ok(Math.abs(elastic15.elasticCriticalMomentMcrNmm / elastic1.elasticCriticalMomentMcrNmm - 1.5) < 1e-9);
  });
});
