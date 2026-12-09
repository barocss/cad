import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeCentrifugalPumpSystem,
  scalePumpAffinity,
  solvePumpOperatingPoint,
} from '../dist/index.js';

test('Wave 20 Item 1 (#2376) — Centrifugal Pump TDH, NPSH Cavitation & Affinity Laws', async (t) => {
  await t.test('computes Darcy-Weisbach TDH, flooded vs lift NPSHa cavitation safety, power, and specific speed', () => {
    const flooded = analyzeCentrifugalPumpSystem({
      flowRateM3s: 0.05, // 50 L/s = 180 m^3/h
      speedRpm: 1450,
      suctionElevationM: 2.0, // flooded suction +2 m
      dischargeElevationM: 22.0, // static head = 20 m
      suctionPipe: { lengthM: 6, diameterM: 0.2, minorLossK: 1.5 },
      dischargePipe: { lengthM: 80, diameterM: 0.15, minorLossK: 4.5 },
      npshRequiredM: 3.5,
      pumpEfficiency: 0.8,
      motorEfficiency: 0.94,
    });

    assert.equal(flooded.staticHeadM, 20);
    assert.ok(flooded.suctionLoss.reynoldsNumber > 2e5);
    assert.ok(flooded.dischargeLoss.totalHeadLossM > 2 && flooded.dischargeLoss.totalHeadLossM < 8);
    assert.ok(flooded.totalDynamicHeadM > 22 && flooded.totalDynamicHeadM < 30);
    // Atmospheric water head ~10.11 m + 2 m flooded - suction loss (~0.3 m) => ~11.8 m
    assert.ok(flooded.npshAvailableM > 11 && flooded.npshAvailableM < 12.5);
    assert.equal(flooded.cavitationSafe, true);
    assert.ok(flooded.hydraulicPowerKw > 10 && flooded.hydraulicPowerKw < 16);
    assert.ok(Math.abs(flooded.shaftPowerKw - flooded.hydraulicPowerKw / 0.8) < 1e-9);
    assert.equal(flooded.impellerClass, 'radial-vane');

    // Higher flow / lower head pump classifies as axial-flow
    const axial = analyzeCentrifugalPumpSystem({
      flowRateM3s: 0.4,
      speedRpm: 1450,
      suctionElevationM: 2.0,
      dischargeElevationM: 9.0,
      suctionPipe: { lengthM: 4, diameterM: 0.5, minorLossK: 0.5 },
      dischargePipe: { lengthM: 12, diameterM: 0.5, minorLossK: 1.0 },
    });
    assert.equal(axial.impellerClass, 'axial-flow');

    // Hot water (vapor pressure 70 kPa) with suction lift (-4 m) triggers cavitation
    const cavitating = analyzeCentrifugalPumpSystem({
      flowRateM3s: 0.05,
      speedRpm: 1450,
      suctionElevationM: -4.0,
      dischargeElevationM: 22.0,
      suctionPipe: { lengthM: 10, diameterM: 0.15, minorLossK: 3.0 },
      dischargePipe: { lengthM: 50, diameterM: 0.15, minorLossK: 3.0 },
      vaporPressurePa: 70000,
      npshRequiredM: 3.5,
    });
    assert.equal(cavitating.cavitationSafe, false);
    assert.ok(cavitating.npshAvailableM < cavitating.npshRequiredM);
  });

  await t.test('applies affinity laws and solves single, parallel, and series operating points', () => {
    const scaled = scalePumpAffinity({
      flowRateM3s: 0.04,
      headM: 30,
      shaftPowerKw: 15,
      npshRequiredM: 3.0,
      speed1Rpm: 1450,
      speed2Rpm: 1740, // 1.2x speed
      diameter1Mm: 250,
      diameter2Mm: 225, // 0.9x trim
    });
    const k = 1.2 * 0.9;
    assert.ok(Math.abs(scaled.scaledFlowRateM3s - 0.04 * k) < 1e-12);
    assert.ok(Math.abs(scaled.scaledHeadM - 30 * k * k) < 1e-12);
    assert.ok(Math.abs(scaled.scaledShaftPowerKw - 15 * k * k * k) < 1e-12);
    assert.ok(Math.abs(scaled.scaledNpshRequiredM - 3.0 * 1.44) < 1e-12);
    assert.equal(scaled.trimWarning, false);

    const single = solvePumpOperatingPoint({
      shutoffHeadM: 40,
      quadCoeff: 2000,
      systemStaticHeadM: 12,
      systemResistanceCoeff: 1500,
    });
    assert.equal(single.feasible, true);
    // (1500 + 2000)*Q^2 = 28 => Q = sqrt(28/3500) = sqrt(0.008) = 0.0894427
    assert.ok(Math.abs(single.totalFlowRateM3s - Math.sqrt(28 / 3500)) < 1e-12);

    const parallel2 = solvePumpOperatingPoint({
      shutoffHeadM: 40,
      quadCoeff: 2000,
      systemStaticHeadM: 12,
      systemResistanceCoeff: 1500,
      parallelCount: 2,
    });
    assert.ok(parallel2.totalFlowRateM3s > single.totalFlowRateM3s);
    assert.ok(parallel2.totalFlowRateM3s < 2 * single.totalFlowRateM3s);

    const series2 = solvePumpOperatingPoint({
      shutoffHeadM: 40,
      quadCoeff: 2000,
      systemStaticHeadM: 12,
      systemResistanceCoeff: 1500,
      seriesCount: 2,
    });
    assert.ok(series2.operatingHeadM > single.operatingHeadM);
  });
});
