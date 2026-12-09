import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeParticleDragCoeff,
  computeDurandFactorFL,
  analyzeSlurryPipelineDurand,
} from '../dist/index.js';

test('Schiller-Naumann particle drag coefficient and Durand F_L scaling', () => {
  // Coarse 2 mm quartz sand settles in transitional/Newton regime (Cd ~ 0.44–1.0)
  // Fine 0.1 mm sand settles near Stokes regime (higher Cd)
  const cdCoarse = computeParticleDragCoeff(2.0, 2.65);
  const cdFine = computeParticleDragCoeff(0.1, 2.65);
  assert.ok(cdCoarse >= 0.44 && cdCoarse < 1.2);
  assert.ok(cdFine > cdCoarse * 5);

  const flFine = computeDurandFactorFL(0.15, 0.2);
  const flCoarse = computeDurandFactorFL(1.0, 0.2);
  assert.ok(flCoarse > flFine);
});

test('10-inch tailings slurry pipeline Durand deposition velocity, head loss & pump power', () => {
  // D = 0.25 m, L = 1500 m, dZ = 20 m, Q = 0.18 m^3/s (V = 3.67 m/s), Cv = 0.20, quartz Ss = 2.65, d50 = 0.4 mm
  const res = analyzeSlurryPipelineDurand({
    pipeDiameterM: 0.25,
    pipeLengthM: 1500,
    elevationChangeM: 20,
    slurryFlowRateM3PerS: 0.18,
    solidsVolFractionCv: 0.2,
    solidsSpecificGravity: 2.65,
    particleDiameterD50Mm: 0.4,
    pumpEfficiency: 0.72,
  });

  // Mixture SG = 1 + 0.20 * (2.65 - 1) = 1.33; Cw = (0.20*2.65)/1.33 = 0.3985
  assert.ok(Math.abs(res.mixtureSpecificGravitySm - 1.33) < 1e-9);
  assert.ok(Math.abs(res.solidsMassFractionCw - 0.53 / 1.33) < 1e-6);
  // Velocity = 0.18 / (pi * 0.25^2 / 4) = 3.667 m/s
  assert.ok(Math.abs(res.slurryVelocityMPerS - 3.667) < 0.01);
  // Critical deposition velocity for 0.25 m pipe quartz slurry ~ 2.4–3.4 m/s
  assert.ok(res.criticalDepositionVelocityMPerS > 2.0 && res.criticalDepositionVelocityMPerS < 3.6);
  assert.equal(res.passesNonSettlingCheck, true);
  // Heterogeneous slurry head gradient exceeds clear water gradient
  assert.ok(res.slurryHeadGradientMPerM > res.clearWaterHeadGradientMPerM * 1.3);
  assert.ok(res.pumpShaftPowerKw > 150 && res.pumpShaftPowerKw < 600);
});

test('low slurry velocity fails Durand non-settling deposition safety check', () => {
  const slow = analyzeSlurryPipelineDurand({
    pipeDiameterM: 0.25,
    pipeLengthM: 500,
    slurryFlowRateM3PerS: 0.08, // V = 1.63 m/s < V_L
    solidsVolFractionCv: 0.22,
    solidsSpecificGravity: 2.65,
    particleDiameterD50Mm: 0.6,
  });
  assert.equal(slow.passesNonSettlingCheck, false);
  assert.ok(slow.velocitySafetyRatio < 1.0);
});
