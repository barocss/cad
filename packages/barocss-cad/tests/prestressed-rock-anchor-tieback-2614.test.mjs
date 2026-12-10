import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeRequiredAnchorBondLengthM,
  analyzePrestressedRockAnchor,
} from '../dist/index.js';

test('PTI DC35.1 anchor bond length enforces formula and minimum rock/soil lengths', () => {
  // Small load in strong granite -> governed by PTI 3.0 m minimum rock bond length
  const lbMin = computeRequiredAnchorBondLengthM({
    designLoadKN: 300,
    boreholeDiameterMm: 150,
    ultimateBondStressKPa: 2000,
    bondSafetyFactor: 2.5,
    groundType: 'rock',
  });
  assert.equal(lbMin, 3.0);

  // High load in weathered sandstone: 1000 * 2.5 / (pi * 0.15 * 800) = 6.631 m
  const lbCalc = computeRequiredAnchorBondLengthM({
    designLoadKN: 1000,
    boreholeDiameterMm: 150,
    ultimateBondStressKPa: 800,
    bondSafetyFactor: 2.5,
    groundType: 'rock',
  });
  assert.ok(Math.abs(lbCalc - 2500 / (Math.PI * 0.15 * 800)) < 1e-9);
});

test('Post-tensioned rock tieback sizes Grade 270 strands & PTI proof-test elongation window', () => {
  // 900 kN rock tieback at 20 deg inclination, 150 mm hole, tau_ult = 1200 kPa, L_f = 8 m
  const res = analyzePrestressedRockAnchor({
    groundType: 'rock',
    designLoadKN: 900,
    inclinationDeg: 20,
    boreholeDiameterMm: 150,
    ultimateBondStressKPa: 1200,
    freeStressingLengthM: 8.0,
    bondSafetyFactor: 2.5,
  });

  // 15.2 mm Gr 270 strand: 0.60 * 260.7 = 156.42 kN/strand -> ceil(900 / 156.42) = 6 strands
  assert.equal(res.strandCount, 6);
  assert.equal(res.passesPtiCriteria, true);
  assert.ok(res.designGutsRatio <= 0.6);
  assert.ok(res.proofTestGutsRatio <= 0.8);
  // Bond length = 900*2.5 / (pi*0.15*1200) = 3.979 m -> total length ~ 11.98 m
  assert.ok(Math.abs(res.bondLengthM - 3.97887) < 0.005);
  assert.ok(res.minAcceptableElongationMm > 35 && res.minAcceptableElongationMm < res.maxAcceptableElongationMm);
  // Horizontal & vertical force vector identity: T_H^2 + T_V^2 = P^2
  assert.ok(
    Math.abs(
      Math.hypot(res.horizontalTiebackForceKN, res.verticalDownwardForceKN) - 900,
    ) < 1e-9,
  );
});
