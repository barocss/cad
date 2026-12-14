import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeBallScrewAxis,
  analyzeInterferenceShrinkFit,
} from '../src/index.ts';

// ============================================================================
// #3831: Ball-Screw Linear Axis Material, Preload, Support & Finite Guards
// ============================================================================

test('#3831: analyzeBallScrewAxis rejects non-positive material/preload, NaN/Infinity inputs, and invalid endSupport/orientation', () => {
  const baseSpec = {
    screwNominalDiameterMM: 25,
    leadMM: 10,
    unsupportedLengthMM: 1000,
    dynamicLoadRatingCaN: 18000,
    movingMassKg: 50,
    maxLinearSpeedMMPerSec: 500,
    accelTimeSec: 0.15,
    guideFrictionCoeff: 0.005,
    screwEfficiency: 0.9,
    preloadTorqueNm: 0.2,
    externalAxialForceN: 500,
    loadFactorFw: 1.2,
    endSupport: 'fixed-supported',
    axisOrientation: 'horizontal',
    screwElasticModulusMPa: 206000,
    screwDensityKgPerM3: 7850,
  };

  // 1. Material properties: rho <= 0, E <= 0, NaN, Infinity MUST throw (no whippingSpeed = Infinity false pass!)
  for (const bad of [0, -100, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(() => analyzeBallScrewAxis({ ...baseSpec, screwDensityKgPerM3: bad }), /BallScrewAxisSpec/);
    assert.throws(() => analyzeBallScrewAxis({ ...baseSpec, screwElasticModulusMPa: bad }), /BallScrewAxisSpec/);
  }

  // 2. Negative or non-finite preloadTorqueNm, guideFrictionCoeff, externalAxialForceN MUST throw
  for (const bad of [-0.1, -5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(() => analyzeBallScrewAxis({ ...baseSpec, preloadTorqueNm: bad }), /BallScrewAxisSpec/);
    assert.throws(() => analyzeBallScrewAxis({ ...baseSpec, guideFrictionCoeff: bad }), /BallScrewAxisSpec/);
    assert.throws(() => analyzeBallScrewAxis({ ...baseSpec, externalAxialForceN: bad }), /BallScrewAxisSpec/);
  }

  // 3. Infinity/NaN on positive geometry, ratings, mass, speed, accelTimeSec, loadFactorFw, screwRootDiameterMM
  for (const field of [
    'screwNominalDiameterMM',
    'screwRootDiameterMM',
    'leadMM',
    'unsupportedLengthMM',
    'dynamicLoadRatingCaN',
    'movingMassKg',
    'maxLinearSpeedMMPerSec',
    'accelTimeSec',
    'loadFactorFw',
  ]) {
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(
        () => analyzeBallScrewAxis({ ...baseSpec, [field]: bad }),
        /BallScrewAxisSpec/,
        `${field}=${bad} must throw`,
      );
    }
  }
  // screwRootDiameterMM > screwNominalDiameterMM must throw
  assert.throws(() => analyzeBallScrewAxis({ ...baseSpec, screwRootDiameterMM: 30 }), /BallScrewAxisSpec/);

  // 4. screwEfficiency outside (0, 1] or non-finite must throw
  for (const badEta of [0, -0.5, 1.01, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => analyzeBallScrewAxis({ ...baseSpec, screwEfficiency: badEta }), /screwEfficiency/);
  }

  // 5. motorRotorInertiaKgM2 <= 0 or non-finite must throw
  for (const badJm of [0, -1e-4, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => analyzeBallScrewAxis({ ...baseSpec, motorRotorInertiaKgM2: badJm }), /motorRotorInertiaKgM2/);
  }

  // 6. Invalid endSupport (including Object.prototype keys like 'toString') & invalid axisOrientation throw domain Error (not TypeError!)
  for (const badSupport of ['invalid', '', 'toString', 'constructor']) {
    assert.throws(
      () => analyzeBallScrewAxis({ ...baseSpec, endSupport: badSupport }),
      (err) => err instanceof Error && !(err instanceof TypeError) && /endSupport/.test(err.message),
      `endSupport="${badSupport}" must throw domain Error`,
    );
  }
  for (const badOrient of ['diagonal', '', 'toString']) {
    assert.throws(
      () => analyzeBallScrewAxis({ ...baseSpec, axisOrientation: badOrient }),
      (err) => err instanceof Error && !(err instanceof TypeError) && /axisOrientation/.test(err.message),
    );
  }

  // 7. Zero non-negative boundary (mu=0, fExt=0, tp=0, eta=1, dr=d0) succeeds cleanly with finite outputs
  const boundary = analyzeBallScrewAxis({
    ...baseSpec,
    screwRootDiameterMM: baseSpec.screwNominalDiameterMM,
    guideFrictionCoeff: 0,
    externalAxialForceN: 0,
    preloadTorqueNm: 0,
    screwEfficiency: 1.0,
    motorRotorInertiaKgM2: 0.001,
  });
  assert.ok(Number.isFinite(boundary.criticalWhippingSpeedRPM) && boundary.criticalWhippingSpeedRPM > 0);
  assert.ok(Number.isFinite(boundary.eulerBucklingForceN) && boundary.eulerBucklingForceN > 0);
  assert.ok(Number.isFinite(boundary.inertiaMismatchRatio) && boundary.inertiaMismatchRatio > 0);
});

// ============================================================================
// #3832: Interference Shrink-Fit Material, Friction, Inner Bore & Finite Guards
// ============================================================================

test('#3832: analyzeInterferenceShrinkFit rejects invalid materials, negative friction/inner bore/clearance, and non-finite inputs', () => {
  const steel = {
    elasticModulusMPa: 206000,
    poissonsRatio: 0.3,
    yieldStrengthMPa: 350,
    thermalExpansionPerC: 11.7e-6,
  };
  const baseSpec = {
    nominalDiameterMM: 50,
    hubOuterDiameterMM: 90,
    shaftInnerDiameterMM: 0,
    engagementLengthMM: 40,
    diametralInterferenceMM: 0.05,
    shaftMaterial: steel,
    hubMaterial: steel,
    slipFrictionMu: 0.15,
    pressFrictionMu: 0.12,
    shrinkAssemblyClearanceMM: 0.05,
    ambientTempC: 20,
  };

  // 1. Both shaftMaterial & hubMaterial property validation (E > 0, Sy > 0, 0 <= nu < 0.5, alpha > 0, all finite)
  for (const matKey of ['shaftMaterial', 'hubMaterial']) {
    for (const badPos of [0, -100, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(
        () => analyzeInterferenceShrinkFit({ ...baseSpec, [matKey]: { ...steel, elasticModulusMPa: badPos } }),
        new RegExp(`${matKey}\\.elasticModulusMPa`),
      );
      assert.throws(
        () => analyzeInterferenceShrinkFit({ ...baseSpec, [matKey]: { ...steel, yieldStrengthMPa: badPos } }),
        new RegExp(`${matKey}\\.yieldStrengthMPa`),
      );
      assert.throws(
        () => analyzeInterferenceShrinkFit({ ...baseSpec, [matKey]: { ...steel, thermalExpansionPerC: badPos } }),
        new RegExp(`${matKey}\\.thermalExpansionPerC`),
      );
    }
    for (const badNu of [-0.01, -0.5, 0.5, 0.75, 1.0, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(
        () => analyzeInterferenceShrinkFit({ ...baseSpec, [matKey]: { ...steel, poissonsRatio: badNu } }),
        new RegExp(`${matKey}\\.poissonsRatio`),
      );
    }
  }

  // 2. Negative or non-finite shaftInnerDiameterMM (must NOT silently clamp to 0!)
  for (const badInner of [-1, -1e-6, 50, 60, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => analyzeInterferenceShrinkFit({ ...baseSpec, shaftInnerDiameterMM: badInner }),
      /shaftInnerDiameterMM|geometry/,
    );
  }

  // 3. Non-finite or non-positive primary dimensions & interference
  for (const field of ['nominalDiameterMM', 'hubOuterDiameterMM', 'engagementLengthMM', 'diametralInterferenceMM']) {
    for (const bad of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(
        () => analyzeInterferenceShrinkFit({ ...baseSpec, [field]: bad }),
        /Invalid shrink-fit geometry/,
      );
    }
  }

  // 4. Negative or non-finite friction coefficients, clearance, and non-finite ambientTempC
  for (const bad of [-0.01, -0.2, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => analyzeInterferenceShrinkFit({ ...baseSpec, slipFrictionMu: bad }), /slipFrictionMu/);
    assert.throws(() => analyzeInterferenceShrinkFit({ ...baseSpec, pressFrictionMu: bad }), /pressFrictionMu/);
    assert.throws(
      () => analyzeInterferenceShrinkFit({ ...baseSpec, shrinkAssemblyClearanceMM: bad }),
      /shrinkAssemblyClearanceMM/,
    );
  }
  for (const badTemp of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(() => analyzeInterferenceShrinkFit({ ...baseSpec, ambientTempC: badTemp }), /ambientTempC/);
  }

  // 5. Valid boundary values (poissonsRatio = 0, slipFrictionMu = 0, pressFrictionMu = 0, clearance = 0, ambientTempC = -40)
  const boundary = analyzeInterferenceShrinkFit({
    ...baseSpec,
    shaftMaterial: { ...steel, poissonsRatio: 0 },
    hubMaterial: { ...steel, poissonsRatio: 0 },
    slipFrictionMu: 0,
    pressFrictionMu: 0,
    shrinkAssemblyClearanceMM: 0,
    ambientTempC: -40,
  });
  assert.ok(Number.isFinite(boundary.interfacePressureMPa) && boundary.interfacePressureMPa > 0);
  assert.equal(boundary.slipTorqueCapacityNm, 0);
  assert.equal(boundary.axialHoldingForceN, 0);
  assert.equal(boundary.assemblyPressForceN, 0);
  const expectedDeltaT = 0.05 / (11.7e-6 * 50);
  assert.ok(Math.abs(boundary.shrinkFitDeltaTC - expectedDeltaT) < 1e-9);
  assert.ok(Math.abs(boundary.shrinkFitTargetTempC - (-40 + expectedDeltaT)) < 1e-9);
});
