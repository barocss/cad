import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeRectangularRoomModes,
  analyzeRoomAcoustics,
} from '../dist/index.js';

test('Rectangular room axial/tangential/oblique eigenmodes and Sabine vs Eyring RT60', () => {
  // 10 m x 8 m x 4 m lecture hall: V = 320 m^3, S = 2*(80 + 40 + 32) = 304 m^2
  const modes = computeRectangularRoomModes([10, 8, 4], 2, 343.2);
  // Lowest mode is (1,0,0) axial along longest 10 m axis: f = 343.2 / (2 * 10) = 17.16 Hz
  assert.equal(modes[0].kind, 'axial');
  assert.equal(modes[0].nx, 1);
  assert.ok(Math.abs(modes[0].frequencyHz - 17.16) < 1e-6);

  const room = analyzeRoomAcoustics({
    dimensionsM: [10, 8, 4],
    surfaces: [
      { label: 'Floor (carpet)', areaM2: 80, absorptionCoeff: 0.30, axis: 'z' },
      { label: 'Ceiling (acoustic tile)', areaM2: 80, absorptionCoeff: 0.70, axis: 'z' },
      { label: 'Side Walls (gypsum)', areaM2: 80, absorptionCoeff: 0.10, axis: 'y' },
      { label: 'End Walls (gypsum)', areaM2: 64, absorptionCoeff: 0.12, axis: 'x' },
    ],
    sourcePowerLevelDB: 90,
    sourceDirectivityQ: 2.0,
    listenerDistanceM: 4.0,
    targetRt60S: 0.45,
  });

  assert.equal(room.volumeM3, 320);
  assert.equal(room.totalSurfaceAreaM2, 304);
  // Total Sabins = 80*0.3 + 80*0.7 + 80*0.1 + 64*0.12 = 24 + 56 + 8 + 7.68 = 95.68 m^2
  assert.ok(Math.abs(room.totalAbsorptionSabinsM2 - 95.68) < 1e-6);
  // Eyring RT60 is strictly shorter than Sabine RT60 since -ln(1 - alpha) > alpha
  assert.ok(room.eyringRt60S < room.sabineRt60S);
  assert.ok(room.sabineRt60S > 0.50 && room.sabineRt60S < 0.58);
  // Non-uniform absorption (highly absorptive floor/ceiling vs hard walls) -> Fitzroy RT60 > Eyring RT60!
  assert.ok(room.fitzroyRt60S !== null && room.fitzroyRt60S > room.eyringRt60S);

  // At critical distance r = Dc, direct SPL equals reverberant SPL
  const atDc = analyzeRoomAcoustics({
    dimensionsM: [10, 8, 4],
    surfaces: [{ areaM2: 304, absorptionCoeff: 0.3147368 }],
    sourcePowerLevelDB: 90,
    sourceDirectivityQ: 2.0,
    listenerDistanceM: room.criticalDistanceM,
  });
  assert.ok(Math.abs(atDc.directSplDB - atDc.reverberantSplDB) < 0.05);
  assert.ok(Math.abs(atDc.totalSplDB - (atDc.directSplDB + 10 * Math.log10(2))) < 0.05);

  // Achieving tighter target RT60 = 0.45 s requires positive added Sabins
  assert.ok(room.addedSabinsForTargetRt60M2 !== null && room.addedSabinsForTargetRt60M2 > 15);
});
