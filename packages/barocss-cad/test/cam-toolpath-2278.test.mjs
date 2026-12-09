import test from 'node:test';
import assert from 'node:assert/strict';

import {
  generateMillingToolpath,
  exportToolpathGcode,
} from '../dist/index.js';

test('2.5D CAM Island Pocket Toolpath & ISO-6983 G-Code: gouge-free island avoidance, 3 Z-levels, cycle time & valid Fanuc/GRBL G-code', () => {
  const pocket = [[0, 0], [60, 0], [60, 40], [0, 40]];
  const island = [[23, 15], [37, 15], [37, 25], [23, 25]];

  const report = generateMillingToolpath({
    kind: 'pocket',
    name: 'housing_cavity',
    boundary: pocket,
    islands: [island],
    tool: { toolNumber: 2, diameterMM: 6, spindleRpm: 14000, feedRateMMPerMin: 900, plungeFeedMMPerMin: 300 },
    topZMM: 0,
    bottomZMM: -6,
    safeZMM: 5,
    stepdownMM: 2,
    stepoverMM: 2.5,
    helicalEntry: true,
  });

  assert.equal(report.gougeFree, true, 'pocket toolpath must not gouge outer walls or central island');
  assert.deepEqual(report.zLevels, [-2, -4, -6]);
  assert.ok(report.cuttingDistanceMM > 1000, `expected substantial cutting distance, got ${report.cuttingDistanceMM}`);
  assert.ok(report.estimatedCycleTimeSec > 60 && report.estimatedCycleTimeSec < 600);
  // Final move must return to safe Z
  assert.equal(report.moves[report.moves.length - 1].to[2], 5);

  const gcode = exportToolpathGcode(report, { programNumber: 2042 });
  assert.ok(gcode.startsWith('%\nO2042 (HOUSING_CAVITY)'));
  assert.ok(gcode.includes('G90 G21 G17'));
  assert.ok(gcode.includes('T2 M6'));
  assert.ok(gcode.includes('S14000 M3'));
  assert.ok(gcode.includes('Z-6.000'));
  assert.ok(gcode.includes('M5\nM30\n%'));
});

test('2.5D CAM Outside Contour & Peck Drill Cycle: exact tool-radius offset and peck depths', () => {
  // 1. Outside contour around 40 x 30 rectangle with Ø6 end mill (R=3) => offset box [-3, 43] x [-3, 33]
  const contour = generateMillingToolpath({
    kind: 'contour-outside',
    boundary: [[0, 0], [40, 0], [40, 30], [0, 30]],
    tool: { diameterMM: 6, feedRateMMPerMin: 600 },
    topZMM: 0,
    bottomZMM: -4,
    stepdownMM: 2,
  });
  assert.deepEqual(contour.zLevels, [-2, -4]);
  const cuts = contour.moves.filter((m) => m.kind === 'cut');
  assert.equal(cuts.length, 8); // 4 sides * 2 Z-levels
  const xs = cuts.map((m) => m.to[0]);
  const ys = cuts.map((m) => m.to[1]);
  assert.ok(Math.abs(Math.min(...xs) - -3) < 1e-6);
  assert.ok(Math.abs(Math.max(...xs) - 43) < 1e-6);
  assert.ok(Math.abs(Math.min(...ys) - -3) < 1e-6);
  assert.ok(Math.abs(Math.max(...ys) - 33) < 1e-6);

  // 2. Peck drill cycle on 4 holes to -12 mm in 4 mm pecks => 12 plunge moves total!
  const drill = generateMillingToolpath({
    kind: 'drill',
    drillCenters: [[10, 10], [50, 10], [50, 30], [10, 30]],
    tool: { diameterMM: 5, plungeFeedMMPerMin: 200 },
    topZMM: 0,
    bottomZMM: -12,
    peckDepthMM: 4,
  });
  const plunges = drill.moves.filter((m) => m.kind === 'plunge');
  assert.equal(plunges.length, 12);
  assert.ok(plunges.some((p) => Math.abs(p.to[2] - -12) < 1e-6));
});
