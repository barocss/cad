import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeWireRopeHoist,
  analyzeHoistDrumCapacity,
} from '../dist/index.js';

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
});
