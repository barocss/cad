import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeCatenaryRiserGeometry,
  analyzeSteelCatenaryRiser,
} from '../dist/index.js';

test('Inelastic catenary riser geometry satisfies exact hyperbolic equilibrium identities', () => {
  const geom = computeCatenaryRiserGeometry(1000, 15);
  const a = geom.catenaryParameterM;
  const x = geom.touchdownHorizontalOffsetM;
  // Exact catenary equation: a * (cosh(x / a) - 1) === H = 1000 m
  assert.ok(Math.abs(a * (Math.cosh(x / a) - 1) - 1000) < 1e-9);
  // Exact arc length: a * sinh(x / a) === S
  assert.ok(Math.abs(a * Math.sinh(x / a) - geom.suspendedArcLengthM) < 1e-9);
});

test('1000 m deepwater 10-inch X65 Steel Catenary Riser computes hang-off tension & API 2RD TDP stress', () => {
  // 10-inch (273.1 mm OD x 20.6 mm WT) API 5L X65 oil export SCR in 1000 m water depth, 14 deg top angle
  const scr = analyzeSteelCatenaryRiser({
    waterDepthM: 1000,
    topAngleFromVerticalDeg: 14,
    pipeOuterDiameterMm: 273.1,
    wallThicknessMm: 20.6,
    internalFluidDensityKgM3: 800,
    seawaterDensityKgM3: 1025,
    steelSmysMPa: 450,
    internalPressureMPa: 5.0,
  });

  // Exact vector equilibrium: T_top === sqrt(H_0^2 + V_top^2)
  assert.ok(
    Math.abs(
      Math.hypot(scr.bottomTensionKN, scr.verticalTopTensionKN) - scr.topTensionKN,
    ) < 1e-6,
  );
  // 1000 m SCR at 14 deg has catenary radius a ~ 319 m, arc length ~ 1280 m, top tension ~ 1200-1700 kN
  assert.ok(scr.minBendRadiusTdpM > 280 && scr.minBendRadiusTdpM < 360);
  assert.ok(scr.topTensionKN > 1000 && scr.topTensionKN < 2000);
  assert.equal(scr.passesApi2RdCheck, true);
  assert.ok(scr.touchdownBendingStressMPa > 60 && scr.touchdownBendingStressMPa < 130);
});
