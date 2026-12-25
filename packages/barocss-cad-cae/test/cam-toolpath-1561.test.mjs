// #1561: 2.5D / 3-Axis CAM Toolpath, Stock Z-Map Cut Simulation & ISO/GRBL G-Code Post-Processor tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeChipLoadMM,
  computeSurfaceSpeedMPerMin,
  generateProfileToolpath2D,
  generatePocketToolpath2D,
  generateDrillToolpath,
  generateSurfaceLaceToolpath3D,
  simulateCutZMap,
  emitGCode,
  validateCamToolpathClearance,
  validateGCodeRapidClearance,
} from '../src/index.ts';

const rectPoly = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

test('#1561 feeds/speeds helpers and 2.5D outside profile offset with multi-pass Z stepdowns', () => {
  assert.ok(Math.abs(computeChipLoadMM(1200, 12000, 2) - 0.05) < 1e-9);
  assert.ok(Math.abs(computeSurfaceSpeedMPerMin(10, 10000) - Math.PI * 100) < 1e-6);

  const tool = { number: 1, kind: 'flat-endmill', diameterMM: 6, flutes: 3 };
  const params = { spindleRpm: 12000, feedRateMMPerMin: 900, safeZMM: 10, stepdownMM: 2, stockToLeaveMM: 0.5 };
  const tp = generateProfileToolpath2D(tool, params, {
    contour: rectPoly(0, 0, 40, 30),
    topZMM: 0,
    bottomZMM: -5,
    side: 'outside',
  });

  // 3 Z levels: -2, -4, -5
  const zSet = new Set(tp.moves.filter(m => m.kind === 'feed').map(m => m.z));
  assert.deepEqual([...zSet].sort((a, b) => b - a), [-2, -4, -5]);

  // Offset = toolRadius (3) + stockToLeave (0.5) = 3.5 -> X in [-3.5, 43.5], Y in [-3.5, 33.5]
  const feedMoves = tp.moves.filter(m => m.kind === 'feed');
  const minX = Math.min(...feedMoves.map(m => m.x));
  const maxX = Math.max(...feedMoves.map(m => m.x));
  assert.ok(Math.abs(minX - -3.5) < 1e-6);
  assert.ok(Math.abs(maxX - 43.5) < 1e-6);
  assert.ok(tp.stats.cuttingLengthMM > 400);
});

test('#1561 2.5D pocket clearing + Z-map cut simulation removes accurate stock volume', () => {
  const tool = { number: 2, kind: 'flat-endmill', diameterMM: 6, flutes: 2 };
  const params = { spindleRpm: 10000, feedRateMMPerMin: 800, safeZMM: 10, stepdownMM: 2, stepoverRatio: 0.45 };
  // 40 x 30 mm pocket, 4 mm deep -> theoretical removed volume ≈ 40 * 30 * 4 = 4800 mm^3 (minus corner fillets of r=3)
  const tp = generatePocketToolpath2D(tool, params, {
    boundary: rectPoly(10, 10, 50, 40),
    topZMM: 0,
    bottomZMM: -4,
  });

  assert.ok(tp.moves.length > 20);
  const sim = simulateCutZMap(tp, {
    minX: 0,
    minY: 0,
    maxX: 60,
    maxY: 50,
    stockTopZMM: 0,
    stockBottomZMM: -10,
    nx: 60,
    ny: 50,
  });

  assert.ok(Math.abs(sim.maxCutDepthMM - 4) < 1e-6);
  assert.ok(sim.removedVolumeMM3 > 4300 && sim.removedVolumeMM3 <= 4850,
    `expected removed volume ~4700 mm^3 (got ${sim.removedVolumeMM3.toFixed(1)})`);
});

