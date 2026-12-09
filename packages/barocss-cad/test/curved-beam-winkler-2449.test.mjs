import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCurvedBeamWinkler } from '../dist/index.js';

describe('Wave 32 Item 1 (#2449) — Curved Beam Winkler-Bach Hyperbolic Bending Stress', () => {
  it('matches Shigley Ch. 3 exact neutral axis & K_i = 1.524 for rectangular curved beam', () => {
    // Rectangular: b = 20 mm, r_i = 20 mm, r_o = 60 mm (h = 40 mm, r_c = 40 mm, r_c/h = 1.0)
    // r_n = 40 / ln(3) = 36.409569 mm, e = 3.590431 mm, K_i = 1.524, K_o = 0.729
    const res = evaluateCurvedBeamWinkler({
      section: { kind: 'rectangular', widthMM: 20 },
      innerRadiusMM: 20,
      outerRadiusMM: 60,
      bendingMomentNm: 400,
      axialForceN: 10000,
      yieldStrengthMPa: 350,
    });

    assert.ok(Math.abs(res.neutralAxisRadiusMM - 36.4096) < 0.002);
    assert.ok(Math.abs(res.eccentricityMM - 3.5904) < 0.002);
    assert.ok(Math.abs(res.innerStressFactorKi - 1.524) < 0.005, `Ki=${res.innerStressFactorKi}`);
    assert.ok(Math.abs(res.outerStressFactorKo - 0.729) < 0.005, `Ko=${res.outerStressFactorKo}`);
    assert.ok(res.innerTotalStressMPa > res.straightInnerBendingStressMPa * 1.5);
    assert.ok(res.yieldSafetyFactor > 2.5 && res.yieldSafetyFactor < 3.5);
  });

  it('evaluates circular, trapezoidal crane-hook, and T-section C-frame profiles accurately', () => {
    const circ = evaluateCurvedBeamWinkler({
      section: { kind: 'circular' },
      innerRadiusMM: 30,
      outerRadiusMM: 70, // d = 40 mm, a = 20 mm, r_c = 50 mm
      bendingMomentNm: 500,
    });
    assert.ok(circ.innerStressFactorKi > 1.3 && circ.innerStressFactorKi < 1.5);
    assert.ok(circ.outerStressFactorKo < 0.85);

    // Crane hook trapezoidal section: wider at inner radius (bi=50, bo=20) reduces inner stress!
    const trapHook = evaluateCurvedBeamWinkler({
      section: { kind: 'trapezoidal', innerWidthMM: 50, outerWidthMM: 20 },
      innerRadiusMM: 40,
      outerRadiusMM: 120,
      bendingMomentNm: 2500,
      axialForceN: 25000,
    });
    const rectSameArea = evaluateCurvedBeamWinkler({
      section: { kind: 'rectangular', widthMM: 35 },
      innerRadiusMM: 40,
      outerRadiusMM: 120,
      bendingMomentNm: 2500,
      axialForceN: 25000,
    });
    assert.ok(trapHook.innerTotalStressMPa < rectSameArea.innerTotalStressMPa);

    const tFrame = evaluateCurvedBeamWinkler({
      section: { kind: 't-section', flangeWidthMM: 80, flangeThicknessMM: 20, webThicknessMM: 20 },
      innerRadiusMM: 60,
      outerRadiusMM: 160,
      bendingMomentNm: 5000,
    });
    assert.ok(tFrame.neutralAxisRadiusMM < tFrame.centroidalRadiusMM);
    assert.ok(tFrame.innerStressFactorKi > 1.1);
  });

  it('approaches K_i -> 1 and K_o -> 1 for large curvature ratio r_c / h -> infinity', () => {
    const gentle = evaluateCurvedBeamWinkler({
      section: { kind: 'rectangular', widthMM: 20 },
      innerRadiusMM: 1000,
      outerRadiusMM: 1020,
      bendingMomentNm: 100,
    });
    assert.ok(Math.abs(gentle.innerStressFactorKi - 1.0) < 0.02);
    assert.ok(Math.abs(gentle.outerStressFactorKo - 1.0) < 0.02);
  });
});
