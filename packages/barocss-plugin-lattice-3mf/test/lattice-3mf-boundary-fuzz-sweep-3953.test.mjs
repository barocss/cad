import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateTpmsField,
  generateTpmsLatticeMesh,
  runSimpTopologyOptimization2D,
} from '../src/index.ts';

const BAD_NUMS = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];

test('#3953: evaluateTpmsField and generateTpmsLatticeMesh reject OOM grids, inverted/non-finite bounds, and bad params', () => {
  const t0 = performance.now();

  for (const bad of BAD_NUMS) {
    assert.throws(() => evaluateTpmsField('gyroid', bad, 0, 0, 10), RangeError);
    assert.throws(() => evaluateTpmsField('gyroid', 0, bad, 0, 10), RangeError);
    assert.throws(() => evaluateTpmsField('gyroid', 0, 0, bad, 10), RangeError);
    assert.throws(() => evaluateTpmsField('gyroid', 0, 0, 0, bad), RangeError);
    assert.throws(() => evaluateTpmsField('gyroid', 0, 0, 0, [10, bad, 10]), RangeError);
  }
  assert.throws(() => evaluateTpmsField('gyroid', 0, 0, 0, 0), RangeError);
  assert.throws(() => evaluateTpmsField('gyroid', 0, 0, 0, -5), RangeError);
  assert.throws(() => evaluateTpmsField('unknown', 0, 0, 0, 10), RangeError);

  const baseSpec = {
    kind: 'gyroid',
    mode: 'sheet',
    bounds: [0, 0, 0, 10, 10, 10],
    cellSizeMM: 10,
    isoThreshold: 0.35,
    resolution: [6, 6, 6],
  };

  // OOM 8GB grid & non-finite/degenerate resolution
  assert.throws(() => generateTpmsLatticeMesh({ ...baseSpec, resolution: [1000, 1000, 1000] }), RangeError);
  assert.throws(() => generateTpmsLatticeMesh({ ...baseSpec, resolution: [200, 200, 200] }), RangeError);
  for (const bad of [...BAD_NUMS, 0, 1, -4, 4.5]) {
    assert.throws(() => generateTpmsLatticeMesh({ ...baseSpec, resolution: [bad, 6, 6] }), RangeError);
    assert.throws(() => generateTpmsLatticeMesh({ ...baseSpec, resolution: [6, bad, 6] }), RangeError);
    assert.throws(() => generateTpmsLatticeMesh({ ...baseSpec, resolution: [6, 6, bad] }), RangeError);
  }

  // Inverted & non-finite bounds
  assert.throws(() => generateTpmsLatticeMesh({ ...baseSpec, bounds: [10, 0, 0, 0, 10, 10] }), RangeError);
  assert.throws(() => generateTpmsLatticeMesh({ ...baseSpec, bounds: [0, 5, 0, 10, 5, 10] }), RangeError);
  for (const bad of BAD_NUMS) {
    assert.throws(() => generateTpmsLatticeMesh({ ...baseSpec, bounds: [bad, 0, 0, 10, 10, 10] }), RangeError);
    assert.throws(() => generateTpmsLatticeMesh({ ...baseSpec, cellSizeMM: bad }), RangeError);
    assert.throws(() => generateTpmsLatticeMesh({ ...baseSpec, isoThreshold: bad }), RangeError);
  }
  assert.throws(() => generateTpmsLatticeMesh({ ...baseSpec, cellSizeMM: 0 }), RangeError);
  assert.throws(() => generateTpmsLatticeMesh({ ...baseSpec, cellSizeMM: -2 }), RangeError);
  assert.throws(() => generateTpmsLatticeMesh({ ...baseSpec, kind: 'bogus' }), RangeError);
  assert.throws(() => generateTpmsLatticeMesh({ ...baseSpec, mode: 'bogus' }), RangeError);

  // Valid lattice still succeeds cleanly
  const ok = generateTpmsLatticeMesh(baseSpec);
  assert.ok(ok.triangleCount > 0);
  assert.ok(performance.now() - t0 < 500);
});

test('#3953: runSimpTopologyOptimization2D rejects OOM grids, NaN/non-positive solver options, and invalid loadCase', () => {
  const t0 = performance.now();
  const baseSpec = {
    nx: 12,
    ny: 6,
    targetVolumeFraction: 0.5,
    penalization: 3.0,
    filterRadius: 1.5,
    maxIterations: 6,
    loadCase: 'cantilever',
  };

  // OOM / >460 zero-cellPx / non-finite / out-of-range grid sizes
  assert.throws(() => runSimpTopologyOptimization2D({ ...baseSpec, nx: 5000, ny: 5000 }), RangeError);
  assert.throws(() => runSimpTopologyOptimization2D({ ...baseSpec, nx: 461, ny: 10 }), RangeError);
  assert.throws(() => runSimpTopologyOptimization2D({ ...baseSpec, nx: 200, ny: 200 }), RangeError);
  for (const bad of [...BAD_NUMS, 0, 3, -10, 10.5]) {
    assert.throws(() => runSimpTopologyOptimization2D({ ...baseSpec, nx: bad }), RangeError);
    assert.throws(() => runSimpTopologyOptimization2D({ ...baseSpec, ny: bad }), RangeError);
  }

  for (const bad of [...BAD_NUMS, 0, -1, 25]) {
    assert.throws(() => runSimpTopologyOptimization2D({ ...baseSpec, penalization: bad }), RangeError);
  }
  for (const bad of [...BAD_NUMS, 0, -1.5, 100]) {
    assert.throws(() => runSimpTopologyOptimization2D({ ...baseSpec, filterRadius: bad }), RangeError);
  }
  for (const bad of [...BAD_NUMS, 0, -5, 500, 12.5]) {
    assert.throws(() => runSimpTopologyOptimization2D({ ...baseSpec, maxIterations: bad }), RangeError);
  }
  assert.throws(() => runSimpTopologyOptimization2D({ ...baseSpec, loadCase: 'torsion' }), RangeError);

  const ok = runSimpTopologyOptimization2D(baseSpec);
  assert.ok(Number.isFinite(ok.finalCompliance) && ok.finalCompliance > 0);
  assert.ok(!ok.svg.includes('NaN'));
  assert.ok(performance.now() - t0 < 500);
});
