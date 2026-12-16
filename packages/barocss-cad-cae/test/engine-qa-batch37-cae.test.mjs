import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  routeMultiBranchHarness3D,
  generateSurfaceLaceToolpath3D,
  generatePocketToolpath2D,
  generateHexBoxFeaMesh,
  generateTetBoxFeaMesh,
} from '../src/index.ts';

const MAX_HARNESS_ARC_SEGMENTS = 256;

test('#4542: routeMultiBranchHarness3D computes exact O(1) clearance on 1e9 mm segment with obstacle without hanging', () => {
  const t0 = performance.now();
  const report = routeMultiBranchHarness3D(
    'H1',
    [0, 0, 0],
    [{
      branchId: 'B1',
      fromConnector: 'J1',
      toConnector: 'J2',
      waypoints: [[0, 0, 0], [1e9, 0, 0]],
      outerDiameterMM: 4,
      minBendRadiusMM: 12,
      gaugeAwg: 18,
      colorHex: '#ff0000',
    }],
    [{ id: 'O1', minMM: [10, 10, 10], maxMM: [20, 20, 20] }],
  );
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 200, `expected O(1) completion, took ${elapsed.toFixed(1)} ms`);
  // Closest point on segment [0,0,0]..[1e9,0,0] to box [10,10,10]..[20,20,20] is [10..20, 0, 0]:
  // Euclidean dist = hypot(0, 10, 10) = 14.1421356..., minus cable radius 2 = 12.14 mm
  assert.equal(report.branches[0].obstacleClear, true);
  assert.ok(Math.abs(report.branches[0].obstacleClearanceMM - 12.14) < 0.02, `got ${report.branches[0].obstacleClearanceMM}`);
});

test('#4542: routeMultiBranchHarness3D catches exact interior penetration through obstacle along long span', () => {
  const report = routeMultiBranchHarness3D(
    'H_PEN',
    [0, 15, 15],
    [{
      branchId: 'B1',
      fromConnector: 'J1',
      toConnector: 'J2',
      waypoints: [[0, 15, 15], [1e7, 15, 15]],
      outerDiameterMM: 4,
      minBendRadiusMM: 10,
      gaugeAwg: 18,
      colorHex: '#ff0000',
    }],
    [{ id: 'WALL', minMM: [10, 10, 10], maxMM: [20, 20, 20] }],
  );
  // Segment passes dead-center through the 10x10x10 box -> signed point dist = -5, minus radius 2 = -7 mm
  assert.equal(report.branches[0].obstacleClear, false);
  assert.equal(report.obstacleViolations, 1);
  assert.ok(Math.abs(report.branches[0].obstacleClearanceMM - (-7)) < 0.02, `got ${report.branches[0].obstacleClearanceMM}`);
});

test('#4542: routeMultiBranchHarness3D catches exact closest diagonal point to obstacle corner', () => {
  const report = routeMultiBranchHarness3D(
    'H_DIAG',
    [0, 0, 0],
    [{
      branchId: 'B1',
      fromConnector: 'J1',
      toConnector: 'J2',
      waypoints: [[0, 0, 0], [10, 10, 0]],
      outerDiameterMM: 2,
      minBendRadiusMM: 5,
      gaugeAwg: 20,
      colorHex: '#00ff00',
    }],
    [{ id: 'CORNER', minMM: [10, 0, 0], maxMM: [12, 2, 2] }],
  );
  // Closest point on y=x to box corner (10,2,0) is (6,6,0), dist = hypot(4,4,0) = 5.65685, minus radius 1 = 4.66 mm
  assert.equal(report.branches[0].obstacleClear, true);
  assert.ok(Math.abs(report.branches[0].obstacleClearanceMM - 4.66) < 0.02, `got ${report.branches[0].obstacleClearanceMM}`);
});

test('#4542: routeMultiBranchHarness3D rejects unbounded arcSegmentsPerBend (1e8, NaN, 0) with RangeError', () => {
  const branch = {
    branchId: 'B1',
    fromConnector: 'J1',
    toConnector: 'J2',
    waypoints: [[0, 0, 0], [50, 0, 0], [50, 50, 0]],
    outerDiameterMM: 4,
    minBendRadiusMM: 10,
    gaugeAwg: 18,
    colorHex: '#ff0000',
  };
  for (const bad of [1e8, MAX_HARNESS_ARC_SEGMENTS + 1, 0, -4, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => routeMultiBranchHarness3D('H1', [0, 0, 0], [branch], [], bad),
      RangeError,
      `expected RangeError for arcSegmentsPerBend=${bad}`,
    );
  }
  const ok = routeMultiBranchHarness3D('H1', [0, 0, 0], [branch], [], MAX_HARNESS_ARC_SEGMENTS);
  assert.equal(ok.allValid, true);
});