test('#1561 peck drilling orders holes by nearest neighbor and emits peck retracts', () => {
  const tool = { number: 3, kind: 'drill', diameterMM: 5 };
  const params = { spindleRpm: 4000, feedRateMMPerMin: 300, plungeRateMMPerMin: 150, safeZMM: 15, retractZMM: 2, stepdownMM: 3 };
  const tp = generateDrillToolpath(tool, params, {
    holes: [[50, 50], [10, 10], [15, 12]],
    topZMM: 0,
    bottomZMM: -9,
    peckDepthMM: 3,
    optimizeOrder: true,
  });

  // First hole visited from (0,0) must be [10,10], then [15,12], then [50,50]
  const plungeHoles = [];
  for (const m of tp.moves) {
    if (m.kind === 'plunge' && m.z === -3) plungeHoles.push([m.x, m.y]);
  }
  assert.deepEqual(plungeHoles, [[10, 10], [15, 12], [50, 50]]);
  // 3 holes * 3 pecks each = 9 plunges
  assert.equal(tp.moves.filter(m => m.kind === 'plunge').length, 9);
});

test('#1561 3-axis ball-nose surface lace finishing produces zero gouges on a curved dome', () => {
  const domeFn = (x, y) => {
    const r2 = (x - 20) ** 2 + (y - 20) ** 2;
    return -5 + 4 * Math.exp(-r2 / 80);
  };
  const tool = { number: 4, kind: 'ball-nose', diameterMM: 6 };
  const params = { spindleRpm: 16000, feedRateMMPerMin: 1200, safeZMM: 10, stepdownMM: 1, stepoverRatio: 0.25 };
  const tp = generateSurfaceLaceToolpath3D(tool, params, {
    bounds: [5, 5, 35, 35],
    heightFn: domeFn,
    sampleStepMM: 1.5,
  });

  const sim = simulateCutZMap(tp, {
    minX: 0,
    minY: 0,
    maxX: 40,
    maxY: 40,
    stockTopZMM: 0,
    stockBottomZMM: -10,
    nx: 40,
    ny: 40,
    referenceHeightFn: domeFn,
    gougeToleranceMM: 0.08,
  });

  assert.equal(sim.gougeCount, 0, `ball-nose CL surface pass must have 0 gouges (maxGouge=${sim.maxGougeDepthMM})`);
  assert.ok(sim.removedVolumeMM3 > 1000);
});

test('#1561 emitGCode emits a bounded Fanuc and stock Grbl preview', () => {
  const tool = { number: 1, kind: 'flat-endmill', diameterMM: 6 };
  const params = { spindleRpm: 12000, feedRateMMPerMin: 800, safeZMM: 10, stepdownMM: 5 };
  const tp = generateProfileToolpath2D(tool, params, {
    contour: rectPoly(0, 0, 20, 20),
    topZMM: 0,
    bottomZMM: -5,
    side: 'outside',
  });

  const grbl = emitGCode([tp], { programName: 'BRACKET_01', dialect: 'grbl' });
  assert.ok(grbl.includes('G90 G21 G17 G94'));
  assert.doesNotMatch(grbl, /\bM0?6\b/);
  assert.ok(grbl.includes('S12000 M3'));
  assert.ok(grbl.includes('G0'));
  assert.ok(grbl.includes('G1'));
  assert.ok(grbl.includes('M5\nM30\n'));

  const fanuc = emitGCode([tp], { programName: 'O1234', dialect: 'fanuc', lineNumbers: true });
  assert.ok(fanuc.startsWith('%\nO1234\n'));
  assert.ok(fanuc.includes('N10 G90 G21 G17'));
  assert.ok(fanuc.includes('T1 M06'));
  assert.ok(fanuc.trimEnd().endsWith('%'));
});

test('#1561 concave pocket raster preserves the uncut central web', () => {
  const tool = { kind: 'flat-endmill', diameterMM: 2 };
  const params = { spindleRpm: 10000, feedRateMMPerMin: 800, safeZMM: 5, stepdownMM: 2, stepoverRatio: 1 };
  const boundary = [[0, 0], [30, 0], [30, 20], [16, 20], [16, 6], [14, 6], [14, 20], [0, 20]];
  const path = generatePocketToolpath2D(tool, params, { boundary, topZMM: 0, bottomZMM: -2, finishPerimeter: false });
  const z = simulateCutZMap(path, { minX: 0, minY: 0, maxX: 30, maxY: 20, stockTopZMM: 0, stockBottomZMM: -4, nx: 120, ny: 80 });
  // This cell sits between two spans at a row that formerly crossed the web at cut Z.
  assert.equal(z.zGrid[60 + 120 * 44], 0);
  assert.equal(z.zGrid[40 + 120 * 44], -2);
  assert.equal(z.zGrid[80 + 120 * 44], -2);
  assert.ok(path.moves.some((m, i) => i > 0 && m.kind === 'rapid' && m.z === params.safeZMM && m.y > 7
    && Math.min(m.x, path.moves[i - 1].x) < 14 && Math.max(m.x, path.moves[i - 1].x) > 16));
});

