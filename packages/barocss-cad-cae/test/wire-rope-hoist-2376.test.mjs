import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeWireRopeHoist,
  analyzeHoistDrumCapacity,
} from '../src/index.ts';

test('Wave 20 Item 2 (#2376) — ISO 4308 Wire-Rope Hoist, Sheave Bending & Drum Fleet Angle', async (t) => {
  await t.test('evaluates 4-part reeved 6x19 crane hoist, bending load, ISO 4308 M5 compliance, and drum power', () => {
    const res = analyzeWireRopeHoist({
      ropeDiameterMm: 16,
      construction: '6x19',
      loadMassKg: 5000,
      partsOfLine: 4,
      sheaveEfficiency: 0.985,
      liftAccelerationMs2: 0.5,
      sheavePitchDiameterMm: 400, // D/d = 25 >= 20 (M5)
      drumPitchDiameterMm: 360, // D/d = 22.5 >= 18 (M5)
      dutyGroup: 'M5',
      hookSpeedMs: 0.2,
    });

    assert.ok(res.reevingEfficiency > 0.97 && res.reevingEfficiency < 0.99);
    // 5000 * 10.30665 / (4 * 0.9778) ~= 13,175 N
    assert.ok(res.leadLineTensionN > 12500 && res.leadLineTensionN < 14000);
    // Bending load on 360 mm drum: 83000 * (16/15) * (0.4*256) / 360 ~= 25,183 N
    assert.ok(res.equivalentBendingLoadN > 23000 && res.equivalentBendingLoadN < 27000);
    assert.ok(res.staticSafetyFactor > 10);
    assert.equal(res.sheaveRatioPass, true);
    assert.equal(res.drumRatioPass, true);
    assert.equal(res.staticSafetyPass, true);
    assert.equal(res.overallPass, true);
    assert.ok(res.hoistPowerKw > 9 && res.hoistPowerKw < 12);

    // Undersized sheave (D/d = 12) fails M6 duty group
    const bad = analyzeWireRopeHoist({
      ropeDiameterMm: 16,
      construction: '6x19',
      loadMassKg: 5000,
      partsOfLine: 4,
      sheavePitchDiameterMm: 192,
      drumPitchDiameterMm: 360,
      dutyGroup: 'M6',
    });
    assert.equal(bad.sheaveRatioPass, false);
    assert.equal(bad.overallPass, false);
  });

  await t.test('evaluates helical grooved drum capacity and ASME/FEM fleet angle compliance', () => {
    const okDrum = analyzeHoistDrumCapacity({
      ropeDiameterMm: 16,
      drumPitchDiameterMm: 400,
      drumFaceWidthMm: 700,
      activeRopeLengthM: 40,
      leadDistanceMm: 6000, // atan(350/6000) = 3.34 deg <= 4.0 deg
      grooved: true,
      maxLayers: 1,
    });
    assert.equal(okDrum.fleetAnglePass, true);
    assert.ok(okDrum.fleetAngleDeg > 3.2 && okDrum.fleetAngleDeg < 3.5);
    assert.equal(okDrum.capacityPass, true);
    assert.equal(okDrum.layersRequired, 1);

    // Smooth drum with short lead distance fails 1.5 deg limit
    const badFleet = analyzeHoistDrumCapacity({
      ropeDiameterMm: 16,
      drumPitchDiameterMm: 400,
      drumFaceWidthMm: 700,
      activeRopeLengthM: 40,
      leadDistanceMm: 4000, // atan(350/4000) = 5.0 deg > 1.5 deg
      grooved: false,
    });
    assert.equal(badFleet.fleetAnglePass, false);
  });

  await t.test('#5207: avoids Layer-1 +d double-count, blocks zero-usable-turn Layer-1 multi-layer spooling, and clamps fatigue SF >= 0', () => {
    // 400 mm pitch diameter, 20 mm rope, groovePitch = 20 * 1.12 = 22.4 mm -> 15 turns/layer, 3 dead + 2 reserve = 10 usable turns
    // Exact Layer-1 capacity = 10 * pi * 400 / 1000 = 12.56637 m (NOT 13.195 m from +d double-count)
    const drum1 = analyzeHoistDrumCapacity({
      ropeDiameterMm: 20,
      drumPitchDiameterMm: 400,
      drumFaceWidthMm: 336.5, // Math.floor(336.5 / 22.4) = 15 turns/layer
      activeRopeLengthM: 12.8,
      leadDistanceMm: 6000,
      groovePitchFactor: 1.12,
      deadTurns: 3,
      reserveTurns: 2,
      maxLayers: 1,
    });
    assert.equal(drum1.turnsPerLayer, 15);
    assert.ok(Math.abs(drum1.maxRopeCapacityM - (10 * Math.PI * 400) / 1000) < 1e-6);
    assert.equal(drum1.capacityPass, false, '12.8 m exceeds exact 12.566 m Layer-1 capacity');

    // Zero-usable-turn Layer 1 (turnsPerLayer = 5 <= dead 3 + reserve 2) cannot spool Layers 2 & 3
    const zeroLayer1 = analyzeHoistDrumCapacity({
      ropeDiameterMm: 20,
      drumPitchDiameterMm: 400,
      drumFaceWidthMm: 112, // 112 / 22.4 = 5 turns/layer
      activeRopeLengthM: 10,
      leadDistanceMm: 6000,
      groovePitchFactor: 1.12,
      deadTurns: 3,
      reserveTurns: 2,
      maxLayers: 3,
    });
    assert.equal(zeroLayer1.maxRopeCapacityM, 0);
    assert.equal(zeroLayer1.capacityPass, false);

    // Tight sheave where equivalentBendingLoadN > fBreak clamps fatigueAdjustedSafetyFactor at 0
    const tightSheave = analyzeWireRopeHoist({
      ropeDiameterMm: 20,
      construction: '6x19',
      loadMassKg: 1000,
      sheavePitchDiameterMm: 40,
      drumPitchDiameterMm: 400,
    });
    assert.ok(tightSheave.equivalentBendingLoadN > tightSheave.minimumBreakingLoadN);
    assert.equal(tightSheave.fatigueAdjustedSafetyFactor, 0);
  });
});
