import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analysisKeyOf,
  DEFAULT_SURFACE_ANALYSIS_SETTINGS,
  surfaceAnalysisOptionsOf,
} from '../src/viewport/analysis';

const METRICS = ['mean', 'gaussian', 'max', 'min'] as const;

test('#2872: Curvature surface analysis forwards principal curvature metric cleanly to @barocss/gpu', () => {
  assert.equal(DEFAULT_SURFACE_ANALYSIS_SETTINGS.curvatureMetric, 'mean');
  const keys = new Set<string | null>();
  for (const metric of METRICS) {
    const mode = { kind: 'curvature' as const, curvatureScale: 1.5, curvatureMetric: metric };
    keys.add(analysisKeyOf(mode));
    assert.deepEqual(surfaceAnalysisOptionsOf(mode), {
      mode: 'curvature',
      curvatureScale: 1.5,
      curvatureMetric: metric,
    });
  }
  assert.equal(keys.size, METRICS.length, 'each curvature metric produces a distinct cache key');
});