test('#1561 posted entry clears a synthetic fixture before lateral travel', () => {
  const tool = { kind: 'flat-endmill', diameterMM: 2 };
  const params = { spindleRpm: 10000, feedRateMMPerMin: 800, safeZMM: 5, stepdownMM: 2 };
  const path = generatePocketToolpath2D(tool, params, {
    boundary: rectPoly(9, 4, 24, 16), topZMM: 0, bottomZMM: -2, finishPerimeter: false,
  });

  // Independently decode the first two G0 blocks from the posted text, not the source moves.
  const start = [0, 5, 1];
  const fixture = [[2, 4, 0], [5, 6, 4]];
  const radius = 1;
  const collides = (a, b) => {
    let enter = 0, leave = 1;
    for (let i = 0; i < 3; i++) {
      const padding = i < 2 ? radius : 0;
      const lo = fixture[0][i] - padding, hi = fixture[1][i] + padding;
      const d = b[i] - a[i];
      if (d === 0) { if (a[i] < lo || a[i] > hi) return false; }
      else {
        const p = (lo - a[i]) / d, q = (hi - a[i]) / d;
        enter = Math.max(enter, Math.min(p, q));
        leave = Math.min(leave, Math.max(p, q));
        if (enter > leave) return false;
      }
    }
    return true;
  };
  for (const dialect of ['fanuc', 'grbl']) {
    const rapid = emitGCode([path], { dialect, includeComments: false, lineNumbers: true })
      .split('\n').map(line => line.replace(/^N\d+ /, '')).filter(line => /^G0 /.test(line));
    assert.match(rapid[0], /^G0 Z[^ ]+$/);
    assert.match(rapid[1], /^G0 X[^ ]+ Y[^ ]+$/);
    const replay = (from, block) => from.map((v, i) => {
      const value = block.match(new RegExp(`[${'XYZ'[i]}](-?[\\d.]+)`));
      return value ? Number(value[1]) : v;
    });
    const lift = replay(start, rapid[0]);
    const positioned = replay(lift, rapid[1]);
    // Red control: treating the old combined XYZ command as simultaneous hits the fixture.
    assert.equal(collides(start, positioned), true);
    assert.equal(collides(start, lift), false);
    assert.equal(collides(lift, positioned), false);
  }
  assert.throws(() => emitGCode([{ ...path, moves: path.moves.slice(2) }]), /finite rapid entry/);
});

test('#1561 stock Grbl preview resets inherited feed mode and refuses a tool change', () => {
  const tool = { number: 2, kind: 'flat-endmill', diameterMM: 4 };
  const params = { spindleRpm: 12000, feedRateMMPerMin: 800, safeZMM: 8, stepdownMM: 2 };
  const path = generateProfileToolpath2D(tool, params, {
    contour: rectPoly(0, 0, 20, 20), topZMM: 0, bottomZMM: -2, side: 'outside',
  });
  const options = { dialect: 'grbl', includeComments: false, lineNumbers: true };
  // Minimal output audit for the two tagged v1.1h modal rules, not a controller emulator.
  let feedMode = 'G93', motion = null, observedModalFeed = false;
  for (const line of emitGCode([path, path], options).trim().split('\n')) {
    const words = line.split(' ');
    if (words.includes('G94')) feedMode = 'G94';
    if (words.includes('G0')) motion = 'G0';
    if (words.includes('G1')) motion = 'G1';
    assert.ok(!words.some(w => w === 'M6' || w === 'M06'));
    if (motion === 'G1' && words.some(w => /^[XYZ]/.test(w)) && !words.some(w => /^F/.test(w))) {
      assert.equal(feedMode, 'G94');
      observedModalFeed = true;
    }
  }
  assert.ok(observedModalFeed);
  for (const other of [{ ...tool, number: 3 }, { ...tool, diameterMM: 6 }]) {
    assert.throws(() => emitGCode([path, { ...path, tool: other }], options), /one preinstalled tool/);
  }
});

