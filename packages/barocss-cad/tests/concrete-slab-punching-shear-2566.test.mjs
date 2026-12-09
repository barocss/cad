import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeAciSizeEffectLambdaS,
  analyzeSlabPunchingShear,
} from '../dist/index.js';

test('ACI 318-19 size-effect factor lambda_s equals 1.0 for d <= 250 mm and decreases for thicker slabs', () => {
  assert.equal(computeAciSizeEffectLambdaS(200), 1.0);
  assert.equal(computeAciSizeEffectLambdaS(250), 1.0);
  // At d = 500 mm: sqrt(2 / (1 + 2)) = sqrt(2/3) ≈ 0.8165
  assert.ok(Math.abs(computeAciSizeEffectLambdaS(500) - Math.sqrt(2 / 3)) < 1e-9);
});

test('interior flat-plate slab punching shear passes concrete-only check at moderate load and sizes shear studs at high load', () => {
  // 500x500 mm interior column, 200 mm effective slab depth, f'c = 35 MPa
  // b0 = 4 * (500 + 200) = 2800 mm, Ac = 560,000 mm^2
  // phi*vc = 0.75 * 0.33 * 1.0 * sqrt(35) = 1.464 MPa => phi*Vc = 820 kN
  const moderate = analyzeSlabPunchingShear({
    columnLocation: 'interior',
    columnC1Mm: 500,
    columnC2Mm: 500,
    effectiveDepthDMm: 200,
    concreteStrengthMpa: 35,
    factoredShearVuKn: 600,
    unbalancedMomentMuKnM: 40,
  });

  assert.equal(moderate.criticalPerimeterB0Mm, 2800);
  assert.equal(moderate.criticalSectionAreaMm2, 560000);
  // Square column gamma_v = 1 - 1 / (1 + 2/3) = 0.40
  assert.ok(Math.abs(moderate.momentTransferFractionGammaV - 0.4) < 1e-9);
  assert.equal(moderate.passesWithoutShearReinf, true);
  assert.equal(moderate.requiresShearStuds, false);
  assert.equal(moderate.requiredStudAreaPerLineMm2, 0);

  // Higher load (Vu = 950 kN, Mu = 120 kN*m) requires headed shear stud rails
  const heavy = analyzeSlabPunchingShear({
    columnLocation: 'interior',
    columnC1Mm: 500,
    columnC2Mm: 500,
    effectiveDepthDMm: 200,
    concreteStrengthMpa: 35,
    factoredShearVuKn: 950,
    unbalancedMomentMuKnM: 120,
  });
  assert.equal(heavy.passesWithoutShearReinf, false);
  assert.equal(heavy.requiresShearStuds, true);
  assert.equal(heavy.passesWithHeadedStuds, true);
  assert.ok(heavy.requiredStudAreaPerLineMm2 > 400 && heavy.requiredStudAreaPerLineMm2 < 3000);
});

test('edge and corner columns have progressively smaller critical perimeters and higher shear stress', () => {
  const common = {
    columnC1Mm: 450,
    columnC2Mm: 450,
    effectiveDepthDMm: 180,
    concreteStrengthMpa: 30,
    factoredShearVuKn: 350,
    unbalancedMomentMuKnM: 30,
  };
  const interior = analyzeSlabPunchingShear({ ...common, columnLocation: 'interior' });
  const edge = analyzeSlabPunchingShear({ ...common, columnLocation: 'edge' });
  const corner = analyzeSlabPunchingShear({ ...common, columnLocation: 'corner' });

  assert.ok(interior.criticalPerimeterB0Mm > edge.criticalPerimeterB0Mm);
  assert.ok(edge.criticalPerimeterB0Mm > corner.criticalPerimeterB0Mm);
  assert.ok(corner.maxFactoredShearStressVuMpa > edge.maxFactoredShearStressVuMpa);
  assert.ok(edge.maxFactoredShearStressVuMpa > interior.maxFactoredShearStressVuMpa);
});
