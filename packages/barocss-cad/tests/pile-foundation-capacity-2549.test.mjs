import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeApiClayAlpha,
  computeMeyerhofPileNq,
  computeConverseLabarreEfficiency,
  analyzePileFoundationCapacity,
} from '../dist/index.js';

test('API clay alpha, Meyerhof deep N_q*, and Converse-Labarre pile group efficiency', () => {
  // Soft clay (su = 30 kPa, sigma'v = 60 kPa => psi = 0.5): alpha = 0.5 / sqrt(0.5) ≈ 0.707
  const aSoft = computeApiClayAlpha(30, 60);
  assert.ok(Math.abs(aSoft - 0.7071) < 0.01);
  // Stiff clay (psi = 2.0): alpha = 0.5 * 2^(-0.25) ≈ 0.420
  const aStiff = computeApiClayAlpha(120, 60);
  assert.ok(Math.abs(aStiff - 0.4204) < 0.01);

  // Higher sand friction angle markedly increases deep bearing N_q*
  const nq30 = computeMeyerhofPileNq(30);
  const nq38 = computeMeyerhofPileNq(38);
  assert.ok(nq30 > 25 && nq30 < 50);
  assert.ok(nq38 > nq30 * 2);

  // 3x3 pile group at 3D spacing: theta = atan(1/3) = 18.43 deg, factor = 12/9 = 4/3
  // eta_g = 1 - (18.43/90)*(4/3) = 0.727
  const eta3x3 = computeConverseLabarreEfficiency(0.6, 1.8, 3, 3);
  assert.ok(Math.abs(eta3x3 - 0.727) < 0.01);
});

test('multi-layer clay-over-dense-sand driven pile axial capacity & 3x3 group', () => {
  // 0.6 m dia concrete pile, 18 m long through 10 m medium clay into 12 m dense sand
  const res = analyzePileFoundationCapacity({
    pileDiameterM: 0.6,
    pileLengthM: 18.0,
    installationMethod: 'driven',
    pileModulusMpa: 30000,
    layers: [
      {
        name: 'Medium Clay',
        soilType: 'clay',
        thicknessM: 10.0,
        effectiveUnitWeightKnPerM3: 9.0,
        undrainedShearStrengthKpa: 60,
      },
      {
        name: 'Dense Bearing Sand',
        soilType: 'sand',
        thicknessM: 12.0,
        effectiveUnitWeightKnPerM3: 10.5,
        frictionAngleDeg: 36,
      },
    ],
    appliedAxialLoadKn: 1000,
    targetFactorOfSafety: 2.5,
    groupRows: 3,
    groupCols: 3,
    groupSpacingM: 1.8,
  });

  assert.equal(res.embeddedLengthM, 18.0);
  assert.equal(res.layerContributions.length, 2);
  assert.ok(res.ultimateShaftCapacityKn > 1000 && res.ultimateShaftCapacityKn < 3000);
  assert.ok(res.ultimateTipCapacityKn > 1200 && res.ultimateTipCapacityKn < 4000);
  assert.ok(res.ultimateSinglePileCapacityKn > 2500);
  assert.equal(res.passesSinglePileCheck, true);
  assert.equal(res.totalPilesInGroup, 9);
  assert.ok(res.groupEfficiency > 0.70 && res.groupEfficiency < 0.76);
  assert.ok(res.elasticShorteningMm > 0.5 && res.elasticShorteningMm < 5.0);
});

test('drilled shaft has lower sand end bearing than driven displacement pile', () => {
  const base = {
    pileDiameterM: 0.8,
    pileLengthM: 12.0,
    layers: [
      {
        soilType: 'sand',
        thicknessM: 15.0,
        effectiveUnitWeightKnPerM3: 10.0,
        frictionAngleDeg: 34,
      },
    ],
  };
  const driven = analyzePileFoundationCapacity({ ...base, installationMethod: 'driven' });
  const drilled = analyzePileFoundationCapacity({ ...base, installationMethod: 'drilled' });
  assert.ok(driven.ultimateTipCapacityKn > drilled.ultimateTipCapacityKn * 1.4);
  assert.ok(driven.ultimateShaftCapacityKn > drilled.ultimateShaftCapacityKn * 1.2);
});
