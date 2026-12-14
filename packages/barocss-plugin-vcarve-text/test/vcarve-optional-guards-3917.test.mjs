import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep } from '@barocss/cad';
import {
  buildEquationSurface3D,
  buildMedialAxisVCarve,
} from '../src/index.ts';

const RECT_CONTOUR = [
  [0, 0],
  [30, 0],
  [30, 10],
  [0, 10],
];

const CURVED_SURFACE = buildEquationSurface3D({
  id: 'vcarve_guard_dome',
  coordSystem: 'explicit',
  zExpr: '4 - 0.004 * ((x - 15)^2 + (y - 5)^2)',
  uRange: [0, 30],
  vRange: [0, 10],
  toleranceMM: 0.05,
}).surface;

test('#3917 buildMedialAxisVCarve rejects invalid maxDepthMM, medialStepMM, and sharpCornerAngleDeg with [INVALID_INPUT]', () => {
  for (const maxDepthMM of [Number.NaN, 0, -2, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(
      () => buildMedialAxisVCarve({ contours: [RECT_CONTOUR], vBitAngleDeg: 90, maxDepthMM }),
      /\[INVALID_INPUT\].*maxDepthMM/,
      `maxDepthMM=${String(maxDepthMM)} must be rejected`,
    );
  }

  for (const medialStepMM of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -1]) {
    assert.throws(
      () => buildMedialAxisVCarve({ contours: [RECT_CONTOUR], vBitAngleDeg: 90, medialStepMM }),
      /\[INVALID_INPUT\].*medialStepMM/,
      `medialStepMM=${String(medialStepMM)} must be rejected with medialStepMM diagnostic`,
    );
  }

  for (const sharpCornerAngleDeg of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -10, 180, 200]) {
    assert.throws(
      () => buildMedialAxisVCarve({ contours: [RECT_CONTOUR], vBitAngleDeg: 90, sharpCornerAngleDeg }),
      /\[INVALID_INPUT\].*sharpCornerAngleDeg/,
      `sharpCornerAngleDeg=${String(sharpCornerAngleDeg)} must be rejected`,
    );
  }
});

test('#3917 buildMedialAxisVCarve rejects non-finite, zero-span, or reversed targetSurface uBounds/vBounds/zOffsetMM', () => {
  for (const zOffsetMM of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(
      () => buildMedialAxisVCarve({
        contours: [RECT_CONTOUR],
        vBitAngleDeg: 90,
        targetSurface: { kind: 'planar', zOffsetMM },
      }),
      /\[INVALID_INPUT\].*zOffsetMM/,
    );
  }

  const badBounds = [
    [Number.NaN, 1],
    [0, Number.NaN],
    [0, Number.POSITIVE_INFINITY],
    [Number.NEGATIVE_INFINITY, 1],
    [0.5, 0.5],
    [0.8, 0.2],
  ];

  for (const uBounds of badBounds) {
    assert.throws(
      () => buildMedialAxisVCarve({
        contours: [RECT_CONTOUR],
        vBitAngleDeg: 90,
        targetSurface: { kind: 'nurbs', surface: CURVED_SURFACE, uBounds },
      }),
      /\[INVALID_INPUT\].*uBounds/,
      `uBounds=${JSON.stringify(uBounds)} must be rejected`,
    );
  }

  for (const vBounds of badBounds) {
    assert.throws(
      () => buildMedialAxisVCarve({
        contours: [RECT_CONTOUR],
        vBitAngleDeg: 90,
        targetSurface: { kind: 'nurbs', surface: CURVED_SURFACE, vBounds },
      }),
      /\[INVALID_INPUT\].*vBounds/,
      `vBounds=${JSON.stringify(vBounds)} must be rejected`,
    );
  }

  assert.throws(
    () => buildMedialAxisVCarve({
      contours: [RECT_CONTOUR],
      vBitAngleDeg: 90,
      targetSurface: { kind: 'invalid' },
    }),
    /\[INVALID_INPUT\]/,
  );
});

test('#3917 buildEquationSurface3D rejects non-finite optional sampling counts, parameters, and invalid angleUnit', () => {
  const base = {
    coordSystem: 'explicit',
    zExpr: 'a * x + y',
    uRange: [0, 10],
    vRange: [0, 10],
    parameters: { a: 1 },
  };
  for (const bad of [
    { ...base, maxSamples: Number.NaN },
    { ...base, maxSamples: Number.POSITIVE_INFINITY },
    { ...base, maxSamples: 2 },
    { ...base, maxRefinements: Number.NaN },
    { ...base, maxRefinements: -1 },
    { ...base, initialSamplesU: Number.NaN },
    { ...base, initialSamplesU: 1 },
    { ...base, initialSamplesV: Number.POSITIVE_INFINITY },
    { ...base, parameters: { a: Number.NaN } },
    { ...base, angleUnit: 'grad' },
  ]) {
    assert.throws(() => buildEquationSurface3D(bad), /\[INVALID_INPUT\]/);
  }
});

test('#3917 valid medial-axis V-carve with explicit optional params and curved NURBS sub-domain UV bounds produces strict-valid B-Rep', () => {
  const planar = buildMedialAxisVCarve({
    id: 'valid_planar_guards',
    contours: [RECT_CONTOUR],
    vBitAngleDeg: 90,
    maxDepthMM: 2.5,
    medialStepMM: 1.5,
    sharpCornerAngleDeg: 140,
    targetSurface: { kind: 'planar', zOffsetMM: 3 },
  });
  assert.equal(planar.valid, true);
  assert.equal(checkBrep(planar.brep, { strict: true }).valid, true);
  assert.equal(planar.sharpCornerCount, 4);
  assert.ok(planar.maxCarveDepthMM > 0 && planar.maxCarveDepthMM <= 2.5001);
  assert.ok(planar.removedVolumeEstimateMM3 > 0);
  for (let i = 0; i < planar.troughMesh.positions.length; i++) {
    assert.ok(Number.isFinite(planar.troughMesh.positions[i]));
  }

  const curved = buildMedialAxisVCarve({
    id: 'valid_curved_sub_uv',
    contours: [RECT_CONTOUR],
    vBitAngleDeg: 60,
    maxDepthMM: 2.0,
    medialStepMM: 2.0,
    sharpCornerAngleDeg: 150,
    targetSurface: {
      kind: 'nurbs',
      surface: CURVED_SURFACE,
      uBounds: [0.1, 0.9],
      vBounds: [0.1, 0.9],
    },
  });
  assert.equal(curved.valid, true);
  assert.equal(checkBrep(curved.brep, { strict: true }).valid, true);
  assert.ok(curved.maxCarveDepthMM > 0 && curved.maxCarveDepthMM <= 2.0001);
  assert.ok(curved.removedVolumeEstimateMM3 > 0);
  for (let i = 0; i < curved.troughMesh.positions.length; i++) {
    assert.ok(Number.isFinite(curved.troughMesh.positions[i]));
  }
});
