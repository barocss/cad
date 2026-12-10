import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeCassonBloodViscosity,
  analyzeBiomedicalBloodFlow,
} from '../dist/index.js';

test('Casson whole-blood model exhibits shear-thinning viscosity and realistic human blood asymptote (~3.5 mPa*s)', () => {
  const lowShear = computeCassonBloodViscosity(10, 0.45, 1.2);
  const highShear = computeCassonBloodViscosity(1000, 0.45, 1.2);
  assert.ok(lowShear.apparentViscosityPaS > highShear.apparentViscosityPaS);
  assert.ok(highShear.highShearViscosityPaS * 1000 > 3.2 && highShear.highShearViscosityPaS * 1000 < 3.8);
});

test('Human ascending aorta vs coronary artery span inertia-dominated plug vs transitional Womersley regimes & realistic PWV', () => {
  const aorta = analyzeBiomedicalBloodFlow({
    arteryInnerRadiusMm: 12.5,
    wallThicknessMm: 1.6,
    wallElasticModulusKpa: 500,
    heartRateBpm: 72,
    meanFlowRateMlPerMin: 5200,
    vesselCurvatureRadiusMm: 35,
  });

  // Human aorta: alpha ~ 16-20 (inertia_dominated_plug), PWV ~ 5-6 m/s
  assert.equal(aorta.womersleyRegime, 'inertia_dominated_plug');
  assert.ok(aorta.womersleyNumberAlpha > 12 && aorta.womersleyNumberAlpha < 24);
  assert.ok(aorta.pulseWaveVelocityMPerS > 4.5 && aorta.pulseWaveVelocityMPerS < 6.5);
  assert.ok(aorta.deanNumber !== null && aorta.deanNumber > 200);
  assert.ok(aorta.pulsatilePeakWallShearStressPa > aorta.meanWallShearStressPa);

  const coronary = analyzeBiomedicalBloodFlow({
    arteryInnerRadiusMm: 1.8,
    wallThicknessMm: 0.45,
    wallElasticModulusKpa: 900,
    heartRateBpm: 72,
    meanFlowRateMlPerMin: 120,
  });
  assert.equal(coronary.womersleyRegime, 'transitional_pulsatile');
  assert.equal(coronary.atheroprotectiveWssRange, true);
  assert.equal(coronary.deanNumber, null);
});
