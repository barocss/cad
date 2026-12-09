import test from 'node:test';
import assert from 'node:assert/strict';

import {
  shoreAToElastomerModuli,
  analyzeBondedElastomerPad,
  analyzeRubberBushingStiffness,
} from '../dist/index.js';

test('Wave 23 Item 4 (#2394) — Bonded Elastomer Mount & Rubber Bushing Stiffness (Gent-Lindley)', async (t) => {
  await t.test('evaluates Shore A moduli, Gent-Lindley shape factor S, and laminated shim stiffening', () => {
    const mod60 = shoreAToElastomerModuli(60);
    // Standard 60 Shore A rubber: E0 ~= 3.6 MPa, G ~= 1.2 MPa
    assert.ok(mod60.youngsModulusMpa > 3.2 && mod60.youngsModulusMpa < 4.2);
    assert.ok(Math.abs(mod60.shearModulusMpa - mod60.youngsModulusMpa / 3) < 1e-12);

    // Single 40 mm thick circular pad (D=80 mm) => S = D/(4t) = 0.5
    const single = analyzeBondedElastomerPad({
      geometry: { shape: 'circular', diameterMm: 80 },
      layerThicknessMm: 40,
      layerCount: 1,
      shoreA: 60,
      staticAxialLoadN: 1500,
    });
    assert.ok(Math.abs(single.shapeFactorS - 0.5) < 1e-12);
    assert.equal(single.staticStrainSafe, true);
    assert.ok(single.axialNaturalFreqHz !== null && single.axialNaturalFreqHz > 5 && single.axialNaturalFreqHz < 20);

    // Same total rubber height (40 mm) interleaved with 4 x 10 mm layers => S = 2.0
    // Shear stiffness stays IDENTICAL while compression stiffness increases dramatically!
    const laminated = analyzeBondedElastomerPad({
      geometry: { shape: 'circular', diameterMm: 80 },
      layerThicknessMm: 10,
      layerCount: 4,
      shoreA: 60,
      staticAxialLoadN: 1500,
    });
    assert.ok(Math.abs(laminated.shapeFactorS - 2.0) < 1e-12);
    assert.ok(Math.abs(laminated.shearStiffnessNPerMm - single.shearStiffnessNPerMm) < 1e-9);
    assert.ok(laminated.compressionStiffnessNPerMm > single.compressionStiffnessNPerMm * 4);
  });

  await t.test('computes cylindrical bonded rubber sleeve bushing torsional, axial, and Adkins-Gent radial stiffness', () => {
    const bush = analyzeRubberBushingStiffness({
      innerRadiusMm: 12,
      outerRadiusMm: 24, // lambda = 2
      lengthMm: 50,
      shoreA: 60,
    });

    assert.equal(bush.radiusRatio, 2);
    assert.ok(bush.torsionalStiffnessNmPerRad > 100 && bush.torsionalStiffnessNmPerRad < 180);
    assert.ok(bush.axialStiffnessNPerMm > 450 && bush.axialStiffnessNPerMm < 650);
    // Radial stiffness of bonded sleeve bushing is an order of magnitude stiffer than axial
    assert.ok(bush.radialToAxialRatio > 10 && bush.radialToAxialRatio < 16);
  });
});
