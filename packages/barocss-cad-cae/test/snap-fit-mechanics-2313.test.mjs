import test from 'node:test';
import assert from 'node:assert/strict';

import {
  POLYMER_SNAP_MATERIALS,
  analyzeCantileverSnapFit,
  analyzeAnnularSnapFit,
} from '../src/index.ts';

test('Cantilever Polymer Snap-Fit (BASF / Bonenberger): exact Euler-Bernoulli uniform beam, 50% thickness taper K=1.64 & permanent vs separable lock', () => {
  // 1. Uniform rectangular ABS beam (Q = 1): L = 20 mm, h0 = 2.0 mm, b0 = 8.0 mm, y = 1.5 mm, alpha = 30 deg
  const abs = POLYMER_SNAP_MATERIALS.abs;
  const straight = analyzeCantileverSnapFit({
    lengthMM: 20,
    baseThicknessMM: 2.0,
    baseWidthMM: 8.0,
    undercutMM: 1.5,
    leadInAngleDeg: 30,
    returnAngleDeg: 90,
    material: 'abs',
    includeWallFlexibilityQ: false,
  });

  // Exact textbook uniform cantilever formulas:
  // P = b * h^3 * E * y / (4 * L^3)
  // eps_max = 1.5 * h * y / L^2
  // y_max = (2/3) * eps_allow * L^2 / h
  const expectedP = (8 * Math.pow(2, 3) * abs.flexuralModulusMPa * 1.5) / (4 * Math.pow(20, 3));
  const expectedEps = (1.5 * 2 * 1.5) / (20 * 20);
  const expectedYMax = (2 / 3) * abs.allowableStrain * (20 * 20) / 2;

  assert.ok(Math.abs(straight.taperDeflectionFactorK - 1.0) < 1e-6);
  assert.ok(Math.abs(straight.lateralDeflectionForceN - expectedP) < 1e-5);
  assert.ok(Math.abs(straight.peakNominalStrain - expectedEps) < 1e-7);
  assert.ok(Math.abs(straight.maxAllowableUndercutMM - expectedYMax) < 1e-5);
  assert.equal(straight.isPermanentLock, true);
  assert.equal(straight.retentionPullOutForceN, Infinity);
  assert.equal(straight.passesStrainCheck, true);

  // 2. 50% thickness taper (h1 = 0.5 * h0): BASF handbook K ~= 1.64 -> ~64% more allowable undercut!
  const tapered = analyzeCantileverSnapFit({
    lengthMM: 20,
    baseThicknessMM: 2.0,
    tipThicknessMM: 1.0,
    baseWidthMM: 8.0,
    undercutMM: 1.5,
    leadInAngleDeg: 30,
    returnAngleDeg: 45,
    material: 'abs',
    includeWallFlexibilityQ: false,
  });
  assert.ok(
    Math.abs(tapered.taperDeflectionFactorK - 1.637) < 0.02,
    `expected BASF 50% thickness-taper K~=1.64, got ${tapered.taperDeflectionFactorK.toFixed(4)}`,
  );
  assert.ok(tapered.maxAllowableUndercutMM > straight.maxAllowableUndercutMM * 1.55);
  assert.ok(tapered.matingInsertionForceN < straight.matingInsertionForceN * 0.70);
  assert.equal(tapered.isPermanentLock, false);
  assert.ok(
    tapered.retentionPullOutForceN > tapered.matingInsertionForceN,
    '45-deg return hook must require higher pull-out force than 30-deg lead-in ramp',
  );

  // 3. BASF wall flexibility Q factor increases allowable deflection for stubby L/h = 6 beam
  const withQ = analyzeCantileverSnapFit({
    lengthMM: 12,
    baseThicknessMM: 2.0,
    baseWidthMM: 8.0,
    undercutMM: 1.0,
    leadInAngleDeg: 30,
    material: 'abs',
    includeWallFlexibilityQ: true,
  });
  assert.ok(withQ.wallFlexibilityFactorQ > 1.15 && withQ.wallFlexibilityFactorQ < 1.35);
});