test('#1561 simulateCutZMap detects rapid travel crashing through uncut stock while clearing safe retracts', () => {
  const tool = { kind: 'flat-endmill', diameterMM: 4 };
  const params = { spindleRpm: 10000, feedRateMMPerMin: 800, safeZMM: 5, stepdownMM: 2 };
  const stock = { minX: 0, minY: 0, maxX: 30, maxY: 20, stockTopZMM: 0, stockBottomZMM: -4, nx: 60, ny: 40 };

  // Safe concave pocket has 0 rapid collisions
  const safePath = generatePocketToolpath2D(tool, params, {
    boundary: [[0, 0], [30, 0], [30, 20], [16, 20], [16, 6], [14, 6], [14, 20], [0, 20]],
    topZMM: 0,
    bottomZMM: -2,
    finishPerimeter: false,
  });
  const safeSim = simulateCutZMap(safePath, stock);
  assert.equal(safeSim.rapidCollisionCount, 0);

  // Synthetic rapid crash at Z = -1.5 straight through uncut stock
  const crashPath = {
    operation: 'pocket-2d',
    tool,
    params,
    moves: [
      { kind: 'rapid', x: 5, y: 10, z: 5 },
      { kind: 'plunge', x: 5, y: 10, z: -1.5, feedMMPerMin: 300 },
      { kind: 'rapid', x: 25, y: 10, z: -1.5 },
      { kind: 'rapid', x: 25, y: 10, z: 5 },
    ],
    stats: safePath.stats,
  };
  const crashSim = simulateCutZMap(crashPath, stock);
  assert.ok(crashSim.rapidCollisionCount >= 1);
  const lateralCrash = crashSim.rapidCollisions.find(c => c.moveIndex === 2 && c.target === 'stock');
  assert.ok(lateralCrash, 'expected rapid move #2 stock collision');
  assert.ok(lateralCrash.penetrationMM >= 1.45);
});

test('#1561 validateCamToolpathClearance detects cutter-vs-fixture, holder-vs-fixture, and diagonal rapid descent', () => {
  const tool = { kind: 'flat-endmill', diameterMM: 6, fluteLengthMM: 10 };
  const holder = { diameterMM: 30, lengthMM: 40, fluteLengthMM: 10 };
  const params = { spindleRpm: 12000, feedRateMMPerMin: 900, safeZMM: 12, stepdownMM: 2 };

  // Tall clamp at X=[18..22], Y=[0..20], Z=[0..18]: cutter tip at Z=12 clears Z=18? No, Z=12..22 hits Z=18!
  // Taller clamp at X=[28..32], Y=[0..20], Z=[14..28]: cutter tip at Z=2 (flutes Z=2..12) clears it,
  // but the wide holder (R=15, Z=12..52) hits the clamp at Z=14..28!
  const tallHolderClamp = { id: 'tall-clamp', min: [28, 0, 14], max: [32, 20, 28] };
  const path = {
    operation: 'profile-2d',
    tool,
    params,
    moves: [
      { kind: 'rapid', x: 10, y: 10, z: 2 },
      { kind: 'rapid', x: 20, y: 10, z: 2 }, // cutter X=20, R=3 -> X=[17..23] clears X=[28..32], but holder R=15 -> X=[5..35], Z=[12..52] hits clamp!
      { kind: 'rapid', x: 15, y: 10, z: 0.5 }, // diagonal rapid descent!
    ],
    stats: { moveCount: 3, cuttingLengthMM: 0, rapidLengthMM: 15, estimatedTimeSec: 1, minZMM: 0.5, maxZMM: 2 },
  };

  const report = validateCamToolpathClearance(path, {
    fixtures: [tallHolderClamp],
    holder,
    startPosition: [10, 10, 2],
  });
  assert.equal(report.ok, false);
  assert.ok(report.collisions.some(c => c.target === 'holder-fixture' && c.fixtureId === 'tall-clamp'));
  assert.ok(report.collisions.some(c => c.target === 'diagonal-rapid-descent'));
});

