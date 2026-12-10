import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeHydraulicFracture } from '../dist/index.js';

test('impermeable PKN & KGD hydraulic fractures conserve injected volume with 100% fluid efficiency', () => {
  const pkn = analyzeHydraulicFracture({
    model: 'pkn',
    injectionRateM3PerMin: 6.0,
    pumpingTimeMin: 60,
    fractureHeightM: 35,
    rockYoungsModulusGpa: 25,
    rockPoissonRatio: 0.25,
    fluidViscosityCp: 80,
    minHorizontalStressMpa: 35,
    carterLeakoffCoeffMPerSqrtMin: 0,
  });

  assert.equal(pkn.totalInjectedVolumeM3, 360);
  assert.ok(Math.abs(pkn.fluidEfficiency - 1.0) < 1e-5);
  assert.ok(Math.abs(pkn.fractureVolumeM3 - 360) < 0.05);
  // Typical PKN fracture: L_f ~ 400–900 m, w_0 ~ 5–18 mm, p_net ~ 2–10 MPa
  assert.ok(pkn.fractureHalfLengthM > 300 && pkn.fractureHalfLengthM < 1200);
  assert.ok(pkn.maxWellboreWidthMm > 4 && pkn.maxWellboreWidthMm < 20);
  assert.ok(pkn.netPressureMpa > 1.5 && pkn.netPressureMpa < 12);
  assert.ok(Math.abs(pkn.bottomholeTreatingPressureMpa - (35 + pkn.netPressureMpa)) < 1e-9);

  const kgd = analyzeHydraulicFracture({
    model: 'kgd',
    injectionRateM3PerMin: 6.0,
    pumpingTimeMin: 60,
    fractureHeightM: 35,
    rockYoungsModulusGpa: 25,
    fluidViscosityCp: 80,
    minHorizontalStressMpa: 35,
    carterLeakoffCoeffMPerSqrtMin: 0,
  });
  // KGD produces shorter, wider fracture than PKN for same volume & height
  assert.ok(kgd.maxWellboreWidthMm > pkn.maxWellboreWidthMm);
  assert.ok(kgd.fractureHalfLengthM < pkn.fractureHalfLengthM);
  assert.ok(Math.abs(kgd.fluidEfficiency - 1.0) < 1e-5);
});

test('Carter formation fluid leakoff lowers fluid efficiency and fracture half-length', () => {
  const base = {
    model: 'pkn',
    injectionRateM3PerMin: 8.0,
    pumpingTimeMin: 45,
    fractureHeightM: 40,
    rockYoungsModulusGpa: 30,
    fluidViscosityCp: 100,
    minHorizontalStressMpa: 40,
  };
  const tight = analyzeHydraulicFracture({ ...base, carterLeakoffCoeffMPerSqrtMin: 0.0001 });
  const permeable = analyzeHydraulicFracture({ ...base, carterLeakoffCoeffMPerSqrtMin: 0.001 });

  assert.ok(permeable.fluidEfficiency < tight.fluidEfficiency);
  assert.ok(permeable.fluidEfficiency > 0.15 && permeable.fluidEfficiency < 0.65);
  assert.ok(permeable.fractureHalfLengthM < tight.fractureHalfLengthM * 0.6);
  assert.ok(Math.abs(permeable.fractureVolumeM3 + permeable.leakoffVolumeM3 - permeable.totalInjectedVolumeM3) < 0.1);
});
