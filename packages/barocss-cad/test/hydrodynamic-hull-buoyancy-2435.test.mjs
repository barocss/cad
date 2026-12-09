import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateVesselHydrostaticStability,
  evaluateSubseaHullCollapse,
} from '../dist/index.js';

describe('Wave 30 Item 4 (#2435) — Marine Hydrostatics & Subsea Hull Collapse', () => {
  it('computes rectangular barge metacentric height GM, Scribanti righting arm & roll period', () => {
    // Rectangular pontoon barge: L = 20 m, B = 6 m, draft T = 1.5 m
    // Volume = 180 m^3, I_T = L * B^3 / 12 = 360 m^4, I_L = B * L^3 / 12 = 4000 m^4
    // KB = T/2 = 0.75 m, BM_T = 360/180 = 2.0 m, KG = 1.6 m => GM_T = 1.15 m
    const res = evaluateVesselHydrostaticStability({
      displacedVolumeM3: 180,
      waterDensityKgM3: 1025,
      waterplaneInertiaTransverseM4: 360,
      waterplaneInertiaLongitudinalM4: 4000,
      kbM: 0.75,
      kgM: 1.6,
      beamM: 6.0,
      heelAngleDeg: 15,
    });

    assert.equal(res.stability, 'stable');
    assert.ok(Math.abs(res.bmTransverseM - 2.0) < 1e-9);
    assert.ok(Math.abs(res.gmTransverseM - 1.15) < 1e-9);
    assert.ok(res.wallSidedRightingArmM > res.smallAngleRightingArmM);
    assert.ok(res.rightingMomentKNM > 500);
    assert.ok(res.naturalRollPeriodSec > 4 && res.naturalRollPeriodSec < 5);
  });

  it('detects unstable top-heavy vessel with negative GM_T', () => {
    const unstable = evaluateVesselHydrostaticStability({
      displacedVolumeM3: 100,
      waterplaneInertiaTransverseM4: 80,
      waterplaneInertiaLongitudinalM4: 1200,
      kbM: 0.8,
      kgM: 2.1, // KG > KB + BM = 1.6
      beamM: 4.0,
    });
    assert.equal(unstable.stability, 'unstable');
    assert.ok(unstable.gmTransverseM < 0);
    assert.equal(unstable.naturalRollPeriodSec, null);
  });

  it('evaluates Ti-6Al-4V ring-stiffened AUV subsea pressure hull collapse depth & safety factor', () => {
    const stiffened = evaluateSubseaHullCollapse({
      outerDiameterMM: 320,
      wallThicknessMM: 12,
      unsupportedLengthMM: 250,
      youngsModulusMPa: 114000,
      poissonsRatio: 0.34,
      yieldStrengthMPa: 830,
      operatingDepthM: 1500,
    });
    const unstiffened = evaluateSubseaHullCollapse({
      outerDiameterMM: 320,
      wallThicknessMM: 12,
      unsupportedLengthMM: 1500,
      youngsModulusMPa: 114000,
      poissonsRatio: 0.34,
      yieldStrengthMPa: 830,
      operatingDepthM: 1500,
    });

    // Operating pressure at 1500 m seawater ~ 15.08 MPa
    assert.ok(Math.abs(stiffened.operatingPressureMPa - 15.08) < 0.1);
    assert.equal(stiffened.safeAtOperatingDepth, true);
    assert.ok(stiffened.collapseDepthM > 3000, `collapseDepthM=${stiffened.collapseDepthM}`);
    // Shorter ring-stiffener spacing dramatically increases elastic buckling & collapse depth
    assert.ok(stiffened.elasticBucklingPressureMPa > unstiffened.elasticBucklingPressureMPa * 3);
    assert.ok(stiffened.collapseDepthM > unstiffened.collapseDepthM * 1.5);
  });
});
