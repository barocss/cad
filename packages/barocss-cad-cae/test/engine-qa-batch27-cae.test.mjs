import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzePressureVessel,
  emitGCode,
  generateDrillToolpath,
  generatePocketToolpath2D,
  generateProfileToolpath2D,
} from '../src/index.ts';

test('#4501: validateCamCommon rejects safeZMM <= topZMM and retractZMM <= topZMM', () => {
  const tool = { kind: 'flat-endmill', diameterMM: 6, fluteLengthMM: 20 };
  const badParams = { safeZMM: 0, retractZMM: 0, feedRateMMPerMin: 500, stepdownMM: 2, spindleRpm: 8000 };
  assert.throws(
    () => generateProfileToolpath2D(tool, badParams, { contour: [[0, 0], [40, 0], [40, 40], [0, 40]], side: 'outside', topZMM: 0, bottomZMM: -4 }),
    RangeError,
  );
  assert.throws(
    () => generatePocketToolpath2D(tool, badParams, { boundary: [[0, 0], [40, 0], [40, 40], [0, 40]], topZMM: 0, bottomZMM: -4 }),
    RangeError,
  );
  assert.throws(
    () => generateDrillToolpath(tool, { safeZMM: 0, retractZMM: 0, feedRateMMPerMin: 200, spindleRpm: 3000, stepdownMM: 5 }, { holes: [[10, 10]], topZMM: 0, bottomZMM: -10, peckDepthMM: 5 }),
    RangeError,
  );
});

test('#4498: generateProfileToolpath2D produces non-empty outside profile moves on acute 15 deg triangles', () => {
  const tool = { kind: 'flat-endmill', diameterMM: 10, flutes: 4, fluteLengthMM: 25 };
  const params = { spindleRpm: 10000, feedRateMMPerMin: 800, safeZMM: 10, stepdownMM: 5, stepoverRatio: 0.4 };
  const acuteTri = [[0, 0], [100, 0], [100, 26.8]];
  const tp = generateProfileToolpath2D(tool, params, {
    contour: acuteTri,
    topZMM: 0,
    bottomZMM: -5,
    side: 'outside',
  });
  assert.ok(tp.moves.length >= 8, `expected non-empty acute outside moves, got ${tp.moves.length}`);
});

test('#4497: emitGCode rejects non-finite move coordinates / spindle / feed and sanitizes comment injection', () => {
  const baseTool = { number: 1, kind: 'flat-endmill', diameterMM: 6, fluteLengthMM: 20 };
  const baseParams = { safeZMM: 10, feedRateMMPerMin: 500, plungeRateMMPerMin: 200, spindleRpm: 12000, stepoverRatio: 0.5, stepdownMM: 2 };

  assert.throws(() => emitGCode([{
    operation: 'profile-2d', tool: baseTool, params: baseParams,
    moves: [
      { kind: 'rapid', x: 0, y: 0, z: 10 },
      { kind: 'cut', x: Number.NaN, y: 20, z: -2 },
    ],
  }]), RangeError);

  assert.throws(() => emitGCode([{
    operation: 'profile-2d', tool: baseTool, params: baseParams,
    moves: [
      { kind: 'rapid', x: 0, y: 0, z: 10 },
      { kind: 'cut', x: 30, y: Number.POSITIVE_INFINITY, z: -2 },
    ],
  }]), RangeError);

  assert.throws(() => emitGCode([{
    operation: 'profile-2d', tool: baseTool, params: { ...baseParams, spindleRpm: Number.NaN },
    moves: [{ kind: 'rapid', x: 0, y: 0, z: 10 }, { kind: 'cut', x: 10, y: 10, z: -2 }],
  }]), RangeError);

  assert.throws(() => emitGCode([{
    operation: 'profile-2d', tool: baseTool, params: { ...baseParams, feedRateMMPerMin: Number.NaN },
    moves: [{ kind: 'rapid', x: 0, y: 0, z: 10 }, { kind: 'cut', x: 10, y: 10, z: -2 }],
  }]), RangeError);

  const gcode = emitGCode([{
    operation: 'profile)\nG0 Z-50 (INJECTED',
    tool: baseTool,
    params: baseParams,
    moves: [{ kind: 'rapid', x: 0, y: 0, z: 10 }, { kind: 'cut', x: 10, y: 0, z: -2 }],
  }], { programName: 'TEST)\nM05\nG0 Z-100\n(SAFE' });

  for (const line of gcode.split('\n')) {
    assert.ok(!/^G0\s+Z-(?:50|100)/.test(line.trim()), `injected G0 command escaped comment: ${line}`);
    assert.ok(!/^M05\b/.test(line.trim()), `injected M05 command escaped comment: ${line}`);
  }
});

test('#4506: analyzePressureVessel accounts for externalPressureMPa in required thickness, margin, and passesAsmeCode', () => {
  const cylFail = analyzePressureVessel({
    geometry: 'cylindrical-shell',
    insideDiameterMM: 100,
    wallThicknessMM: 25,
    internalPressureMPa: 0,
    externalPressureMPa: 200,
    allowableStressMPa: 138,
    yieldStrengthMPa: 250,
  });
  assert.ok(cylFail.lameYieldSafetyFactor < 0.5);
  assert.ok(cylFail.asmeRequiredThicknessMM > 25);
  assert.ok(cylFail.asmeMarginFactor < 1);
  assert.equal(cylFail.passesAsmeCode, false);

  const sphFail = analyzePressureVessel({
    geometry: 'spherical-shell',
    insideDiameterMM: 100,
    wallThicknessMM: 25,
    internalPressureMPa: 0,
    externalPressureMPa: 200,
    allowableStressMPa: 138,
    yieldStrengthMPa: 250,
  });
  assert.ok(sphFail.lameYieldSafetyFactor < 0.7);
  assert.ok(sphFail.asmeRequiredThicknessMM > 25);
  assert.equal(sphFail.passesAsmeCode, false);

  const cylPass = analyzePressureVessel({
    geometry: 'cylindrical-shell',
    insideDiameterMM: 100,
    wallThicknessMM: 40,
    internalPressureMPa: 0,
    externalPressureMPa: 50,
    allowableStressMPa: 138,
    yieldStrengthMPa: 250,
  });
  assert.ok(Number.isFinite(cylPass.asmeRequiredThicknessMM) && cylPass.asmeRequiredThicknessMM < 40);
  assert.ok(cylPass.asmeMarginFactor > 1);
  assert.equal(cylPass.passesAsmeCode, true);
});
