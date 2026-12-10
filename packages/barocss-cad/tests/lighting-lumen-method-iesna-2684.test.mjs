import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeEffectiveCavityReflectance,
  analyzeLightingLumenMethod,
} from '../dist/index.js';

test('Effective cavity reflectance equals base reflectance at CR=0 and decreases with deeper dark-walled cavity', () => {
  assert.equal(computeEffectiveCavityReflectance(0.8, 0.5, 0), 0.8);
  const cr1 = computeEffectiveCavityReflectance(0.8, 0.5, 1.0);
  const cr4 = computeEffectiveCavityReflectance(0.8, 0.5, 4.0);
  assert.ok(cr1 > 0.6 && cr1 < 0.72);
  assert.ok(cr4 < cr1);
});

test('12m x 9m open office LED lumen-method design meets 500 lux, S/MH spacing & ASHRAE 90.1 LPD budget', () => {
  const res = analyzeLightingLumenMethod({
    roomLengthM: 12,
    roomWidthM: 9,
    ceilingHeightM: 3.0,
    workPlaneHeightM: 0.75,
    luminaireSuspensionM: 0,
    targetIlluminanceLux: 500,
    luminaireLumens: 4500,
    luminaireWatts: 36,
    ashraeMaxLpdWPerM2: 8.5,
  });

  // h_rc = 2.25 m, RCR = 5 * 2.25 * (12 + 9) / 108 = 2.1875
  assert.equal(res.roomAreaM2, 108);
  assert.ok(Math.abs(res.roomCavityRatioRcr - 2.1875) < 1e-9);
  assert.equal(res.ceilingCavityRatioCcr, 0);
  assert.equal(res.effectiveCeilingReflectance, 0.8);
  assert.ok(res.coefficientOfUtilization > 0.6 && res.coefficientOfUtilization < 0.85);
  assert.ok(res.maintainedIlluminanceLux >= 500);
  assert.ok(res.initialIlluminanceLux > res.maintainedIlluminanceLux);
  assert.equal(res.meetsUniformitySpacing, true);
  assert.equal(res.meetsAshraeLpdBudget, true);
  assert.equal(res.luminaireEfficacyLmPerW, 125);
});
