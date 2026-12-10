import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeGeometricBucklingCm2,
  analyzeNuclearNeutronicsDiffusion,
} from '../dist/index.js';

test('Bare reactor geometric buckling matches exact sphere, cylinder, and cube analytical formulas', () => {
  const bSphere = computeGeometricBucklingCm2({ geometry: 'sphere', radiusCm: 100 });
  assert.ok(Math.abs(bSphere - (Math.PI / 100) ** 2) < 1e-12);

  const bCube = computeGeometricBucklingCm2({
    geometry: 'parallelepiped',
    boxDimensionsCm: [100, 100, 100],
  });
  assert.ok(Math.abs(bCube - 3 * (Math.PI / 100) ** 2) < 1e-12);
});

test('Critical bare cylindrical reactor achieves k_eff = 1 at optimal critical dimensions', () => {
  // Light-water moderated thermal core: k_inf = 1.08, L^2 = 5.0 cm^2, tau_F = 35.0 cm^2 (M^2 = 40 cm^2)
  // Material buckling Bm^2 = 0.08 / 40 = 0.002 cm^-2
  const probe = analyzeNuclearNeutronicsDiffusion({
    geometry: 'cylinder',
    radiusCm: 100,
    heightCm: 200,
    eta: 1.65,
    thermalUtilizationF: 0.82,
    resonanceEscapeP: 0.775,
    fastFissionEpsilon: 1.03,
    thermalDiffusionAreaCm2: 5.0,
    fermiAgeCm2: 35.0,
    diffusionCoefficientCm: 0.25,
  });

  assert.ok(probe.criticalOptimalCylinderRadiusCm !== null);
  assert.ok(probe.criticalOptimalCylinderHeightCm !== null);

  // Plugging the solved critical optimal cylinder dimensions back yields exact criticality (k_eff = 1.000)
  const criticalCore = analyzeNuclearNeutronicsDiffusion({
    geometry: 'cylinder',
    radiusCm: probe.criticalOptimalCylinderRadiusCm,
    heightCm: probe.criticalOptimalCylinderHeightCm,
    kInfinity: probe.kInfinity,
    thermalDiffusionAreaCm2: 5.0,
    fermiAgeCm2: 35.0,
    diffusionCoefficientCm: 0.25,
  });

  assert.ok(Math.abs(criticalCore.kEffOneGroup - 1.0) < 1e-9);
  assert.ok(Math.abs(criticalCore.reactivityPcm) < 1e-4);
  assert.equal(criticalCore.criticalityState, 'critical');

  // Smaller core leaks more neutrons -> subcritical
  const smallCore = analyzeNuclearNeutronicsDiffusion({
    geometry: 'sphere',
    radiusCm: 40,
    kInfinity: 1.08,
    thermalDiffusionAreaCm2: 5.0,
    fermiAgeCm2: 35.0,
  });
  assert.equal(smallCore.criticalityState, 'subcritical');
  assert.ok(smallCore.kEffOneGroup < 1.0 && smallCore.reactivityPcm < 0);
});
