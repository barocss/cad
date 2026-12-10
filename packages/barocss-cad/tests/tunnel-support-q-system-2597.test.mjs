import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeRockMassQValue,
  analyzeTunnelSupportQSystem,
} from '../dist/index.js';

test('NGI Q-value, RMR correlation, and Barton unsupported span formulas', () => {
  // Textbook granite: RQD=80, Jn=9, Jr=3, Ja=1, Jw=1, SRF=1 -> Q = (80/9)*(3/1)*(1/1) = 26.667
  const q = computeRockMassQValue({
    rqdPct: 80,
    jn: 9,
    jr: 3,
    ja: 1,
    jw: 1,
    srf: 1,
  });
  assert.ok(Math.abs(q - 80 / 3) < 1e-9);

  // RQD < 10 clamped to 10 per NGI convention
  const qLow = computeRockMassQValue({
    rqdPct: 4,
    jn: 12,
    jr: 1,
    ja: 4,
    jw: 0.66,
    srf: 2.5,
  });
  assert.ok(Math.abs(qLow - (10 / 12) * (1 / 4) * (0.66 / 2.5)) < 1e-12);
});

test('Tunnel Q-system distinguishes unsupported competent granite vs supported poor rock', () => {
  // Good rock (Q = 26.67), 6 m water tunnel (ESR = 1.3): maxUnsupportedSpan = 2*1.3*26.67^0.4 = 9.67 m > 6 m
  const goodRock = analyzeTunnelSupportQSystem({
    rqdPct: 80,
    jn: 9,
    jr: 3,
    ja: 1,
    jw: 1,
    srf: 1,
    spanM: 6,
    esr: 1.3,
    intactUcsMPa: 120,
  });
  assert.equal(goodRock.requiresSupport, false);
  assert.equal(goodRock.supportCategoryIndex, 1);
  assert.ok(goodRock.estimatedRmr > 70 && goodRock.estimatedRmr < 73);
  assert.ok(goodRock.deformationModulusGPa > 30);

  // Poor rock (Q ~ 0.37), 10 m highway tunnel (ESR = 1.0): requires systematic bolting & Sfr shotcrete
  const poorRock = analyzeTunnelSupportQSystem({
    rqdPct: 45,
    jn: 12,
    jr: 1.5,
    ja: 3,
    jw: 0.66,
    srf: 2.5,
    spanM: 10,
    esr: 1.0,
    intactUcsMPa: 50,
    boltCapacityKN: 200,
  });
  assert.equal(poorRock.requiresSupport, true);
  assert.ok(poorRock.supportCategoryIndex >= 4 && poorRock.supportCategoryIndex <= 7);
  assert.ok(Math.abs(poorRock.boltLengthM - 3.5) < 1e-9); // 2 + 0.15 * 10
  assert.ok(poorRock.shotcreteThicknessMm >= 60);
  assert.ok(poorRock.roofSupportPressureKPa > 100);
  assert.ok(poorRock.boltSafetyFactor > 0.3);
});
