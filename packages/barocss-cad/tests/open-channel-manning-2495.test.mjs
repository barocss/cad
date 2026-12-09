import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeChannelSectionGeometry,
  evaluateManningUniformFlow,
  solveCriticalDepth,
  analyzeOpenChannelFlow,
  analyzeHydraulicJump,
} from '../dist/index.js';

test('Manning uniform flow normal depth, critical depth, and mild/steep slope classification', () => {
  // Trapezoidal concrete canal: b = 4 m, z = 1.5, n = 0.013, S0 = 0.0005, Q = 15 m^3/s
  const shape = { kind: 'trapezoidal', bottomWidthM: 4.0, sideSlopeZ: 1.5 };
  const design = analyzeOpenChannelFlow({
    shape,
    dischargeM3PerS: 15.0,
    manningN: 0.013,
    bedSlope: 0.0005,
  });

  // Check Manning equation residual at solved normal depth
  assert.ok(Math.abs(design.normalFlow.dischargeM3PerS - 15.0) < 1e-5);
  assert.equal(design.slopeType, 'mild');
  assert.equal(design.normalFlow.regime, 'subcritical');
  assert.ok(design.normalDepthM > design.criticalDepthM);

  // Check exact rectangular critical depth y_c = (q^2 / g)^(1/3)
  const rectShape = { kind: 'rectangular', bottomWidthM: 3.0 };
  const ycRect = solveCriticalDepth(rectShape, 12.0, 9.80665);
  const expectedYc = Math.cbrt((4.0 * 4.0) / 9.80665);
  assert.ok(Math.abs(ycRect - expectedYc) < 1e-9);

  // Partially-full circular storm sewer: D = 1.2 m, half-full (y = 0.6 m) has R_h = D/4 = 0.3 m
  const circGeom = computeChannelSectionGeometry({ kind: 'circular', diameterM: 1.2 }, 0.6);
  assert.ok(Math.abs(circGeom.hydraulicRadiusM - 0.3) < 1e-9);
  const circFlow = evaluateManningUniformFlow({
    shape: { kind: 'circular', diameterM: 1.2 },
    manningN: 0.013,
    bedSlope: 0.004,
    depthM: 0.6,
  });
  assert.ok(circFlow.dischargeM3PerS > 1.0 && circFlow.dischargeM3PerS < 2.0);
});

test('Belanger hydraulic jump sequent depth, energy dissipation, and specific force conservation', () => {
  // Rectangular spillway apron: b = 5 m, Q = 30 m^3/s, supercritical upstream depth y1 = 0.5 m
  // v1 = 12 m/s, Fr1 = 12 / sqrt(9.80665 * 0.5) = 5.419 (steady jump)
  const rectJump = analyzeHydraulicJump({
    shape: { kind: 'rectangular', bottomWidthM: 5.0 },
    dischargeM3PerS: 30.0,
    upstreamDepthM: 0.5,
  });

  assert.ok(rectJump.upstreamFroude > 5.3 && rectJump.upstreamFroude < 5.5);
  assert.equal(rectJump.jumpStrengthClass, 'steady');
  // Belanger exact: y2 = 0.5 * 0.5 * (sqrt(1 + 8*Fr1^2) - 1) ≈ 3.59 m
  const expectedY2 = 0.25 * (Math.sqrt(1 + 8 * rectJump.upstreamFroude ** 2) - 1);
  assert.ok(Math.abs(rectJump.sequentDepthM - expectedY2) < 1e-9);
  assert.ok(rectJump.downstreamFroude < 1.0);
  // Exact rectangular head loss formula: (y2 - y1)^3 / (4 * y1 * y2)
  const expectedLoss = Math.pow(rectJump.sequentDepthM - 0.5, 3) / (4 * 0.5 * rectJump.sequentDepthM);
  assert.ok(Math.abs(rectJump.energyHeadLossM - expectedLoss) < 1e-6);
  assert.ok(rectJump.powerDissipatedW > 1.0e6);

  // Trapezoidal hydraulic jump via general specific force conservation
  const trapJump = analyzeHydraulicJump({
    shape: { kind: 'trapezoidal', bottomWidthM: 3.0, sideSlopeZ: 1.0 },
    dischargeM3PerS: 20.0,
    upstreamDepthM: 0.5,
  });
  assert.ok(trapJump.sequentDepthM > trapJump.upstreamDepthM * 3);
  assert.ok(trapJump.downstreamFroude < 1.0);
  assert.ok(trapJump.energyHeadLossM > 1.0);
});
