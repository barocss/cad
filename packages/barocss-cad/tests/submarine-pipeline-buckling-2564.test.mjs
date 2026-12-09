import test from 'node:test';
import assert from 'node:assert/strict';
import {
  solveDnvExternalCollapsePressure,
  analyzeSubseaPipeline,
} from '../dist/index.js';

test('DNV-ST-F101 collapse solver satisfies cubic equation and is strictly below min(P_el, P_p)', () => {
  const pel = 18.0;
  const pp = 36.0;
  const f0 = 0.005;
  const dt = 25;
  const pc = solveDnvExternalCollapsePressure(pel, pp, f0, dt);

  assert.ok(pc > 0 && pc < Math.min(pel, pp));
  const lhs = (pc - pel) * (pc * pc - pp * pp);
  const rhs = pc * pel * pp * f0 * dt;
  assert.ok(Math.abs(lhs - rhs) < 1e-6);
});

test('deepwater 1200 m X65 pipeline external collapse & buckle propagation arrestor check', () => {
  // 20-inch (508 mm OD), 22.2 mm wall (D/t = 22.9), API 5L X65 (450 MPa) at 1200 m depth (P_ext ≈ 12.1 MPa)
  const res = analyzeSubseaPipeline({
    outerDiameterMm: 508,
    wallThicknessMm: 22.2,
    yieldStrengthMpa: 450,
    waterDepthM: 1200,
    seabedWaterVelocityMPerS: 0.4,
    concreteCoatingThicknessMm: 0,
  });

  // External pressure = 1025 * 9.80665 * 1200 / 1e6 = 12.06 MPa
  assert.ok(Math.abs(res.externalHydrostaticPressureMpa - 12.062) < 0.02);
  // Collapse pressure > 22 MPa => safe against initiation, but propagation pressure ~ 6.3 MPa < 12.1 MPa => needs buckle arrestors
  assert.ok(res.dnvCollapsePressureMpa > 20 && res.dnvCollapsePressureMpa < 35);
  assert.equal(res.passesCollapseCheck, true);
  assert.ok(res.bucklePropagationPressureMpa > 5 && res.bucklePropagationPressureMpa < 8);
  assert.equal(res.requiresBuckleArrestors, true);
});

test('shallow-water gas trunkline requires concrete weight coating (CWC) for on-bottom stability', () => {
  // 36-inch (914 mm OD), 19 mm wall, empty gas pipeline in 40 m water with strong 1.6 m/s current
  const bare = analyzeSubseaPipeline({
    outerDiameterMm: 914,
    wallThicknessMm: 19,
    yieldStrengthMpa: 450,
    waterDepthM: 40,
    internalFluidDensityKgPerM3: 0,
    concreteCoatingThicknessMm: 0,
    seabedWaterVelocityMPerS: 1.6,
  });

  // Bare 36-inch empty steel pipe is buoyant or marginally stable in 1.6 m/s current
  assert.equal(bare.passesOnBottomStability, false);
  assert.ok(bare.requiredConcreteCoatingMm > 30 && bare.requiredConcreteCoatingMm < 150);

  // Applying required CWC thickness restores on-bottom stability
  const coated = analyzeSubseaPipeline({
    outerDiameterMm: 914,
    wallThicknessMm: 19,
    yieldStrengthMpa: 450,
    waterDepthM: 40,
    internalFluidDensityKgPerM3: 0,
    concreteCoatingThicknessMm: Math.ceil(bare.requiredConcreteCoatingMm) + 2,
    seabedWaterVelocityMPerS: 1.6,
  });
  assert.equal(coated.passesOnBottomStability, true);
  assert.ok(coated.submergedWeightNPerM > 3000);
});
