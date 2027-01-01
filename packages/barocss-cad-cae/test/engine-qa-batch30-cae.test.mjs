import test from 'node:test';
import assert from 'node:assert/strict';
import {
  simulateMbdSpringFriction,
  routePipe3D,
  routeWireHarness3D,
} from '../src/index.ts';

test('#4516 simulateMbdSpringFriction rejects RK4-unstable stiff step instead of emitting NaN/Infinity', () => {
  assert.throws(
    () =>
      simulateMbdSpringFriction(
        {
          id: 'b1',
          massKg: 0.001,
          stiffnessNPerM: 1e8,
          dampingNPerMPerS: 0,
          frictionMu: 0,
          initialPosM: 0.1,
          initialVelMPerS: 0,
        },
        { durationS: 2, dtS: 0.1 },
      ),
    RangeError,
  );

  // Overdamped unstable step also rejected
  assert.throws(
    () =>
      simulateMbdSpringFriction(
        {
          id: 'b2',
          massKg: 0.01,
          stiffnessNPerM: 10,
          dampingNPerMPerS: 1000,
          frictionMu: 0,
          initialPosM: 0.1,
          initialVelMPerS: 0,
        },
        { durationS: 1, dtS: 0.1 },
      ),
    RangeError,
  );

  // Stable step succeeds with finite outputs
  const ok = simulateMbdSpringFriction(
    {
      id: 'b_ok',
      massKg: 1.0,
      stiffnessNPerM: 100,
      dampingNPerMPerS: 2,
      frictionMu: 0.1,
      initialPosM: 0.05,
      initialVelMPerS: 0,
    },
    { durationS: 0.2, dtS: 0.005 },
  );
  assert.ok(Number.isFinite(ok.peakDynamicForceN));
  assert.ok(Number.isFinite(ok.feaLoadCaseHandoff.peakForceN));
  assert.equal(ok.integratorUsed, 'rk4');
  assert.equal(ok.substepHalvings, 0);
  assert.ok(ok.samples.every((s) => Number.isFinite(s.positionM) && Number.isFinite(s.velocityMPerS)));

  // Stiff spring-damper regime: explicit RK4 throws, implicit-trbdf2 and auto stay finite & accurate.
  const stiffBody = {
    id: 'b_stiff',
    massKg: 1.0,
    stiffnessNPerM: 1e6,
    dampingNPerMPerS: 200,
    frictionMu: 0.15,
    initialPosM: 0.01,
    initialVelMPerS: 0,
  };
  assert.throws(() => simulateMbdSpringFriction(stiffBody, { durationS: 0.1, dtS: 0.01, integrator: 'rk4' }), RangeError);
  const implicitRes = simulateMbdSpringFriction(stiffBody, { durationS: 0.1, dtS: 0.01, integrator: 'implicit-trbdf2' });
  assert.equal(implicitRes.integratorUsed, 'implicit-trbdf2');
  assert.ok(Number.isFinite(implicitRes.peakDynamicForceN) && implicitRes.peakDynamicForceN > 0);
  assert.ok(implicitRes.samples.every((s) => Number.isFinite(s.positionM) && Number.isFinite(s.velocityMPerS)));
  const autoRes = simulateMbdSpringFriction(stiffBody, { durationS: 0.1, dtS: 0.01, integrator: 'auto' });
  assert.equal(autoRes.integratorUsed, 'implicit-trbdf2');
  assert.equal(autoRes.peakDynamicForceN, implicitRes.peakDynamicForceN);

  // Non-stiff regime: auto chooses rk4 and matches implicit-trbdf2 peak force closely.
  const autoSoft = simulateMbdSpringFriction(
    {
      id: 'b_soft',
      massKg: 1.0,
      stiffnessNPerM: 100,
      dampingNPerMPerS: 2,
      frictionMu: 0.1,
      initialPosM: 0.05,
      initialVelMPerS: 0,
    },
    { durationS: 0.2, dtS: 0.002, integrator: 'auto' },
  );
  const impSoft = simulateMbdSpringFriction(
    {
      id: 'b_soft',
      massKg: 1.0,
      stiffnessNPerM: 100,
      dampingNPerMPerS: 2,
      frictionMu: 0.1,
      initialPosM: 0.05,
      initialVelMPerS: 0,
    },
    { durationS: 0.2, dtS: 0.002, integrator: 'implicit-trbdf2' },
  );
  assert.equal(autoSoft.integratorUsed, 'rk4');
  assert.ok(Math.abs(autoSoft.samples.at(-1).positionM - impSoft.samples.at(-1).positionM) < 1e-4);
  assert.ok(Math.abs(autoSoft.samples.at(-1).velocityMPerS - impSoft.samples.at(-1).velocityMPerS) < 5e-4);

  // Constant velocity exactness (0th/1st-order consistency): x(1) = 1.0 exactly
  const cv = simulateMbdSpringFriction(
    { id: 'b_cv', massKg: 1, stiffnessNPerM: 0, dampingNPerMPerS: 0, frictionMu: 0, initialPosM: 0, initialVelMPerS: 1 },
    { durationS: 1.0, dtS: 0.1, integrator: 'implicit-trbdf2' },
  );
  assert.ok(Math.abs(cv.samples.at(-1).positionM - 1.0) < 1e-6, `expected x(1)=1, got ${cv.samples.at(-1).positionM}`);

  // Undamped harmonic oscillator 2nd-order convergence on dtS halving: exact cos(10)
  const oscBody = { id: 'b_osc', massKg: 1, stiffnessNPerM: 100, dampingNPerMPerS: 0, frictionMu: 0, initialPosM: 1, initialVelMPerS: 0 };
  const exactX = Math.cos(10);
  const errCoarse = Math.abs(simulateMbdSpringFriction(oscBody, { durationS: 1.0, dtS: 0.01, integrator: 'implicit-trbdf2' }).samples.at(-1).positionM - exactX);
  const errFine = Math.abs(simulateMbdSpringFriction(oscBody, { durationS: 1.0, dtS: 0.005, integrator: 'implicit-trbdf2' }).samples.at(-1).positionM - exactX);
  assert.ok(errFine < 1e-3, `expected fine error < 1e-3, got ${errFine}`);
  assert.ok(errFine / errCoarse < 0.30, `expected ~4x error drop (2nd-order), got ratio=${errFine / errCoarse}`);

  // Invalid integrator name throws RangeError
  assert.throws(() => simulateMbdSpringFriction(stiffBody, { durationS: 0.1, dtS: 0.01, integrator: 'bogus' }), RangeError);
});

