import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeElastomericShapeFactor,
  analyzeBridgeElastomericBearingAashto,
} from '../dist/index.js';

test('AASHTO rectangular elastomeric bearing shape factor matches exact LW / (2*h_ri*(L+W))', () => {
  // 350 mm x 500 mm bearing with 12 mm interior layer: S_i = 175000 / (24 * 850) = 8.5784
  const si = computeElastomericShapeFactor({
    lengthMm: 350,
    widthMm: 500,
    layerThicknessMm: 12,
  });
  assert.ok(Math.abs(si - 175000 / (24 * 850)) < 1e-12);
});

test('AASHTO LRFD Method B steel-laminated bridge bearing verifies shear strains, buckling & shim thickness', () => {
  // Highway bridge girder bearing: 350 x 500 mm, 4 x 12 mm interior layers (+ 6 mm covers -> h_rt = 60 mm)
  // G = 0.90 MPa, P_D = 900 kN, P_L = 450 kN, thermal shear = 22 mm, rotations 0.005 / 0.002 rad
  const okBearing = analyzeBridgeElastomericBearingAashto({
    lengthMm: 350,
    widthMm: 500,
    interiorLayerThicknessMm: 12,
    interiorLayerCount: 4,
    elastomerShearModulusMPa: 0.9,
    deadLoadKN: 900,
    liveLoadKN: 450,
    shearDisplacementMm: 22,
    staticRotationRad: 0.005,
    cyclicRotationRad: 0.002,
    steelShimThicknessMm: 3.0,
  });

  assert.equal(okBearing.totalElastomerThicknessMm, 60);
  assert.equal(okBearing.passesAashtoMethodB, true);
  assert.ok(okBearing.translationShearStrain < 0.5);
  assert.ok(okBearing.combinedShearStrain < 5.0);
  assert.ok(okBearing.requiredSteelShimThicknessMm >= 1.6 && okBearing.requiredSteelShimThicknessMm <= 3.0);

  // Excessive horizontal shear displacement (38 mm / 60 mm = 0.633 > 0.50 limit) fails AASHTO Method B
  const overSheared = analyzeBridgeElastomericBearingAashto({
    lengthMm: 350,
    widthMm: 500,
    interiorLayerThicknessMm: 12,
    interiorLayerCount: 4,
    elastomerShearModulusMPa: 0.9,
    deadLoadKN: 900,
    liveLoadKN: 450,
    shearDisplacementMm: 38,
    steelShimThicknessMm: 3.0,
  });
  assert.equal(overSheared.passesAashtoMethodB, false);
  assert.ok(overSheared.translationShearStrain > 0.5);
});
