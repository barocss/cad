import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  generateNaca4Airfoil,
  analyzeFiniteWingAero,
} from '../dist/index.js';

describe('Wave 18 Item 1 (#2362) — NACA 4-Digit Airfoil & Finite-Wing Aerodynamic Polar', () => {
  it('generates exact symmetric NACA 0012 and cambered NACA 2412 geometry with Glauert thin-airfoil alpha_L0 & Cm_ac', () => {
    // 1. Symmetric NACA 0012 (100 mm chord): exact symmetry, 12 mm max thickness, alpha_L0 === 0, Cm_ac === 0
    const n0012 = generateNaca4Airfoil({ code: '0012', chordMM: 100, panelCountPerSide: 50 });
    assert.equal(n0012.code, '0012');
    assert.ok(Math.abs(n0012.maxThicknessMM - 12.0) < 0.05);
    assert.equal(n0012.zeroLiftAngleDeg, 0);
    assert.equal(n0012.pitchingMomentCmAc, 0);
    // Upper and lower surfaces are exact mirror images across y = 0
    for (let i = 0; i < n0012.upperSurface.length; i++) {
      assert.ok(Math.abs(n0012.upperSurface[i][1] + n0012.lowerSurface[i][1]) < 1e-12);
    }
    // Cross-sectional area of NACA 0012 is ~0.685 * t * c^2 = 822 mm^2
    assert.ok(n0012.crossSectionAreaMM2 > 780 && n0012.crossSectionAreaMM2 < 860);

    // 2. Cambered NACA 2412: classic Abbott & von Doenhoff zero-lift angle alpha_L0 ~= -2.077 deg, Cm_ac ~= -0.053
    const n2412 = generateNaca4Airfoil({ code: '2412', chordMM: 200, panelCountPerSide: 60 });
    assert.ok(Math.abs(n2412.zeroLiftAngleDeg - -2.077) < 0.05, `NACA 2412 alpha_L0=${n2412.zeroLiftAngleDeg}`);
    assert.ok(n2412.pitchingMomentCmAc < -0.04 && n2412.pitchingMomentCmAc > -0.07);
    // Closed CCW contour has positive area and starts/ends near trailing edge
    assert.ok(n2412.closedContour.length === 120);
    assert.ok(Math.abs(n2412.upperSurface[60][0] - 200) < 1e-9);
    assert.ok(Math.abs(n2412.upperSurface[60][1]) < 1e-3);
  });

  it('evaluates Prandtl finite-wing lift-curve slope, induced vs parasite drag equality at L/D_max, and higher AR efficiency', () => {
    // Moderate aspect-ratio UAV wing: NACA 2412, span = 4 m, chord = 0.4 m (AR = 10), V = 25 m/s
    const wing = analyzeFiniteWingAero({
      nacaCode: '2412',
      spanM: 4.0,
      meanChordM: 0.4,
      angleOfAttackDeg: 4.0,
      airspeedMPerSec: 25,
      oswaldEfficiencyE: 0.85,
      boundaryLayerRegime: 'turbulent',
    });
    assert.ok(Math.abs(wing.aspectRatio - 10) < 1e-12);
    assert.ok(wing.liftCurveSlopePerRad < 2 * Math.PI && wing.liftCurveSlopePerRad > 4.5);
    assert.ok(wing.liftCoeffCL > 0.45 && wing.liftCoeffCL < 0.70);
    assert.ok(wing.liftForceN > 250);
    assert.ok(wing.maxLiftToDragRatio > 18);

    // Fundamental aerodynamic identity: evaluating at alpha corresponding to CL_opt yields CDi === CD0 and L/D === (L/D)_max!
    const alphaOptDeg = wing.zeroLiftAngleDeg + ((wing.optimalLiftCoeffCL / wing.liftCurveSlopePerRad) * 180) / Math.PI;
    const atOpt = analyzeFiniteWingAero({
      nacaCode: '2412',
      spanM: 4.0,
      meanChordM: 0.4,
      angleOfAttackDeg: alphaOptDeg,
      airspeedMPerSec: 25,
      oswaldEfficiencyE: 0.85,
      boundaryLayerRegime: 'turbulent',
    });
    assert.ok(Math.abs(atOpt.inducedDragCoeffCDi - atOpt.parasiteDragCoeffCD0) < 1e-12);
    assert.ok(Math.abs(atOpt.liftToDragRatio - atOpt.maxLiftToDragRatio) < 1e-9);

    // Higher aspect-ratio sailplane wing (AR = 20) cuts induced drag and raises (L/D)_max significantly
    const glider = analyzeFiniteWingAero({
      nacaCode: '2412',
      spanM: 8.0,
      meanChordM: 0.4,
      angleOfAttackDeg: 4.0,
      airspeedMPerSec: 25,
    });
    assert.ok(glider.maxLiftToDragRatio > wing.maxLiftToDragRatio * 1.35);
  });
});