test('#4517 routePipe3D deduplicates blocked fallback path and rejects non-positive pipe/flow parameters', () => {
  const blocked = routePipe3D(
    [0, 0, 0],
    [100, 0, 0],
    { specId: 'DN50', nominalDiameterMM: 50, wallThicknessMM: 3, minBendRadiusMM: 75, roughnessMM: 0.045 },
    { obstacles: [{ id: 'wall', minMM: [-10, -10, -10], maxMM: [110, 10, 10] }] },
  );
  assert.equal(blocked.collisionFree, false);
  assert.equal(blocked.elbowCount, 0);
  assert.equal(blocked.segments.length, 1);
  assert.equal(blocked.segments.filter((s) => s.lengthMM === 0).length, 0);
  assert.equal(blocked.totalLengthMM, 100);

  // Negative / zero / non-finite dimensions & flow parameters rejected with RangeError
  assert.throws(
    () =>
      routePipe3D(
        [0, 0, 0],
        [100, 100, 0],
        { specId: 'BAD', nominalDiameterMM: -50, wallThicknessMM: 3, minBendRadiusMM: 75, roughnessMM: 0.045 },
      ),
    RangeError,
  );
  assert.throws(
    () =>
      routePipe3D(
        [0, 0, 0],
        [100, 100, 0],
        { specId: 'BAD', nominalDiameterMM: 50, wallThicknessMM: -3, minBendRadiusMM: 75, roughnessMM: 0.045 },
      ),
    RangeError,
  );
  assert.throws(
    () =>
      routePipe3D(
        [0, 0, 0],
        [100, 100, 0],
        { specId: 'BAD', nominalDiameterMM: 50, wallThicknessMM: 3, minBendRadiusMM: 0, roughnessMM: 0.045 },
      ),
    RangeError,
  );
  assert.throws(
    () =>
      routePipe3D(
        [0, 0, 0],
        [100, 100, 0],
        { specId: 'DN50', nominalDiameterMM: 50, wallThicknessMM: 3, minBendRadiusMM: 75, roughnessMM: 0.045 },
        { flowVelocityMPerS: -5, fluidDensityKgPerM3: 1000 },
      ),
    RangeError,
  );
  assert.throws(
    () =>
      routePipe3D(
        [0, 0, 0],
        [100, 100, 0],
        { specId: 'DN50', nominalDiameterMM: 50, wallThicknessMM: 3, minBendRadiusMM: 75, roughnessMM: 0.045 },
        { flowVelocityMPerS: 2, fluidDensityKgPerM3: -1000 },
      ),
    RangeError,
  );
});

