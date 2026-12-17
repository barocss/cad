import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GCODE_BACKPLOTTER_SCHEMA,
  backplotGCodeProgram,
} from '../src/cam/gcode-backplotter.ts';

test('backplotGCodeProgram parses G21/G90/G20/G91 modal motion and bounds', () => {
  const nc = [
    '% (SAMPLE)',
    'G21 G90',
    'T1 M6',
    'S10000 M3',
    'G0 X0 Y0 Z10',
    'G1 Z-2 F600',
    'X20 Y0',
    'G20 G91',
    'G1 X1 F20', // +25.4 mm
    'M30',
  ].join('\n');

  const res = backplotGCodeProgram(nc, { stockTopZMM: 0 });
  assert.equal(res.schema, GCODE_BACKPLOTTER_SCHEMA);
  assert.equal(res.ok, true);
  assert.equal(res.moveCount, 4);
  assert.equal(res.rapidGougeCount, 0);
  assert.equal(res.fixtureCollisionCount, 0);
  assert.deepEqual(res.moves[3].to, [45.4, 0, -2]);
  assert.ok(res.totalCutDistanceMM > 50);
  assert.ok(res.estimatedCycleTimeSec > 0);
});

test('backplotGCodeProgram flags rapid gouge and holder-vs-fixture collision', () => {
  const nc = [
    'G21 G90',
    'G0 X10 Y10 Z10',
    'G0 Z-3', // rapid gouge below stockTopZ=0
    'G1 X50 Y10 Z-3 F800', // passes through fixture clamp
  ].join('\n');

  const res = backplotGCodeProgram(nc, {
    stockTopZMM: 0,
    stockBoundsXY: { minX: 0, maxX: 100, minY: 0, maxY: 100 },
    holderRadiusMM: 2,
    fixtureZones: [{ id: 'clamp-1', minX: 30, maxX: 40, minY: 5, maxY: 15, minZ: -5, maxZ: 20 }],
  });

  assert.equal(res.ok, false);
  assert.equal(res.rapidGougeCount, 1);
  assert.equal(res.fixtureCollisionCount, 1);
  assert.ok(res.violations.some(v => v.code === 'RAPID_GOUGE' && v.lineNumber === 3));
  assert.ok(res.violations.some(v => v.code === 'FIXTURE_COLLISION' && v.fixtureId === 'clamp-1'));
});

test('backplotGCodeProgram handles comments and empty programs cleanly', () => {
  const res = backplotGCodeProgram('(empty)\n; comment\n%');
  assert.equal(res.ok, true);
  assert.equal(res.moveCount, 0);
  assert.equal(res.boundsMM, null);
});
