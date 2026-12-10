import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateGpuRayDfmPanel,
  GPU_RAY_DFM_DEFAULTS,
  PULL_AXIS_OPTIONS,
} from '../src/ui/gpuThicknessUndercutPanelModel';

describe('gpuThicknessUndercutPanelModel', () => {
  it('computes packed BVH wall thickness, mold accessibility, and parting edges', () => {
    for (const axis of PULL_AXIS_OPTIONS) {
      const res = evaluateGpuRayDfmPanel(null, {
        ...GPU_RAY_DFM_DEFAULTS,
        sourceId: 'housing-4mm',
        pullAxis: axis.key,
      });
      assert.equal(res.valid, true, res.error);
      assert.ok(res.triangleCount >= 12, `tris=${res.triangleCount}`);
      assert.ok(res.minThicknessMM > 0, `minT=${res.minThicknessMM}`);
      assert.ok(res.medianThicknessMM >= res.minThicknessMM, `medT=${res.medianThicknessMM}`);
      assert.ok(res.partingSegments > 0, `${axis.key}: segs=${res.partingSegments}, cav=${res.cavityCount}, core=${res.coreCount}, draft=${res.lowDraftCount}, uc=${res.undercutCount}`);
      assert.ok(res.partingLengthMM > 0, `${axis.key}: len=${res.partingLengthMM}`);
      assert.ok(res.chartSvg.includes('<svg'));
      assert.ok(!/#\d+/.test(res.chartSvg.replace(/#[0-9a-fA-F]{6}\b/g, '')));
    }
  });

  it('distinguishes thin 2 mm cover wall from 4 mm housing wall', () => {
    const thick = evaluateGpuRayDfmPanel(null, {
      ...GPU_RAY_DFM_DEFAULTS,
      sourceId: 'housing-4mm',
    });
    const thin = evaluateGpuRayDfmPanel(null, {
      ...GPU_RAY_DFM_DEFAULTS,
      sourceId: 'thin-cover-2mm',
    });
    assert.equal(thick.valid, true);
    assert.equal(thin.valid, true);
    assert.ok(thin.minThicknessMM < thick.minThicknessMM);
  });
});