test('#4520 routeWireHarness3D uses turn-angle inscribed fillet radius and rejects invalid specs', () => {
  // 180-degree hairpin reversal -> physical bend radius = 0 mm, bendRadiusOk = false
  const hairpin = routeWireHarness3D({
    id: 'h_hairpin',
    from: [0, 0, 0],
    waypoints: [[100, 0, 0]],
    to: [0, 0, 0],
    minBendRadiusMM: 20,
    outerDiameterMM: 5,
  });
  assert.equal(hairpin.bendCount, 1);
  assert.equal(hairpin.minObservedBendRadiusMM, 0);
  assert.equal(hairpin.bendRadiusOk, false);

  // 90-degree bend: R_max = 0.5 * min(100, 100) / tan(45 deg) = 50 mm
  const rightAngle = routeWireHarness3D({
    id: 'h_90',
    from: [0, 0, 0],
    waypoints: [[100, 0, 0]],
    to: [100, 100, 0],
    minBendRadiusMM: 20,
    outerDiameterMM: 5,
  });
  assert.equal(rightAngle.bendCount, 1);
  assert.equal(rightAngle.minObservedBendRadiusMM, 50);
  assert.equal(rightAngle.bendRadiusOk, true);

  // Sharp 120-degree turn (60-degree interior angle): R_max = 50 / sqrt(3) ≈ 28.868 mm
  const sharp120 = routeWireHarness3D({
    id: 'h_120',
    from: [0, 0, 0],
    waypoints: [[100, 0, 0]],
    to: [50, 50 * Math.sqrt(3), 0],
    minBendRadiusMM: 30,
    outerDiameterMM: 5,
  });
  assert.equal(sharp120.bendCount, 1);
  assert.ok(Math.abs(sharp120.minObservedBendRadiusMM - 50 / Math.sqrt(3)) < 1e-2);
  assert.equal(sharp120.bendRadiusOk, false);

  // Collinear waypoint -> 0 bends
  const straight = routeWireHarness3D({
    id: 'h_straight',
    from: [0, 0, 0],
    waypoints: [[50, 0, 0]],
    to: [100, 0, 0],
    minBendRadiusMM: 20,
    outerDiameterMM: 5,
  });
  assert.equal(straight.bendCount, 0);
  assert.equal(straight.bendRadiusOk, true);

  // Invalid inputs rejected with RangeError
  assert.throws(
    () =>
      routeWireHarness3D({
        id: 'bad_nan',
        from: [Number.NaN, 0, 0],
        to: [100, 0, 0],
        minBendRadiusMM: 20,
        outerDiameterMM: 5,
      }),
    RangeError,
  );
  assert.throws(
    () =>
      routeWireHarness3D({
        id: 'bad_rad',
        from: [0, 0, 0],
        to: [100, 0, 0],
        minBendRadiusMM: 0,
        outerDiameterMM: 5,
      }),
    RangeError,
  );
  assert.throws(
    () =>
      routeWireHarness3D({
        id: 'bad_od',
        from: [0, 0, 0],
        to: [100, 0, 0],
        minBendRadiusMM: 20,
        outerDiameterMM: -1,
      }),
    RangeError,
  );
});