test('#1561 emitGCode splits multi-axis rapids and validateGCodeRapidClearance independently verifies posted text', () => {
  const tool = { number: 1, kind: 'flat-endmill', diameterMM: 4, fluteLengthMM: 15 };
  const holder = { diameterMM: 24, lengthMM: 30, fluteLengthMM: 15 };
  const params = { spindleRpm: 12000, feedRateMMPerMin: 800, safeZMM: 15, stepdownMM: 2 };
  const clamp = { id: 'mid-clamp', min: [18, 5, 0], max: [22, 15, 10] };

  // Toolpath with a mid-program combined XYZ rapid ascent (from Z=-2 to Z=15 across X=10->30) and descent (30->35, Z=15->2)
  const path = {
    operation: 'drill',
    tool,
    params,
    moves: [
      { kind: 'rapid', x: 10, y: 10, z: 15 },
      { kind: 'plunge', x: 10, y: 10, z: -2, feedMMPerMin: 200 },
      { kind: 'rapid', x: 35, y: 10, z: 15 }, // ascending combined rapid -> must lift Z=15 BEFORE X=35 to clear clamp!
      { kind: 'rapid', x: 40, y: 10, z: 2 },  // descending combined rapid -> must move X=40 BEFORE dropping Z=2!
      { kind: 'plunge', x: 40, y: 10, z: -2, feedMMPerMin: 200 },
      { kind: 'rapid', x: 40, y: 10, z: 15 },
    ],
    stats: { moveCount: 6, cuttingLengthMM: 19, rapidLengthMM: 60, estimatedTimeSec: 5, minZMM: -2, maxZMM: 15 },
  };

  for (const dialect of ['grbl', 'fanuc']) {
    const gcode = emitGCode([path], { dialect, includeComments: false });
    const audit = validateGCodeRapidClearance(gcode, tool, {
      fixtures: [clamp],
      holder,
      startPosition: [0, 10, 2],
      dialect,
    });
    assert.equal(audit.ok, true, `${dialect} audit failed: ${JSON.stringify(audit)}`);
    assert.equal(audit.collisions.length, 0);
    assert.equal(audit.modalErrors.length, 0);
    assert.ok(audit.rapidMovesChecked >= 6);
  }
});

test('#5434: 2.5D CAM generators reject inverted (topZMM < bottomZMM) and zero-depth (topZMM === bottomZMM) cuts', () => {
  const tool = { kind: 'flat-endmill', diameterMM: 6, fluteLengthMM: 18, flutes: 3 };
  const params = {
    spindleRpm: 12000,
    feedRateMMPerMin: 800,
    plungeRateMMPerMin: 250,
    stepdownMM: 2,
    stepoverRatio: 0.4,
    safeZMM: 5,
  };
  const boundary = rectPoly(0, 0, 40, 30);

  for (const [topZMM, bottomZMM] of [[-10, 0], [0, 0], [2, 2.5], [NaN, -5], [0, -Infinity]]) {
    assert.throws(
      () => generatePocketToolpath2D(tool, params, { boundary, topZMM, bottomZMM }),
      RangeError,
      `generatePocketToolpath2D must reject topZMM=${topZMM}, bottomZMM=${bottomZMM}`,
    );
    assert.throws(
      () => generateProfileToolpath2D(tool, params, { contour: boundary, topZMM, bottomZMM, side: 'outside' }),
      RangeError,
      `generateProfileToolpath2D must reject topZMM=${topZMM}, bottomZMM=${bottomZMM}`,
    );
    assert.throws(
      () => generateDrillToolpath(tool, params, { holes: [[10, 10]], topZMM, bottomZMM }),
      RangeError,
      `generateDrillToolpath must reject topZMM=${topZMM}, bottomZMM=${bottomZMM}`,
    );
  }
});
