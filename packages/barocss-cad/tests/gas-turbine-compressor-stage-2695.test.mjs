import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeAxialCompressorStage } from '../dist/index.js';

test('Symmetric 50% reaction axial compressor stage satisfies alpha1 == beta2, alpha2 == beta1 & stall-free Lieblein DF', () => {
  const res = analyzeAxialCompressorStage({
    meanBladeSpeedUMPerS: 260,
    axialVelocityCxMPerS: 170,
    inletAbsoluteAngleAlpha1Deg: 25,
    rotorExitRelativeAngleBeta2Deg: 25,
    inletTotalTempK: 288.15,
    inletTotalPressureKpa: 101.325,
    stageIsentropicEfficiency: 0.89,
    rotorSolidity: 1.25,
    statorSolidity: 1.25,
  });

  // Symmetric 50% reaction check: R == 0.50 identically, beta1 == alpha2, DF_rotor == DF_stator
  assert.ok(Math.abs(res.degreeOfReaction - 0.5) < 1e-12);
  assert.ok(Math.abs(res.rotorInletRelativeAngleBeta1Deg - res.rotorExitAbsoluteAngleAlpha2Deg) < 1e-9);
  assert.ok(Math.abs(res.rotorDiffusionFactor - res.statorDiffusionFactor) < 1e-9);
  assert.equal(res.stallFreeAerodynamics, true);
  assert.ok(res.stageLoadingPsi > 0.3 && res.stageLoadingPsi < 0.5);
  assert.ok(res.stagePressureRatio > 1.2 && res.stagePressureRatio < 1.5);
  assert.ok(res.rotorInletRelativeMach > 0.6 && res.rotorInletRelativeMach < 0.9);
});

test('Overloaded high-turning compressor stage breaches Lieblein DF > 0.60 stall limit', () => {
  const overloaded = analyzeAxialCompressorStage({
    meanBladeSpeedUMPerS: 300,
    axialVelocityCxMPerS: 140,
    inletAbsoluteAngleAlpha1Deg: 10,
    rotorExitRelativeAngleBeta2Deg: 5,
    rotorSolidity: 0.85,
    statorSolidity: 0.85,
  });
  assert.ok(overloaded.rotorDiffusionFactor > 0.6 || overloaded.statorDiffusionFactor > 0.6);
  assert.equal(overloaded.stallFreeAerodynamics, false);
});
