import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/doc';
import {
  LIVE_GPU_DFM_DEFAULTS,
  PULL_AXIS_OPTIONS,
  analyzeLiveDocGpuDfm,
  extractLiveDocBodyMeshes,
} from '../src/ui/liveGpuDfmPanelModel';

function makeTwoBodyAssemblyDoc(): StudioDoc {
  let doc = emptyDoc();
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'polygon',
    plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    points: [
      [0, 0],
      [60, 0],
      [60, 40],
      [0, 40],
    ],
  });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 6 });
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'polygon',
    plane: { origin: [0, 0, 9], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    points: [
      [10, 8],
      [50, 8],
      [50, 32],
      [10, 32],
    ],
  });
  doc = withNode(doc, { kind: 'extrude', sketch: 2, height: 5 });
  return doc;
}

test('Live Active-Model GPU Compute DFM (#3135): evaluates real StudioDoc multi-body mesh, 6-axis CNC access & pairwise clearance', async () => {
  assert.equal(PULL_AXIS_OPTIONS.length, 6);

  // 1. Live 2-body StudioDoc (3 mm gap between Z=6 and Z=9)
  const twoBodyDoc = makeTwoBodyAssemblyDoc();
  const meshes = extractLiveDocBodyMeshes(twoBodyDoc);
  assert.equal(meshes.length, 2, 'should extract both evaluated B-rep bodies');

  const res = await analyzeLiveDocGpuDfm(twoBodyDoc, {
    ...LIVE_GPU_DFM_DEFAULTS,
    clearanceThresholdMM: 5.0,
  });
  assert.equal(res.sourceKind, 'active-doc');
  assert.equal(res.bodyCount, 2);
  assert.ok(res.triangleCount >= 12);
  assert.ok(res.dfm.wallSummary.measuredCount > 0);
  assert.ok(res.dfm.wallSummary.minMM > 0 && res.dfm.wallSummary.maxMM >= res.dfm.wallSummary.minMM);
  assert.equal(res.accessAxes.length, 6);
  assert.ok(res.accessAxes.every(a => a.reachableAreaPct >= 0 && a.reachableAreaPct <= 100.1));
  assert.equal(res.clearance.mode, 'multi-body');
  assert.ok(
    res.clearance.minDistanceMM >= 2.5 && res.clearance.minDistanceMM <= 3.5,
    `expected ~3 mm gap between bodies, got ${res.clearance.minDistanceMM}`,
  );
  assert.ok(res.clearance.violationCount > 0, '3 mm gap should trigger < 5 mm threshold violations');
  assert.ok(res.wallHistogramSvg.includes('<svg') && res.wallHistogramSvg.includes('Wall Thickness'));
  assert.ok(res.accessChartSvg.includes('<svg') && res.accessChartSvg.includes('6-Axis CNC'));

  // 2. Empty doc gracefully falls back to synthetic enclosure mesh + offset fixture clearance
  const emptyDoc: StudioDoc = { version: 1, parameters: {}, nodes: [] };
  const fallback = await analyzeLiveDocGpuDfm(emptyDoc, {
    ...LIVE_GPU_DFM_DEFAULTS,
    pullAxisId: '+x',
  });
  assert.equal(fallback.sourceKind, 'fallback-enclosure');
  assert.equal(fallback.clearance.mode, 'offset-envelope');
  assert.ok(fallback.clearance.minDistanceMM > 0);
});
