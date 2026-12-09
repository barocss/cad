import test from 'node:test';
import assert from 'node:assert/strict';

import { analyzeHarmonicStrainWaveGear } from '../dist/index.js';

test('Wave 25 Item 2 (#2405) — Harmonic / Strain-Wave Gear (Flexspline) Mechanics', async (t) => {
  await t.test('evaluates a 100:1 CSF-25 harmonic drive flexspline bending stress, tooth sharing, and 3-stage windup', () => {
    // 100:1 ratio => z_f = 200, z_c = 202, m = 0.35 mm => D_f = 70 mm (R_f = 35 mm)
    const hd = analyzeHarmonicStrainWaveGear({
      flexsplineToothCount: 200,
      moduleMm: 0.35,
      flexsplineWallThicknessMm: 0.7,
      faceWidthMm: 14,
      outputTorqueNm: 100,
      inputSpeedRpm: 2000,
      torsionalStiffnessStagesNmPerRad: [31_000, 50_000, 57_000],
      torsionalBreakpointsNm: [14, 48],
      ratchetingTorqueNm: 410,
    });

    assert.equal(hd.circularSplineToothCount, 202);
    assert.equal(hd.signedReductionRatio, -100);
    assert.equal(hd.outputSpeedRpm, 20);
    assert.ok(Math.abs(hd.radialWaveDeflectionMm - 0.35) < 1e-12);
    assert.equal(hd.engagedToothCount, 60);
    // Alternating hoop bending stress: 3*207000*0.7*0.35 / (2*0.91*35^2) = 68.28 MPa
    assert.ok(Math.abs(hd.alternatingHoopBendingStressMpa - 68.28) < 0.2);
    // Torsional shear stress: 100000 / (2*pi*35^2*0.7) = 18.56 MPa
    assert.ok(Math.abs(hd.cupTorsionalShearStressMpa - 18.56) < 0.2);
    assert.equal(hd.fatigueSafe, true);
    // 3-stage windup: 14/31000 + 34/50000 + 52/57000 = 0.0004516 + 0.00068 + 0.0009123 = 0.002044 rad = 7.03 arcmin
    assert.ok(Math.abs(hd.torsionalWindupArcmin - 7.03) < 0.05);
    assert.ok(hd.ratchetingMargin !== null && Math.abs(hd.ratchetingMargin - 4.1) < 1e-9);
  });

  await t.test('flags flexspline fatigue failure when wall thickness is overly stiff for elliptical wave deflection', () => {
    const stiffWall = analyzeHarmonicStrainWaveGear({
      flexsplineToothCount: 100,
      moduleMm: 0.6, // D_f = 60 mm, R_f = 30 mm
      flexsplineWallThicknessMm: 3.5, // way too thick for 0.6 mm radial deflection!
      faceWidthMm: 16,
      outputTorqueNm: 150,
      inputSpeedRpm: 1500,
    });
    assert.ok(stiffWall.alternatingHoopBendingStressMpa > 700);
    assert.equal(stiffWall.fatigueSafe, false);
  });
});
