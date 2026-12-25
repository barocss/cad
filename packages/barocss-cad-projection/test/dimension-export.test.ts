import test from 'node:test';
import assert from 'node:assert/strict';
import type { AutoDimensionPlacement } from '../src/auto-dimensioning.js';
import {
  renderDimensionsDxf,
  renderDimensionsPdfOps,
} from '../src/dimension-export.js';

const SAMPLE_DIMS: readonly AutoDimensionPlacement[] = [
  {
    id: 'dim-x1',
    axis: 'x',
    kind: 'baseline',
    datumId: 'A',
    featureId: 'h1',
    value: 25,
    startCoord: 0,
    endCoord: 25,
    laneIndex: 0,
    offsetMM: 8,
    textX: 12.5,
    textY: -8,
    label: '25.0',
  },
  {
    id: 'dim-y1',
    axis: 'y',
    kind: 'overall',
    datumId: 'B',
    featureId: 'plate',
    value: 40,
    startCoord: 0,
    endCoord: 40,
    laneIndex: 0,
    offsetMM: 10,
    textX: -10,
    textY: 20,
    label: '40.0',
  },
  {
    id: 'dim-c1',
    axis: 'x',
    kind: 'callout',
    featureId: 'h1',
    value: 6,
    startCoord: 25,
    endCoord: 25,
    laneIndex: 0,
    offsetMM: 6,
    textX: 30,
    textY: 18,
    label: 'Ø6.0 (THRU)',
  },
];

test('renderDimensionsDxf emits LINE and TEXT records on the target layer', () => {
  const dxf = renderDimensionsDxf(SAMPLE_DIMS, { layer: 'DIM_ISO', textHeight: 4 });
  assert.ok(dxf.includes('LINE'));
  assert.ok(dxf.includes('TEXT'));
  assert.ok(dxf.includes('DIM_ISO'));
  assert.ok(dxf.includes('25.0'));
  assert.ok(dxf.includes('Ø6.0 (THRU)'));
  assert.throws(() => renderDimensionsDxf(SAMPLE_DIMS, { textHeight: 0 }));
});

test('renderDimensionsPdfOps emits valid vector line and escaped text operators', () => {
  const pdf = renderDimensionsPdfOps(SAMPLE_DIMS, { textHeight: 3.5, strokeWidth: 0.3 });
  assert.ok(pdf.startsWith('q\n'));
  assert.ok(pdf.endsWith('\nQ'));
  assert.ok(pdf.includes('0.000 -8.000 m 25.000 -8.000 l S'));
  assert.ok(pdf.includes('(\u00d86.0 \\(THRU\\)) Tj'));
  assert.throws(() => renderDimensionsPdfOps(SAMPLE_DIMS, { strokeWidth: -1 }));
});

test('#5399 renderDimensionsDxf and renderDimensionsPdfOps reject non-finite placement coordinates', () => {
  const baseLinear = SAMPLE_DIMS[0];
  const baseCallout = SAMPLE_DIMS[2];

  for (const bad of [NaN, Infinity, -Infinity]) {
    const badVariants: readonly AutoDimensionPlacement[] = [
      { ...baseLinear, startCoord: bad },
      { ...baseLinear, endCoord: bad },
      { ...baseLinear, textX: bad },
      { ...baseLinear, textY: bad },
      { ...baseCallout, textX: bad },
      { ...baseCallout, textY: bad },
      { ...baseCallout, startCoord: bad },
    ];
    for (const dim of badVariants) {
      assert.throws(() => renderDimensionsDxf([dim]), RangeError);
      assert.throws(() => renderDimensionsPdfOps([dim]), RangeError);
    }
  }
});
