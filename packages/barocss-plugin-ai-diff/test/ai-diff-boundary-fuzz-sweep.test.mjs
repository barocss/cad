import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildProfileSimilarityIndex,
  optimizeParametricCadWithGradients,
  queryProfileSimilarity,
} from '../src/index.ts';

test('ai-diff sweep: optimizeParametricCadWithGradients rejects huge iterations, bad tolerance, and non-finite/inverted bounds', () => {
  const baseModel = {
    id: 'fuzz_box',
    parameters: [
      { name: 'W', value: 20, min: 5, max: 50 },
      { name: 'H', value: 10, min: 5, max: 30 },
    ],
    features: [
      { kind: 'sketch-rectangle', id: 'sk', width: 'W', height: 'H' },
      { kind: 'extrude', id: 'ex', sketch: 'sk', depth: 10 },
    ],
  };
  const objective = { kind: 'target-volume', targetVolumeMM3: 3000 };

  for (const badIter of [Number.NaN, Number.POSITIVE_INFINITY, 0, -5, 1001, 2.5]) {
    assert.throws(() => optimizeParametricCadWithGradients(baseModel, objective, { maxIterations: badIter }));
  }
  for (const badTol of [Number.NaN, Number.POSITIVE_INFINITY, -1e-6]) {
    assert.throws(() => optimizeParametricCadWithGradients(baseModel, objective, { tolerance: badTol }));
  }
  assert.throws(() => optimizeParametricCadWithGradients(
    { ...baseModel, parameters: [{ name: 'W', value: Number.NaN, min: 5, max: 50 }, { name: 'H', value: 10 }] },
    objective,
  ));
  assert.throws(() => optimizeParametricCadWithGradients(
    { ...baseModel, parameters: [{ name: 'W', value: 20, min: 50, max: 5 }, { name: 'H', value: 10 }] },
    objective,
  ));
});

test('ai-diff sweep: queryProfileSimilarity rejects invalid mode, out-of-range/NaN threshold, and non-finite querySequence', () => {
  const rect = {
    docId: 'd1',
    profileId: 'p1',
    name: 'Rect',
    sourceRevision: 1,
    units: 'mm',
    outer: [
      { kind: 'line', start: [0, 0], end: [20, 0] },
      { kind: 'line', start: [20, 0], end: [20, 10] },
      { kind: 'line', start: [20, 10], end: [0, 10] },
      { kind: 'line', start: [0, 10], end: [0, 0] },
    ],
    holes: [],
  };
  const index = buildProfileSimilarityIndex([rect]);

  assert.throws(() => queryProfileSimilarity(index, rect, { mode: 'bogus' }), RangeError);
  for (const badThresh of [Number.NaN, Number.POSITIVE_INFINITY, -0.1, 1.1]) {
    assert.throws(() => queryProfileSimilarity(index, rect, { threshold: badThresh }), RangeError);
  }
  for (const badSeq of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(() => queryProfileSimilarity(index, rect, { querySequence: badSeq }), RangeError);
  }

  const ok = queryProfileSimilarity(index, rect, { mode: 'original-size', threshold: 0.85, querySequence: 1 });
  assert.equal(ok.status, 'ok');
});
