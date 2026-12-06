import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CURVATURE_METRIC_ID,
  curvatureHeatmapWGSL,
  curvatureRampRGB,
  evaluateCurvatureMetric,
  packPrincipalCurvatureAttribute,
} from '../dist/viewer/shaders/curvature-heatmap.js';
import {
  gtaoBilateralBlurWGSL,
  gtaoHalfResSize,
  gtaoHalfResWGSL,
} from '../dist/viewer/shaders/gtao.js';
import { lineWGSL } from '../dist/viewer/shaders/line.js';

test('#1548 Phase 2: analytic principal curvature (k1, k2) metrics, packing & WGSL heatmap', () => {
  // Cylinder R = 5mm -> k1 = 1/5 = 0.2, k2 = 0
  assert.ok(Math.abs(evaluateCurvatureMetric(0.2, 0, 'gaussian')) < 1e-12);
  assert.ok(Math.abs(evaluateCurvatureMetric(0.2, 0, 'mean') - 0.1) < 1e-12);
  assert.ok(Math.abs(evaluateCurvatureMetric(0.2, 0, 'min-radius') - 5) < 1e-9);

  // Sphere R = 10mm -> k1 = k2 = 0.1 -> Gaussian K = 0.01, Mean H = 0.1, Min-Radius = 10
  assert.ok(Math.abs(evaluateCurvatureMetric(0.1, 0.1, 'gaussian') - 0.01) < 1e-12);
  assert.ok(Math.abs(evaluateCurvatureMetric(0.1, 0.1, 'mean') - 0.1) < 1e-12);
  assert.ok(Math.abs(evaluateCurvatureMetric(0.1, 0.1, 'min-radius') - 10) < 1e-9);

  // Saddle k1 = 0.2, k2 = -0.2 -> Gaussian K = -0.04, Mean H = 0
  assert.ok(Math.abs(evaluateCurvatureMetric(0.2, -0.2, 'gaussian') + 0.04) < 1e-12);
  assert.ok(Math.abs(evaluateCurvatureMetric(0.2, -0.2, 'mean')) < 1e-12);

  const packed = packPrincipalCurvatureAttribute([0.2, 0.1], [0, 0.1]);
  assert.deepEqual([...packed].map(v => +v.toFixed(4)), [0.2, 0, 0.1, 0.1]);
  assert.equal(CURVATURE_METRIC_ID.gaussian, 0);
  assert.equal(CURVATURE_METRIC_ID['min-radius'], 2);

  const [r, g, b] = curvatureRampRGB(0.5);
  assert.ok(g > 0.9 && r < 0.6 && b < 0.6);
  assert.ok(curvatureHeatmapWGSL.includes('fn curvatureScalar('));
  assert.ok(curvatureHeatmapWGSL.includes('fwidth(scaled)'));
});

test('#1548 Phase 2: half-res GTAO + separable edge-aware bilateral blur & polyline Miter/Round joins', () => {
  assert.deepEqual(gtaoHalfResSize(1920, 1080), { width: 960, height: 540 });
  assert.deepEqual(gtaoHalfResSize(1281, 721), { width: 641, height: 361 });
  assert.ok(gtaoHalfResWGSL.includes('fn integrateArc('));
  assert.ok(gtaoBilateralBlurWGSL.includes('exp(-abs(qD - centerD) / depthSigma)'));
  assert.ok(lineWGSL.includes('@vertex fn vsJoin('));
  assert.ok(lineWGSL.includes('@fragment fn fsJoin('));
  assert.ok(lineWGSL.includes('miterLimit'));
});
