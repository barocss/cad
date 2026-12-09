import test from 'node:test';
import assert from 'node:assert/strict';

import { analyzeMagneticCoupling } from '../dist/index.js';

test('Wave 26 Item 1 (#2410) — Concentric Synchronous Magnetic Coupling & Eddy-Current Loss', async (t) => {
  await t.test('computes pull-out torque, load angle, and Hastelloy vs ceramic shroud eddy losses', () => {
    const hastelloy = analyzeMagneticCoupling({
      polePairs: 6,
      airGapMeanRadiusM: 0.05,
      magnetAxialLengthM: 0.06,
      magnetThicknessM: 0.006,
      radialAirGapM: 0.005,
      magnetRemanenceT: 1.2,
      speedRpm: 1800,
      loadTorqueNm: 80,
      shroudMaterial: 'hastelloy-c276',
      shroudThicknessM: 0.0015,
    });

    assert.equal(hastelloy.totalPolesPerRotor, 12);
    assert.ok(hastelloy.pullOutTorqueNm > 140 && hastelloy.pullOutTorqueNm < 220);
    assert.equal(hastelloy.synchronousSlipFree, true);
    assert.ok(hastelloy.torqueSafetyFactor > 1.7);
    assert.ok(hastelloy.mechanicalLagAngleDeg > 3 && hastelloy.mechanicalLagAngleDeg < 8);
    assert.ok(hastelloy.eddyCurrentPowerLossW > 150 && hastelloy.eddyCurrentPowerLossW < 450);
    assert.ok(hastelloy.couplingEfficiency > 0.96 && hastelloy.couplingEfficiency < 0.995);

    // Non-conductive ceramic/PEEK shroud eliminates eddy-current loss completely
    const ceramic = analyzeMagneticCoupling({
      polePairs: 6,
      airGapMeanRadiusM: 0.05,
      magnetAxialLengthM: 0.06,
      magnetThicknessM: 0.006,
      radialAirGapM: 0.005,
      magnetRemanenceT: 1.2,
      speedRpm: 1800,
      loadTorqueNm: 80,
      shroudMaterial: 'ceramic-peek',
    });
    assert.equal(ceramic.eddyCurrentPowerLossW, 0);
    assert.equal(ceramic.couplingEfficiency, 1.0);
  });

  await t.test('detects pole-slip breakaway when load torque exceeds synchronous pull-out torque', () => {
    const slipped = analyzeMagneticCoupling({
      polePairs: 4,
      airGapMeanRadiusM: 0.035,
      magnetAxialLengthM: 0.04,
      magnetThicknessM: 0.004,
      radialAirGapM: 0.006,
      magnetRemanenceT: 1.05,
      speedRpm: 1500,
      loadTorqueNm: 250,
    });
    assert.equal(slipped.synchronousSlipFree, false);
    assert.ok(slipped.torqueSafetyFactor < 1);
  });
});
