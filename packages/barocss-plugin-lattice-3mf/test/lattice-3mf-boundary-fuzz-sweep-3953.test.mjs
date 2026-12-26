import test from 'node:test';
import assert from 'node:assert/strict';
import { BarocssError } from '@barocss/cad';
import { makeNonFiniteValues } from '../../barocss-cad/test/helpers/adversarial-fixtures.mjs';
import {
  analyzeAmManifoldAndSupports,
  analyzeAmPrintability,
  evaluateTpmsField,
  generateTpmsLatticeMesh,
  meshClearance,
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

test('Public lattice-3mf & meshClearance entrypoint admission guards reject null, undefined, non-object specs, and malformed buffers with structured BarocssError', () => {
  const isTypedInputError = (err) =>
    err instanceof BarocssError && !(err instanceof TypeError) && err.code === 'INPUT';

  const validMesh = {
    positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
    indices: new Uint32Array([0, 1, 2]),
    vertexCount: 3,
    triangleCount: 1,
  };

  for (const bad of [null, undefined, 42, 'bad', true, []]) {
    assert.throws(() => generateTpmsLatticeMesh(bad), isTypedInputError);
    assert.throws(() => analyzeAmPrintability(bad), isTypedInputError);
    assert.throws(() => analyzeAmManifoldAndSupports(bad), isTypedInputError);
    assert.throws(() => runSimpTopologyOptimization2D(bad), isTypedInputError);
    assert.throws(() => analyzeAmPrintability(validMesh, bad === undefined ? null : bad), isTypedInputError);
    assert.throws(() => analyzeAmManifoldAndSupports(validMesh, bad === undefined ? null : bad), isTypedInputError);
  }

  assert.throws(() => generateTpmsLatticeMesh({
    kind: 'gyroid', bounds: [0, 0, 0, 10, 10, 10], cellSizeMM: 5, thresholdFn: 'not-a-fn',
  }), isTypedInputError);
  assert.throws(() => generateTpmsLatticeMesh({
    kind: 'gyroid', bounds: [0, 0, 0, 10, 10, 10], cellSizeMM: 5, domainSdf: 123,
  }), isTypedInputError);

  const dv = new DataView(new ArrayBuffer(24));
  for (const badMesh of [
    {},
    { positions: null, indices: validMesh.indices },
    { positions: validMesh.positions, indices: null },
    { positions: [0, 0], indices: [0, 1, 2] },
    { positions: [0, 0, 0, 1], indices: [0, 1, 2] },
    { positions: validMesh.positions, indices: [0, 1] },
    { positions: validMesh.positions, indices: [0, 1, 2, 0] },
    { positions: dv, indices: validMesh.indices },
  ]) {
    assert.throws(() => analyzeAmPrintability(badMesh), isTypedInputError);
    assert.throws(() => analyzeAmManifoldAndSupports(badMesh), isTypedInputError);
  }

  // meshClearance rejects object-style args, null/undefined, DataView, non-divisible-by-3 lengths, and bad options
  assert.throws(() => meshClearance(validMesh, validMesh), isTypedInputError);
  assert.throws(() => meshClearance(null, validMesh.indices, validMesh.positions, validMesh.indices), isTypedInputError);
  assert.throws(() => meshClearance(validMesh.positions, null, validMesh.positions, validMesh.indices), isTypedInputError);
  assert.throws(() => meshClearance([0, 0], [0, 0, 0], validMesh.positions, validMesh.indices), isTypedInputError);
  assert.throws(() => meshClearance(validMesh.positions, [0, 1], validMesh.positions, validMesh.indices), isTypedInputError);
  assert.throws(() => meshClearance([], [0, 1, 2], validMesh.positions, validMesh.indices), isTypedInputError);
  assert.throws(() => meshClearance(dv, validMesh.indices, validMesh.positions, validMesh.indices), isTypedInputError);
  assert.throws(() => meshClearance(validMesh.positions, validMesh.indices, validMesh.positions, validMesh.indices, null), isTypedInputError);

  for (const nf of makeNonFiniteValues()) {
    assert.throws(() => runSimpTopologyOptimization2D({ nx: nf, ny: 8, targetVolumeFraction: 0.4 }), RangeError);
  }

  // Empty / Object.create(null) specs throw structured BarocssError('INPUT'), while invalid values keep RangeError without TypeError
  const nullProto = () => Object.create(null);
  assert.throws(() => generateTpmsLatticeMesh({}), isTypedInputError);
  assert.throws(() => generateTpmsLatticeMesh(nullProto()), isTypedInputError);
  assert.throws(() => runSimpTopologyOptimization2D({}), isTypedInputError);
  assert.throws(() => runSimpTopologyOptimization2D(nullProto()), isTypedInputError);
  assert.throws(() => generateTpmsLatticeMesh(Object.assign(nullProto(), { kind: nullProto() })), RangeError);
  assert.throws(() => runSimpTopologyOptimization2D(Object.assign(nullProto(), { nx: nullProto(), ny: 8, targetVolumeFraction: 0.4 })), RangeError);

  // meshClearance element, index, and bvhA/bvhB admission validation
  assert.throws(() => meshClearance([Number.NaN, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 2], validMesh.positions, validMesh.indices), isTypedInputError);
  assert.throws(() => meshClearance([nullProto(), 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 2], validMesh.positions, validMesh.indices), isTypedInputError);
  assert.throws(() => meshClearance(validMesh.positions, [-1, 1, 2], validMesh.positions, validMesh.indices), isTypedInputError);
  assert.throws(() => meshClearance(validMesh.positions, [0, 1.7, 2], validMesh.positions, validMesh.indices), isTypedInputError);
  assert.throws(() => meshClearance(validMesh.positions, [0, Number.NaN, 2], validMesh.positions, validMesh.indices), isTypedInputError);
  assert.throws(() => meshClearance(validMesh.positions, [0, 1, 9], validMesh.positions, validMesh.indices), isTypedInputError);
  assert.throws(() => meshClearance(validMesh.positions, validMesh.indices, validMesh.positions, validMesh.indices, { bvhA: null }), isTypedInputError);
  assert.throws(() => meshClearance(validMesh.positions, validMesh.indices, validMesh.positions, validMesh.indices, { bvhB: {} }), isTypedInputError);
});
