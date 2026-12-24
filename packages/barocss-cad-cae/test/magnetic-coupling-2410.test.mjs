import test from 'node:test';
import assert from 'node:assert/strict';

import { analyzeMagneticCoupling } from '../src/index.ts';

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
    assert.ok(hastelloy.eddyCurrentPowerLossW > 300 && hastelloy.eddyCurrentPowerLossW < 900);
    assert.ok(hastelloy.couplingEfficiency > 0.94 && hastelloy.couplingEfficiency < 0.995);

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

  await t.test('matches exact cylindrical thin-shell Joule eddy-current integral without missing factor of 2 (#5282)', () => {
    const res = analyzeMagneticCoupling({
      polePairs: 4,
      airGapMeanRadiusM: 0.05,
      magnetAxialLengthM: 0.08,
      magnetThicknessM: 0.008,
      radialAirGapM: 0.004,
      magnetRemanenceT: 1.22,
      speedRpm: 3000,
      shroudMaterial: 'hastelloy-c276',
      shroudThicknessM: 0.0015,
    });

    const p = 4;
    const rg = 0.05;
    const lm = 0.08;
    const ts = 0.0015;
    const rhoS = 1.25e-6;
    const omega = (2 * Math.PI * 3000) / 60;
    const deltaRad = (res.electricalLoadAngleDeg * Math.PI) / 180;
    const bGapOp = res.alignedPeakGapFluxDensityT * Math.cos(0.5 * deltaRad);
    const arg = (p * lm) / (2 * rg);
    const kEnd = 1 - Math.tanh(arg) / arg;
    const expectedLossW =
      ((Math.PI * Math.pow(rg, 3) * lm * ts * omega * omega * bGapOp * bGapOp) / rhoS) * kEnd;
    const expectedDragNm = expectedLossW / omega;

    assert.ok(
      Math.abs(res.eddyCurrentPowerLossW - expectedLossW) / expectedLossW < 1e-12,
      `expected P_eddy=${expectedLossW.toFixed(6)} W, got ${res.eddyCurrentPowerLossW.toFixed(6)} W`,
    );
    assert.ok(
      Math.abs(res.eddyDragTorqueNm - expectedDragNm) / expectedDragNm < 1e-12,
      `expected T_drag=${expectedDragNm.toFixed(6)} Nm, got ${res.eddyDragTorqueNm.toFixed(6)} Nm`,
    );
  });
});
