import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  SANDWICH_CORE_MATERIALS,
  analyzeSandwichPanelBending,
} from '../dist/index.js';

describe('Wave 18 Item 3 (#2362) — Composite Sandwich Panel Bending, Wrinkling & Core-Shear Analyzer', () => {
  it('computes exact Allen bending + core-shear deflections, massive stiffness gain over monolithic skins, and 5 failure modes', () => {
    // Aerospace CFRP / Nomex honeycomb panel: 600 mm span, 100 mm wide, 1.0 mm skins, 20 mm Nomex core, 3-point bend 2000 N
    const panel = analyzeSandwichPanelBending({
      spanMM: 600,
      widthMM: 100,
      faceThicknessMM: 1.0,
      coreThicknessMM: 20.0,
      faceElasticModulusMPa: 65000,
      faceStrengthMPa: 550,
      core: 'nomex-honeycomb-48',
      loading: '3-point',
      totalLoadN: 2000,
    });
    assert.equal(panel.totalThicknessMM, 22.0);
    // Inserting 20 mm honeycomb core boosts flexural stiffness by > 300x over solid 2 mm CFRP!
    assert.ok(panel.stiffnessGainVsMonolithicFaces > 300);
    assert.ok(panel.bendingDeflectionMM > 0 && panel.shearDeflectionMM > 0);
    assert.ok(Math.abs(panel.totalDeflectionMM - (panel.bendingDeflectionMM + panel.shearDeflectionMM)) < 1e-12);
    // Core shear stress = (2000 / 2) / (100 * 21) = 0.476 MPa
    assert.ok(Math.abs(panel.coreShearStressMPa - 1000 / 2100) < 1e-9);
    // Face stress = (2000 * 600 / 4) / (100 * 1 * 21) = 142.86 MPa
    assert.ok(Math.abs(panel.faceSheetStressMPa - 300000 / 2100) < 1e-9);
    // Hoff wrinkling critical stress = 0.5 * cbrt(65000 * 138 * 45)
    const core = SANDWICH_CORE_MATERIALS['nomex-honeycomb-48'];
    const expectedWrinkle = 0.5 * Math.cbrt(65000 * core.coreCompressiveModulusMPa * core.coreShearModulusMPa);
    assert.ok(Math.abs(panel.faceWrinklingCriticalStressMPa - expectedWrinkle) < 1e-9);
    assert.ok(panel.governingSafetyFactor > 1.5);
    assert.ok(Number.isFinite(panel.intracellularDimplingCriticalStressMPa));
  });

  it('captures core-shear domination on short thick spans and low-density foam wrinkling vs stiffer aluminum honeycomb', () => {
    // Short stubby span (200 mm) -> shear deflection dominates (> 50%) and core-shear governs failure!
    const shortSpan = analyzeSandwichPanelBending({
      spanMM: 200,
      widthMM: 100,
      faceThicknessMM: 1.5,
      coreThicknessMM: 25.0,
      faceElasticModulusMPa: 70000,
      faceStrengthMPa: 450,
      core: 'divinycell-pvc-h80',
      loading: '3-point',
      totalLoadN: 8000,
    });
    assert.ok(shortSpan.shearDeflectionPercent > 50, `short span shear share=${shortSpan.shearDeflectionPercent}%`);
    assert.equal(shortSpan.governingFailureMode, 'core-shear');
    assert.equal(shortSpan.intracellularDimplingCriticalStressMPa, Infinity); // foam has no honeycomb cells

    // Aluminum 5052 honeycomb has much higher wrinkling resistance & lower deflection than PVC foam
    const alCore = analyzeSandwichPanelBending({
      spanMM: 600,
      widthMM: 100,
      faceThicknessMM: 1.0,
      coreThicknessMM: 20.0,
      faceElasticModulusMPa: 65000,
      faceStrengthMPa: 550,
      core: 'al5052-honeycomb-72',
      loading: 'uniform',
      totalLoadN: 4000,
    });
    const pvcCore = analyzeSandwichPanelBending({
      spanMM: 600,
      widthMM: 100,
      faceThicknessMM: 1.0,
      coreThicknessMM: 20.0,
      faceElasticModulusMPa: 65000,
      faceStrengthMPa: 550,
      core: 'divinycell-pvc-h80',
      loading: 'uniform',
      totalLoadN: 4000,
    });
    assert.ok(alCore.faceWrinklingCriticalStressMPa > pvcCore.faceWrinklingCriticalStressMPa * 3.5);
    assert.ok(alCore.totalDeflectionMM < pvcCore.totalDeflectionMM * 0.7);
  });
});