test('Annular Polymer Snap-Fit: exact hoop strain & ductile PP vs brittle PA66-GF30 pass/fail', () => {
  // Cylindrical press-on cap: D = 40 mm, Do = 44 mm, radial undercut y = 0.6 mm -> exact hoop strain = 3.0%
  const ppCap = analyzeAnnularSnapFit({
    matingDiameterMM: 40,
    hubOuterDiameterMM: 44,
    radialUndercutMM: 0.6,
    engagementLengthMM: 4,
    leadInAngleDeg: 25,
    returnAngleDeg: 45,
    material: 'pp',
  });
  const gf30Cap = analyzeAnnularSnapFit({
    matingDiameterMM: 40,
    hubOuterDiameterMM: 44,
    radialUndercutMM: 0.6,
    engagementLengthMM: 4,
    leadInAngleDeg: 25,
    returnAngleDeg: 45,
    material: 'pa66-gf30',
  });

  assert.ok(Math.abs(ppCap.hoopStrain - 0.03) < 1e-9);
  assert.equal(ppCap.passesStrainCheck, true, 'PP (4.5% allowable) must pass 3.0% annular hoop strain');
  assert.equal(gf30Cap.passesStrainCheck, false, 'PA66-GF30 (1.2% allowable) must fail 3.0% annular hoop strain');
  assert.ok(ppCap.retentionPullOffForceN > ppCap.matingInsertionForceN);
  assert.ok(gf30Cap.matingInsertionForceN > ppCap.matingInsertionForceN * 3.0);
});

test('#5231: cantilever snap-fit enforces root Kt localStrainSafetyFactor and rejects invalid angles / self-locks at 90 deg', () => {
  // Sharp root fillet (r = 0.05*h0 -> Kt ~= 2.91) causes root yield failure even when nominal strain passes
  const sharpRoot = analyzeCantileverSnapFit({
    lengthMM: 20,
    baseThicknessMM: 2.0,
    baseWidthMM: 8.0,
    undercutMM: 2.6,
    leadInAngleDeg: 30,
    returnAngleDeg: 60,
    rootFilletRadiusMM: 0.1,
    material: 'abs',
    includeWallFlexibilityQ: false,
  });
  assert.ok(sharpRoot.strainSafetyFactor >= 1.0, `expected nominal SF >= 1, got ${sharpRoot.strainSafetyFactor}`);
  assert.ok(sharpRoot.localStrainSafetyFactor < 1.0, `expected local SF < 1, got ${sharpRoot.localStrainSafetyFactor}`);
  assert.equal(sharpRoot.passesStrainCheck, false);

  // 90 deg vertical lead-in wall or self-locking angle (1 - mu * tan(alpha) <= 0) => Infinity insertion force
  const wall90 = analyzeCantileverSnapFit({
    lengthMM: 20,
    baseThicknessMM: 2.0,
    baseWidthMM: 8.0,
    undercutMM: 1.0,
    leadInAngleDeg: 90,
    material: 'abs',
  });
  assert.equal(wall90.matingInsertionForceN, Infinity);

  const selfLockLeadIn = analyzeCantileverSnapFit({
    lengthMM: 20,
    baseThicknessMM: 2.0,
    baseWidthMM: 8.0,
    undercutMM: 1.0,
    leadInAngleDeg: 75, // mu = 0.35, 0.35 * tan(75 deg) = 1.306 > 1 => self-locking
    material: 'abs',
  });
  assert.equal(selfLockLeadIn.matingInsertionForceN, Infinity);

  // Reject unphysical leadInAngleDeg <= 0 or > 90, returnAngleDeg <= 0 or > 90, negative frictionMu, negative rootFilletRadiusMM
  const baseSpec = {
    lengthMM: 20,
    baseThicknessMM: 2.0,
    baseWidthMM: 8.0,
    undercutMM: 1.0,
    leadInAngleDeg: 30,
    material: /** @type {const} */ ('abs'),
  };
  for (const badAngle of [0, -15, 95, 180]) {
    assert.throws(() => analyzeCantileverSnapFit({ ...baseSpec, leadInAngleDeg: badAngle }), RangeError);
    assert.throws(() => analyzeCantileverSnapFit({ ...baseSpec, returnAngleDeg: badAngle }), RangeError);
  }
  assert.throws(() => analyzeCantileverSnapFit({ ...baseSpec, frictionMu: -0.1 }), RangeError);
  assert.throws(() => analyzeCantileverSnapFit({ ...baseSpec, rootFilletRadiusMM: -0.5 }), RangeError);
});
