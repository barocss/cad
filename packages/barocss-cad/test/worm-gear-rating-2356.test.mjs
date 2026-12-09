import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  computeAgma6034WormFriction,
  analyzeWormGearDrive,
} from '../dist/index.js';

describe('Wave 17 Item 4 (#2356) — AGMA 6034 Worm Gear Power Rating, Self-Locking & Thermal Balance', () => {
  it('computes exact worm geometry, AGMA 6034 friction, efficiency, 3-axis forces, and wear rating', () => {
    // 2-start industrial worm reducer: mx = 4 mm, z1 = 2, z2 = 40 (ratio 20:1), d1 = 44 mm, 3 kW @ 1450 RPM
    const res = analyzeWormGearDrive({
      axialModuleMM: 4,
      wormStarts: 2,
      wheelTeeth: 40,
      wormPitchDiameterMM: 44,
      normalPressureAngleDeg: 20,
      inputPowerKW: 3.0,
      wormSpeedRPM: 1450,
      bronzeMaterial: 'chill-cast-bronze',
      hasCoolingFan: true,
    });
    assert.equal(res.gearRatio, 20);
    assert.equal(res.wheelPitchDiameterMM, 160);
    assert.equal(res.centerDistanceMM, 102);
    const expectedLeadDeg = (Math.atan((4 * 2) / 44) * 180) / Math.PI; // ~10.30 deg
    assert.ok(Math.abs(res.leadAngleDeg - expectedLeadDeg) < 1e-9);
    assert.ok(res.runningFrictionCoeff > 0.015 && res.runningFrictionCoeff < 0.06);
    assert.ok(res.forwardEfficiency > 0.72 && res.forwardEfficiency < 0.90);
    assert.ok(Math.abs(res.outputPowerKW - 3.0 * res.forwardEfficiency) < 1e-12);
    // Friction power loss + output power === input power
    assert.ok(Math.abs(res.outputPowerKW * 1000 + res.frictionHeatLossW - 3000) < 1e-6);
    // Mesh force consistency: T2 = Wt2 * d2 / 2000
    assert.ok(Math.abs(res.outputWheelTorqueNm - (res.wheelTangentialForceN * 160) / 2000) < 1e-9);
    assert.ok(res.separatingRadialForceN > 0);
    assert.ok(res.allowableWearLoadN > 0 && res.wearSafetyFactor > 0.8);
    assert.ok(res.steadyOilTempC > 25);

    // Higher sliding velocity reduces AGMA 6034 friction monotonically
    assert.ok(computeAgma6034WormFriction(0.2) > computeAgma6034WormFriction(5.0));
  });

  it('distinguishes single-start self-locking high-ratio worms from multi-start back-drivable high-efficiency worms and fan cooling', () => {
    // 1. Single-start low lead angle (tan(lambda) = 3 / 50 = 0.06 -> lambda = 3.43 deg) -> statically & dynamically self-locking!
    const singleStart = analyzeWormGearDrive({
      axialModuleMM: 3,
      wormStarts: 1,
      wheelTeeth: 50,
      wormPitchDiameterMM: 50,
      inputPowerKW: 1.5,
      wormSpeedRPM: 1000,
      frictionCoeffOverride: 0.08,
    });
    assert.equal(singleStart.isStaticallySelfLocking, true);
    assert.equal(singleStart.isDynamicallySelfLocking, true);
    assert.equal(singleStart.reverseEfficiency, 0);

    // 2. 4-start high lead angle (tan(lambda) = 12 / 40 = 0.30 -> lambda = 16.7 deg) -> NOT self-locking, high efficiency!
    const multiStart = analyzeWormGearDrive({
      axialModuleMM: 3,
      wormStarts: 4,
      wheelTeeth: 50,
      wormPitchDiameterMM: 40,
      inputPowerKW: 1.5,
      wormSpeedRPM: 1000,
      frictionCoeffOverride: 0.05,
    });
    assert.equal(multiStart.isStaticallySelfLocking, false);
    assert.equal(multiStart.isDynamicallySelfLocking, false);
    assert.ok(multiStart.forwardEfficiency > singleStart.forwardEfficiency + 0.3);
    assert.ok(multiStart.reverseEfficiency > 0.7);

    // 3. Integral cooling fan halves oil temperature rise above ambient
    const noFan = analyzeWormGearDrive({
      axialModuleMM: 4,
      wormStarts: 2,
      wheelTeeth: 40,
      wormPitchDiameterMM: 44,
      inputPowerKW: 4.0,
      wormSpeedRPM: 1450,
      ambientTempC: 25,
      hasCoolingFan: false,
    });
    const withFan = analyzeWormGearDrive({
      axialModuleMM: 4,
      wormStarts: 2,
      wheelTeeth: 40,
      wormPitchDiameterMM: 44,
      inputPowerKW: 4.0,
      wormSpeedRPM: 1450,
      ambientTempC: 25,
      hasCoolingFan: true,
    });
    assert.ok(Math.abs((noFan.steadyOilTempC - 25) / (withFan.steadyOilTempC - 25) - 2.0) < 1e-9);
  });
});
