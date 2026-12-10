import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeMaekawaInsertionLossDb,
  analyzeAcousticBarrierMaekawa,
} from '../dist/index.js';

test('Maekawa / Kurze-Anderson diffraction curve hits exact grazing 5 dB and high-Fresnel asymptotes', () => {
  // Exact grazing incidence (N = 0): IL = 5.0 dB
  assert.ok(Math.abs(computeMaekawaInsertionLossDb(0) - 5.0) < 1e-9);
  // Deep illuminated zone (N <= -0.2): IL = 0 dB
  assert.equal(computeMaekawaInsertionLossDb(-0.25), 0);
  // Textbook N = 1.0: sqrt(2*pi) = 2.5066, tanh(2.5066) = 0.9868 -> 5 + 20*log10(2.540) = 13.10 dB
  const ilN1 = computeMaekawaInsertionLossDb(1.0);
  assert.ok(Math.abs(ilN1 - 13.1) < 0.15);
  // ISO 9613-2 single-edge cap at 20 dB for large Fresnel numbers
  assert.equal(computeMaekawaInsertionLossDb(50, 20), 20);
});

test('Highway acoustic barrier provides stronger high-frequency diffraction loss and overall dBA reduction', () => {
  // Highway source at z_s=0.5 m, 4.5 m tall noise wall 10 m from road, receiver 30 m behind wall at z_r=1.5 m
  const tallWall = analyzeAcousticBarrierMaekawa({
    sourceToBarrierM: 10,
    barrierToReceiverM: 30,
    sourceHeightM: 0.5,
    barrierHeightM: 4.5,
    receiverHeightM: 1.5,
    uniformBandPowerDb: 100,
  });

  assert.equal(tallWall.inShadowZone, true);
  assert.ok(tallWall.pathLengthDifferenceM > 0.8 && tallWall.pathLengthDifferenceM < 1.2);
  assert.equal(tallWall.bands.length, 8);
  // Higher frequencies diffract less -> greater insertion loss at 4000 Hz than at 125 Hz
  const il125 = tallWall.bands.find((b) => b.frequencyHz === 125).insertionLossDb;
  const il4000 = tallWall.bands.find((b) => b.frequencyHz === 4000).insertionLossDb;
  assert.ok(il4000 > il125 + 5);
  // Overall broadband A-weighted insertion loss for a 4.5 m highway wall is ~14-20 dBA (capped at 20 dB)
  assert.ok(tallWall.overallInsertionLossDba > 14 && tallWall.overallInsertionLossDba <= 20);
  assert.ok(tallWall.overallBarrieredDba < tallWall.overallUnbarrieredDba);

  // Low wall (0.5 m) below line of sight gives negligible attenuation
  const lowWall = analyzeAcousticBarrierMaekawa({
    sourceToBarrierM: 10,
    barrierToReceiverM: 30,
    sourceHeightM: 0.5,
    barrierHeightM: 0.5,
    receiverHeightM: 1.5,
    uniformBandPowerDb: 100,
  });
  assert.equal(lowWall.inShadowZone, false);
  assert.ok(lowWall.overallInsertionLossDba < 4);
});
