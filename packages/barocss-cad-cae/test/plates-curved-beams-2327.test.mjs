import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeFlatPlateBending,
  analyzeCurvedBeamWinklerBach,
} from '../src/index.ts';

describe('Wave 13 Item 2 (#2327) — Roark Flat Plate Bending & Buckling + Winkler-Bach Curved Beam', () => {
  it('verifies exact Roark circular plate (clamped & simply-supported uniform pressure + central patch load) and rectangular plate bending + Bryan buckling', () => {
    const E = 200000;
    const nu = 0.30;
    const a = 100;
    const t = 5;
    const q = 0.2;
    const D = (E * t ** 3) / (12 * (1 - nu * nu));

    // Clamped circular plate under uniform pressure (Roark Table 11.2 Case 10b)
    const clamped = analyzeFlatPlateBending({
      shape: 'circular',
      support: 'clamped',
      radiusMM: a,
      thicknessMM: t,
      pressureMPa: q,
      elasticModulusMPa: E,
      poissonsRatio: nu,
      yieldStrengthMPa: 250,
    });
    const expectedWClamped = (q * a ** 4) / (64 * D);
    const expectedSClamped = (0.75 * q * a * a) / (t * t);
    assert.ok(Math.abs(clamped.flexuralRigidityNmm - D) / D < 1e-12);
    assert.ok(Math.abs(clamped.maxDeflectionMM - expectedWClamped) < 1e-12);
    assert.ok(Math.abs(clamped.maxBendingStressMPa - expectedSClamped) < 1e-12);
    assert.equal(clamped.peakStressLocation, 'edge');
    assert.equal(clamped.validSmallDeflectionRegime, true);
    assert.ok(Math.abs(clamped.yieldSafetyFactor - 250 / expectedSClamped) < 1e-9);

    // Simply-supported circular plate has larger deflection & peak stress at center
    const ss = analyzeFlatPlateBending({
      shape: 'circular',
      support: 'simply-supported',
      radiusMM: a,
      thicknessMM: t,
      pressureMPa: q,
      elasticModulusMPa: E,
      poissonsRatio: nu,
    });
    const expectedWSs = ((5 + nu) * q * a ** 4) / (64 * (1 + nu) * D);
    const expectedSSs = (0.375 * (3 + nu) * q * a * a) / (t * t);
    assert.ok(Math.abs(ss.maxDeflectionMM - expectedWSs) < 1e-12);
    assert.ok(Math.abs(ss.maxBendingStressMPa - expectedSSs) < 1e-12);
    assert.equal(ss.peakStressLocation, 'center');
    assert.ok(ss.maxDeflectionMM > clamped.maxDeflectionMM * 4.0);

    // Central patch load on clamped circular plate
    const patch = analyzeFlatPlateBending({
      shape: 'circular',
      support: 'clamped',
      radiusMM: 80,
      thicknessMM: 4,
      centralLoadN: 2000,
      loadPatchRadiusMM: 8,
      elasticModulusMPa: E,
      poissonsRatio: nu,
      yieldStrengthMPa: 350,
    });
    assert.ok(patch.maxDeflectionMM > 0);
    assert.ok(patch.maxBendingStressMPa > 0);
    assert.equal(patch.peakStressLocation, 'center');

    // Square simply-supported rectangular plate -> exact Bryan buckling coefficient k = 4.0
    const sqPlate = analyzeFlatPlateBending({
      shape: 'rectangular',
      support: 'simply-supported',
      widthMM: 200,
      lengthMM: 200,
      thicknessMM: 4,
      pressureMPa: 0.05,
      inPlaneCompressionMPa: 80,
      elasticModulusMPa: E,
      poissonsRatio: nu,
      yieldStrengthMPa: 250,
    });
    assert.ok(Math.abs((sqPlate.bucklingCoefficientK ?? 0) - 4.0) < 1e-12);
    const expectedSigmaCr = (4.0 * Math.PI * Math.PI * E * (4 / 200) ** 2) / (12 * (1 - nu * nu));
    assert.ok(Math.abs((sqPlate.bucklingCriticalStressMPa ?? 0) - expectedSigmaCr) < 1e-9);
    assert.ok(Math.abs((sqPlate.bucklingSafetyFactor ?? 0) - expectedSigmaCr / 80) < 1e-9);

    // Clamped square plate has higher buckling critical stress (k = 10.07) and lower deflection
    const clRect = analyzeFlatPlateBending({
      shape: 'rectangular',
      support: 'clamped',
      widthMM: 200,
      lengthMM: 200,
      thicknessMM: 4,
      pressureMPa: 0.05,
      elasticModulusMPa: E,
      poissonsRatio: nu,
    });
    assert.ok((clRect.bucklingCriticalStressMPa ?? 0) > (sqPlate.bucklingCriticalStressMPa ?? 0) * 2.4);
    assert.ok(clRect.maxDeflectionMM < sqPlate.maxDeflectionMM * 0.35);
    assert.equal(clRect.peakStressLocation, 'edge');

    // #5198: Full-area circular patch (r0 = a, W = pi*a^2*q) must identically match uniform pressure Case 10a/10b
    const fullW = Math.PI * a * a * q;
    const clampedFullPatch = analyzeFlatPlateBending({
      shape: 'circular',
      support: 'clamped',
      radiusMM: a,
      thicknessMM: t,
      centralLoadN: fullW,
      loadPatchRadiusMM: a,
      elasticModulusMPa: E,
      poissonsRatio: nu,
    });
    assert.ok(
      Math.abs(clampedFullPatch.maxDeflectionMM - clamped.maxDeflectionMM) / clamped.maxDeflectionMM < 1e-12,
      `clamped full patch w=${clampedFullPatch.maxDeflectionMM} vs uniform ${clamped.maxDeflectionMM}`,
    );
    assert.ok(
      Math.abs(clampedFullPatch.maxBendingStressMPa - clamped.maxBendingStressMPa) / clamped.maxBendingStressMPa < 1e-12,
      `clamped full patch sigma=${clampedFullPatch.maxBendingStressMPa} vs uniform ${clamped.maxBendingStressMPa}`,
    );
    assert.equal(clampedFullPatch.peakStressLocation, 'edge');

    const ssFullPatch = analyzeFlatPlateBending({
      shape: 'circular',
      support: 'simply-supported',
      radiusMM: a,
      thicknessMM: t,
      centralLoadN: fullW,
      loadPatchRadiusMM: a,
      elasticModulusMPa: E,
      poissonsRatio: nu,
    });
    assert.ok(
      Math.abs(ssFullPatch.maxDeflectionMM - ss.maxDeflectionMM) / ss.maxDeflectionMM < 1e-12,
      `ss full patch w=${ssFullPatch.maxDeflectionMM} vs uniform ${ss.maxDeflectionMM}`,
    );
    assert.ok(
      Math.abs(ssFullPatch.maxBendingStressMPa - ss.maxBendingStressMPa) / ss.maxBendingStressMPa < 1e-12,
      `ss full patch sigma=${ssFullPatch.maxBendingStressMPa} vs uniform ${ss.maxBendingStressMPa}`,
    );

    // Patch radius exceeding plate radius must throw
    assert.throws(
      () =>
        analyzeFlatPlateBending({
          shape: 'circular',
          support: 'clamped',
          radiusMM: a,
          thicknessMM: t,
          centralLoadN: fullW,
          loadPatchRadiusMM: a * 1.1,
          elasticModulusMPa: E,
        }),
      RangeError,
    );
  });

  it('verifies exact Winkler-Bach curved-beam neutral-axis shift and stress amplification across rectangular, circular, trapezoidal, and T-sections', () => {
    // 1. Classic Shigley rectangular curved beam: ri = 20, h = 40 -> ro = 60, rc = 40, rn = 40/ln(3)
    const rect = analyzeCurvedBeamWinklerBach({
      innerRadiusMM: 20,
      section: { kind: 'rectangular', widthMM: 10, heightMM: 40 },
      bendingMomentNmm: 100000,
      axialForceN: 2000,
      yieldStrengthMPa: 300,
    });
    const expectedRn = 40 / Math.log(60 / 20);
    assert.ok(Math.abs(rect.neutralAxisRadiusMM - expectedRn) < 1e-12);
    assert.ok(Math.abs(rect.centroidalRadiusMM - 40) < 1e-12);
    assert.ok(rect.eccentricityMM > 3.5 && rect.eccentricityMM < 3.7);
    assert.ok(rect.innerStressFactorKi > 1.5, `tightly curved rect Ki=${rect.innerStressFactorKi} should exceed 1.5`);
    assert.ok(rect.innerFiberStressMPa > rect.straightBeamInnerBendingMPa);
    assert.ok(rect.outerFiberStressMPa < 0);

    // 2. Large curvature ratio (rc/h = 50) asymptotically converges to straight-beam theory (Ki -> 1.0)
    const gentle = analyzeCurvedBeamWinklerBach({
      innerRadiusMM: 990,
      section: { kind: 'rectangular', widthMM: 10, heightMM: 20 },
      bendingMomentNmm: 100000,
    });
    assert.ok(Math.abs(gentle.innerStressFactorKi - 1.0) < 0.01, `gentle Ki=${gentle.innerStressFactorKi}`);

    // 3. Circular, trapezoidal (crane hook), and T-section (C-clamp) all shift rn inward (rn < rc, Ki > 1)
    const circ = analyzeCurvedBeamWinklerBach({
      innerRadiusMM: 25,
      section: { kind: 'circular', diameterMM: 30 },
      bendingMomentNmm: 150000,
    });
    assert.ok(circ.neutralAxisRadiusMM < circ.centroidalRadiusMM);
    assert.ok(circ.innerStressFactorKi > 1.25);

    const trap = analyzeCurvedBeamWinklerBach({
      innerRadiusMM: 30,
      section: { kind: 'trapezoidal', innerWidthMM: 40, outerWidthMM: 16, heightMM: 50 },
      bendingMomentNmm: 500000,
      axialForceN: 10000,
      yieldStrengthMPa: 400,
    });
    assert.ok(trap.neutralAxisRadiusMM < trap.centroidalRadiusMM);
    assert.ok(trap.innerStressFactorKi > 1.2);
    assert.ok(trap.yieldSafetyFactor > 0 && Number.isFinite(trap.yieldSafetyFactor));

    const tSec = analyzeCurvedBeamWinklerBach({
      innerRadiusMM: 30,
      section: {
        kind: 't-section',
        innerFlangeWidthMM: 50,
        innerFlangeThicknessMM: 12,
        webThicknessMM: 12,
        webHeightMM: 38,
      },
      bendingMomentNmm: 500000,
      axialForceN: 10000,
    });
    assert.ok(tSec.neutralAxisRadiusMM < tSec.centroidalRadiusMM);
    assert.ok(tSec.innerStressFactorKi > 1.1);
    // Putting wider flange at inner concave fiber lowers peak tensile stress vs rectangular section of same depth/area
    assert.ok(tSec.innerFiberStressMPa > 0 && tSec.outerFiberStressMPa < 0);
  });
});
