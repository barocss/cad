import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateGpuStageColormapPanel,
  GPU_STAGE_COLORMAP_DEFAULTS,
  GPU_STAGE_COLORMAP_OPTIONS,
} from '../src/ui/gpuStageColormapPanelModel';

describe('gpuStageColormapPanelModel', () => {
  it('evaluates EngineeringStage PBR materials, lighting rigs, and all scalar colormaps', () => {
    for (const cmap of GPU_STAGE_COLORMAP_OPTIONS) {
      const res = evaluateGpuStageColormapPanel({
        ...GPU_STAGE_COLORMAP_DEFAULTS,
        colormapId: cmap.value,
      });
      assert.equal(res.valid, true, res.error);
      assert.ok(res.stats);
      assert.equal(res.stats.totalInstances, 64);
      assert.ok(res.stats.totalTriangles > 0);
      assert.equal(res.vertexColorBytes, 8 * 3 * 4);
      assert.ok(res.previewSvg.includes('<svg'));
      assert.ok(!/#\d+/.test(res.previewSvg.replace(/#[0-9a-fA-F]{6}\b/g, '')));
    }
  });

  it('activates section cap state when non-zero Z clip offset is specified', () => {
    const off = evaluateGpuStageColormapPanel({
      ...GPU_STAGE_COLORMAP_DEFAULTS,
      sectionOffsetMM: 0,
    });
    const on = evaluateGpuStageColormapPanel({
      ...GPU_STAGE_COLORMAP_DEFAULTS,
      sectionOffsetMM: 5,
    });
    assert.equal(off.stats?.sectionActive, false);
    assert.equal(on.stats?.sectionActive, true);
  });
});
