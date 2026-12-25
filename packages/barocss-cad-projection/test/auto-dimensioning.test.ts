import test from 'node:test';
import assert from 'node:assert/strict';

import {
  checkDimensionCompleteness,
  renderDimensionsSvg,
  solveZeroOverlapDimensions,
} from '../src/auto-dimensioning.ts';

test('solveZeroOverlapDimensions generates non-overlapping baseline, overall, and callout dimensions', () => {
  const result = solveZeroOverlapDimensions({
    bounds: { minX: 0, minY: 0, maxX: 120, maxY: 80 },
    datums: [
      { id: 'A', axis: 'x', coordinate: 0 },
      { id: 'B', axis: 'y', coordinate: 0 },
    ],
    features: [
      { id: 'h1', kind: 'hole', centerX: 20, centerY: 25, diameter: 8 },
      { id: 'h2', kind: 'hole', centerX: 90, centerY: 55, diameter: 10 },
    ],
  });

  assert.equal(result.complete, true);
  assert.equal(result.diagnostics.length, 0);

  const xBaseline = result.dimensions.filter(d => d.axis === 'x' && d.kind === 'baseline');
  assert.equal(xBaseline.length, 2);
  assert.ok(xBaseline[0].value < xBaseline[1].value);
  assert.ok(xBaseline[0].laneIndex < xBaseline[1].laneIndex);

  assert.ok(result.dimensions.some(d => d.id === 'dim-x-overall' && d.value === 120));
  assert.ok(result.dimensions.some(d => d.id === 'dim-y-overall' && d.value === 80));
  assert.ok(result.dimensions.some(d => d.id === 'callout-h1' && d.label === 'Ø8'));

  const svg = renderDimensionsSvg(result.dimensions);
  assert.match(svg, /^<g class="auto-dimensions"/);
  assert.match(svg, /Ø8/);
  assert.match(svg, /<\/g>$/);
});

test('checkDimensionCompleteness flags under-defined, redundant, and overlapping dimensions', () => {
  const features = [
    { id: 'h1', kind: 'hole', centerX: 20, centerY: 30, diameter: 6 },
  ];
  const datums = [
    { id: 'A', axis: 'x', coordinate: 0 },
    { id: 'B', axis: 'y', coordinate: 0 },
  ];
  const dims = [
    {
      id: 'd1',
      axis: 'x',
      kind: 'baseline',
      datumId: 'A',
      featureId: 'h1',
      value: 20,
      startCoord: 0,
      endCoord: 20,
      laneIndex: 0,
      offsetMM: 12,
      textX: 10,
      textY: -12,
      label: '20',
    },
    {
      id: 'd2',
      axis: 'x',
      kind: 'baseline',
      datumId: 'A',
      featureId: 'h1',
      value: 20,
      startCoord: 0,
      endCoord: 20,
      laneIndex: 0,
      offsetMM: 12,
      textX: 11,
      textY: -12,
      label: '20',
    },
  ];
  const diags = checkDimensionCompleteness(features, datums, dims, 6);
  assert.ok(diags.some(d => d.code === 'DIM_REDUNDANT'));
  assert.ok(diags.some(d => d.code === 'DIM_OVERLAP'));
  assert.ok(diags.some(d => d.code === 'DIM_UNDER_DEFINED'));
});

test('solveZeroOverlapDimensions rejects invalid bounds', () => {
  assert.throws(
    () =>
      solveZeroOverlapDimensions({
        bounds: { minX: 10, minY: 0, maxX: 10, maxY: 50 },
        datums: [],
        features: [],
      }),
    RangeError,
  );
});

