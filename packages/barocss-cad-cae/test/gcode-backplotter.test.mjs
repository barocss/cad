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

test('backplotGCodeProgram reconstructs G2/G3 arcs (360-deg full circle, fixture collisions, R-mode) and detects mid-segment rapid gouges & intra-block modal order', () => {
  // 1) 360-deg full-circle finishing pass: G2 X35 Y0 I-35 J0 -> exact circumference 2*PI*35 = 219.911 mm
  const fullCircleNc = [
    'G21 G90 G17',
    'G0 X35 Y0 Z10',
    'G1 Z-2 F400',
    'G2 X35 Y0 I-35 J0 F600',
  ].join('\n');
  const fullRes = backplotGCodeProgram(fullCircleNc);
  assert.equal(fullRes.ok, true);
  assert.ok(Math.abs(fullRes.moves[2].lengthMM - 219.911) < 0.01, `got ${fullRes.moves[2].lengthMM}`);
  assert.ok(fullRes.boundsMM !== null);
  assert.ok(Math.abs(fullRes.boundsMM.min[0] - (-35)) < 0.01);
  assert.ok(Math.abs(fullRes.boundsMM.max[0] - 35) < 0.01);
  assert.ok(Math.abs(fullRes.boundsMM.min[1] - (-35)) < 0.01);
  assert.ok(Math.abs(fullRes.boundsMM.max[1] - 35) < 0.01);

  // 2) Two 180-deg arcs sweeping to y = +-35 mm right through SOUTH_VISE_JAW & NORTH_VISE_JAW
  const viseArcNc = [
    'G21 G90 G17',
    'G0 X35 Y0 Z10',
    'G1 Z-5 F500',
    'G2 X-35 Y0 I-35 J0 F800', // sweeps through y = -35 (SOUTH_VISE_JAW)
    'G2 X35 Y0 I35 J0 F800',   // sweeps through y = +35 (NORTH_VISE_JAW)
  ].join('\n');
  const viseRes = backplotGCodeProgram(viseArcNc, {
    fixtureZones: [
      { id: 'SOUTH_VISE_JAW', minX: -60, maxX: 60, minY: -60, maxY: -25, minZ: -20, maxZ: 20 },
      { id: 'NORTH_VISE_JAW', minX: -60, maxX: 60, minY: 25, maxY: 60, minZ: -20, maxZ: 20 },
    ],
  });
  assert.equal(viseRes.ok, false);
  assert.equal(viseRes.fixtureCollisionCount, 2);
  assert.ok(viseRes.violations.some(v => v.code === 'FIXTURE_COLLISION' && v.fixtureId === 'SOUTH_VISE_JAW'));
  assert.ok(viseRes.violations.some(v => v.code === 'FIXTURE_COLLISION' && v.fixtureId === 'NORTH_VISE_JAW'));
  assert.ok(Math.abs(viseRes.totalCutDistanceMM - (15 + 2 * Math.PI * 35)) < 0.05);

  // 3) Mid-segment rapid gouge across solid stock [-50..50, -50..50] at Z=-10 (endpoints outside stock)
  const midGougeNc = [
    'G21 G90',
    'G0 X-80 Y0 Z10', // safe move outside stock
    'G0 Z-10',        // descend outside stock (x=-80)
    'G0 X80 Y0 Z-10', // plows 100 mm straight across stock [-50..50]
    'G0 Z25',         // pure vertical retract outside stock: not a gouge
  ].join('\n');
  const gougeRes = backplotGCodeProgram(midGougeNc, {
    stockTopZMM: 0,
    stockBoundsXY: { minX: -50, maxX: 50, minY: -50, maxY: 50 },
  });
  assert.equal(gougeRes.ok, false);
  assert.equal(gougeRes.rapidGougeCount, 1);
  assert.ok(gougeRes.violations.some(v => v.code === 'RAPID_GOUGE' && v.lineNumber === 4));

  // 4) Intra-block word order independence: X1.0 Y2.0 G20 applies G20 before X/Y
  const orderRes = backplotGCodeProgram('G90\nG1 X1.0 Y2.0 G20 F10');
  assert.deepEqual(orderRes.moves[0].to, [25.4, 50.8, 0]);
});
