import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateRansacPrimitiveFit,
  RANSAC_FIT_DEFAULTS,
  RANSAC_PRIMITIVE_OPTIONS,
} from '../src/ui/ransacScanFitPanelModel.ts';

test('Point-cloud analytic primitive RANSAC fitter handles plane, sphere, and cylinder (#3244)', () => {
  assert.equal(RANSAC_PRIMITIVE_OPTIONS.length, 3);
  for (const opt of RANSAC_PRIMITIVE_OPTIONS) {
    const res = evaluateRansacPrimitiveFit({
      ...RANSAC_FIT_DEFAULTS,
      primitiveKind: opt.id,
    });
    assert.equal(res.valid, true, opt.id);
    assert.ok(res.rmsErrorMM >= 0 && res.rmsErrorMM < 0.25, opt.id);
    assert.ok(res.inTolerancePct > 70, opt.id);
    assert.match(res.heatmapSvg, /SCAN DEVIATION HEATMAP/);
    assert.equal(/>[^<]*#\d+/.test(res.heatmapSvg), false);
  }
});