test('#5402 solveZeroOverlapDimensions rejects non-finite spacing/diameter and checkDimensionCompleteness flags non-finite labels', () => {
  const baseBounds = { minX: 0, minY: 0, maxX: 100, maxY: 60 };
  const baseDatums = [
    { id: 'A', axis: 'x' as const, coordinate: 0 },
    { id: 'B', axis: 'y' as const, coordinate: 0 },
  ];
  const baseFeatures = [{ id: 'h1', kind: 'hole' as const, centerX: 25, centerY: 30, diameter: 8 }];

  for (const bad of [NaN, Infinity, -Infinity]) {
    assert.throws(
      () => solveZeroOverlapDimensions({ bounds: baseBounds, datums: baseDatums, features: baseFeatures, baseOffsetMM: bad }),
      RangeError,
    );
    assert.throws(
      () => solveZeroOverlapDimensions({ bounds: baseBounds, datums: baseDatums, features: baseFeatures, laneStepMM: bad }),
      RangeError,
    );
    assert.throws(
      () => solveZeroOverlapDimensions({ bounds: baseBounds, datums: baseDatums, features: baseFeatures, minLabelGapMM: bad }),
      RangeError,
    );
    assert.throws(
      () =>
        solveZeroOverlapDimensions({
          bounds: baseBounds,
          datums: baseDatums,
          features: [{ id: 'h1', kind: 'hole', centerX: 25, centerY: 30, diameter: bad }],
        }),
      RangeError,
    );
    assert.throws(
      () =>
        solveZeroOverlapDimensions({
          bounds: baseBounds,
          datums: [{ id: 'A', axis: 'x', coordinate: bad }],
          features: baseFeatures,
        }),
      RangeError,
    );
  }

  // Two dimensions on same lane where one has NaN textX MUST emit DIM_OVERLAP error
  const nanPairDiags = checkDimensionCompleteness(
    baseFeatures,
    baseDatums,
    [
      {
        id: 'd1',
        axis: 'x',
        kind: 'baseline',
        datumId: 'A',
        featureId: 'h1',
        value: 25,
        startCoord: 0,
        endCoord: 25,
        laneIndex: 0,
        offsetMM: 12,
        textX: NaN,
        textY: -12,
        label: '25',
      },
      {
        id: 'd2',
        axis: 'x',
        kind: 'baseline',
        datumId: 'A',
        featureId: 'h1',
        value: 25,
        startCoord: 0,
        endCoord: 25,
        laneIndex: 0,
        offsetMM: 12,
        textX: 15,
        textY: -12,
        label: '25',
      },
    ],
    6,
  );
  assert.ok(nanPairDiags.some(d => d.code === 'DIM_OVERLAP' && d.severity === 'error'));

  // Single dimension on lane with Infinity textY also emits DIM_OVERLAP error
  const singleBadDiags = checkDimensionCompleteness(
    baseFeatures,
    baseDatums,
    [
      {
        id: 'd-solo',
        axis: 'x',
        kind: 'baseline',
        datumId: 'A',
        featureId: 'h1',
        value: 25,
        startCoord: 0,
        endCoord: 25,
        laneIndex: 0,
        offsetMM: 12,
        textX: 12.5,
        textY: Infinity,
        label: '25',
      },
    ],
    6,
  );
  assert.ok(singleBadDiags.some(d => d.code === 'DIM_OVERLAP' && d.severity === 'error'));
  assert.throws(() => checkDimensionCompleteness(baseFeatures, baseDatums, [], NaN), RangeError);
});

test('#5399 renderDimensionsSvg rejects non-finite placement coordinates', () => {
  const valid = {
    id: 'dim-x1',
    axis: 'x' as const,
    kind: 'baseline' as const,
    featureId: 'h1',
    value: 10,
    startCoord: 0,
    endCoord: 10,
    laneIndex: 0,
    offsetMM: 8,
    textX: 5,
    textY: -8,
    label: '10',
  };
  for (const bad of [NaN, Infinity, -Infinity]) {
    assert.throws(() => renderDimensionsSvg([{ ...valid, startCoord: bad }]), RangeError);
    assert.throws(() => renderDimensionsSvg([{ ...valid, endCoord: bad }]), RangeError);
    assert.throws(() => renderDimensionsSvg([{ ...valid, textX: bad }]), RangeError);
    assert.throws(() => renderDimensionsSvg([{ ...valid, textY: bad }]), RangeError);
    assert.throws(() => renderDimensionsSvg([{ ...valid, kind: 'callout', textX: bad }]), RangeError);
    assert.throws(() => renderDimensionsSvg([{ ...valid, kind: 'callout', textY: bad }]), RangeError);
  }
});