test('#4542: routeMultiBranchHarness3D rejects non-finite coordinates and non-positive outerDiameterMM', () => {
  const goodBranch = {
    branchId: 'B1',
    fromConnector: 'J1',
    toConnector: 'J2',
    waypoints: [[0, 0, 0], [50, 0, 0]],
    outerDiameterMM: 4,
    minBendRadiusMM: 10,
    gaugeAwg: 18,
    colorHex: '#ff0000',
  };
  assert.throws(
    () => routeMultiBranchHarness3D('H1', [Number.NaN, 0, 0], [goodBranch]),
    RangeError,
  );
  assert.throws(
    () => routeMultiBranchHarness3D('H1', [0, 0, 0], [{ ...goodBranch, outerDiameterMM: 0 }]),
    RangeError,
  );
  assert.throws(
    () => routeMultiBranchHarness3D('H1', [0, 0, 0], [{ ...goodBranch, waypoints: [[0, 0, 0], [Number.POSITIVE_INFINITY, 0, 0]] }]),
    RangeError,
  );
});

test('#4545: generateSurfaceLaceToolpath3D rejects unbounded toolSampleRings (1e7, NaN, 0) immediately', () => {
  const tool = { kind: 'ball-nose', diameterMM: 6, fluteCount: 2 };
  const params = {
    spindleRpm: 10000,
    feedRateMMPerMin: 500,
    plungeRateMMPerMin: 200,
    rapidRateMMPerMin: 5000,
    stepdownMM: 1,
    stepoverRatio: 0.25,
    safeZMM: 10,
  };
  for (const bad of [1e7, 129, 0, -2, Number.NaN, Number.POSITIVE_INFINITY]) {
    const t0 = performance.now();
    assert.throws(
      () => generateSurfaceLaceToolpath3D(tool, params, {
        bounds: [0, 0, 20, 20],
        sampleStepMM: 5,
        toolSampleRings: bad,
        heightFn: () => 0,
      }),
      RangeError,
      `expected RangeError for toolSampleRings=${bad}`,
    );
    assert.ok(performance.now() - t0 < 100);
  }
});

test('#4545: generateSurfaceLaceToolpath3D rejects huge bounds ([0,0,1e6,1e6]) immediately without CPU hang', () => {
  const tool = { kind: 'ball-nose', diameterMM: 6, fluteCount: 2 };
  const params = {
    spindleRpm: 10000,
    feedRateMMPerMin: 500,
    plungeRateMMPerMin: 200,
    rapidRateMMPerMin: 5000,
    stepdownMM: 1,
    stepoverRatio: 0.25,
    safeZMM: 10,
  };
  const t0 = performance.now();
  assert.throws(
    () => generateSurfaceLaceToolpath3D(tool, params, {
      bounds: [0, 0, 1e6, 1e6],
      sampleStepMM: 1,
      toolSampleRings: 4,
      heightFn: () => 0,
    }),
    RangeError,
  );
  assert.ok(performance.now() - t0 < 100);

  // Normal small surface still works accurately
  const ok = generateSurfaceLaceToolpath3D(tool, params, {
    bounds: [0, 0, 12, 12],
    sampleStepMM: 3,
    toolSampleRings: 4,
    heightFn: () => -2,
  });
  assert.ok(ok.moves.length > 0);
});

test('#4545 sibling: generatePocketToolpath2D rejects excessive scanlines immediately', () => {
  const tool = { kind: 'flat-endmill', diameterMM: 6, fluteCount: 2 };
  const params = {
    spindleRpm: 10000,
    feedRateMMPerMin: 500,
    plungeRateMMPerMin: 200,
    rapidRateMMPerMin: 5000,
    stepdownMM: 1,
    stepoverRatio: 0.25,
    safeZMM: 10,
  };
  const t0 = performance.now();
  assert.throws(
    () => generatePocketToolpath2D(tool, params, {
      boundary: [[0, 0], [1e6, 0], [1e6, 1e6], [0, 1e6]],
      topZMM: 0,
      bottomZMM: -2,
    }),
    RangeError,
  );
  assert.ok(performance.now() - t0 < 100);
});

test('#4544: generateHexBoxFeaMesh and generateTetBoxFeaMesh enforce division & element budgets before allocation', () => {
  const bounds = [[0, 0, 0], [100, 100, 100]];
  for (const divs of [[300, 300, 300], [2000, 2000, 2000], [600, 1, 1], [100, 100, 100]]) {
    const t0 = performance.now();
    assert.throws(
      () => generateHexBoxFeaMesh(bounds, divs),
      (err) => err instanceof RangeError && /budget|limit/i.test(err.message),
      `expected domain RangeError for hex divisions=${JSON.stringify(divs)}`,
    );
    assert.throws(
      () => generateTetBoxFeaMesh(bounds, divs),
      (err) => err instanceof RangeError && /budget|limit/i.test(err.message),
      `expected domain RangeError for tet divisions=${JSON.stringify(divs)}`,
    );
    assert.ok(performance.now() - t0 < 100);
  }
  // Tet4 checks 6x element budget BEFORE allocating Hex8: [50, 50, 40] -> 100k hex (ok) vs 600k tet (refused)
  assert.throws(
    () => generateTetBoxFeaMesh(bounds, [50, 50, 40]),
    (err) => err instanceof RangeError && /budget/i.test(err.message),
  );
  // Normal mesh succeeds
  const hex = generateHexBoxFeaMesh(bounds, [4, 3, 2]);
  assert.equal(hex.mesh.elementCount, 24);
  const tet = generateTetBoxFeaMesh(bounds, [4, 3, 2]);
  assert.equal(tet.mesh.elementCount, 144);
});
