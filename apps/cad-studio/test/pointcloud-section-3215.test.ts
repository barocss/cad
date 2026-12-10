import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyDoc, withNode } from '@barocss/cad-model/doc';
import {
  evaluateMeshSectionFit,
  evaluateOctreeScan,
  MESH_SECTION_FIT_DEFAULTS,
  OCTREE_CLOUD_PRESETS,
  OCTREE_SCAN_DEFAULTS,
} from '../src/ui/pointCloudSectionPanelModel';

test('Point-Cloud Octree Spatial Index & Mesh Section Curve Fit (#3215): downsamples, raycasts & fits analytic loops', () => {
  for (const preset of OCTREE_CLOUD_PRESETS) {
    const res = evaluateOctreeScan({
      ...OCTREE_SCAN_DEFAULTS,
      presetId: preset.id,
      rayOffsetX: preset.id === 'flange-lidar' ? 24 : 0,
    });
    assert.equal(res.valid, true, `octree preset ${preset.id} failed: ${res.error}`);
    assert.ok(res.keptPoints > 0 && res.keptPoints < res.rawPoints, 'expected LOD reduction');
    assert.ok(res.octreeNodes >= 1, 'expected octree nodes');
    assert.ok(res.rayHitIndex !== null, `expected ray hit for ${preset.id}`);
    assert.ok(res.previewSvg.includes('<svg'), 'expected preview SVG');
  }

  let doc = emptyDoc();
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    min: [0, 0],
    max: [64, 32],
  });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 8 });

  const fitLive = evaluateMeshSectionFit(doc, MESH_SECTION_FIT_DEFAULTS);
  assert.equal(fitLive.valid, true, `live section fit failed: ${fitLive.error}`);
  assert.equal(fitLive.sourceUsed, 'active-doc');
  assert.ok(fitLive.fit && fitLive.fit.report.loopCount >= 1);
  assert.ok(fitLive.sectionSvg.includes('<svg'));

  const fitDemo = evaluateMeshSectionFit(doc, {
    ...MESH_SECTION_FIT_DEFAULTS,
    useActiveDoc: false,
  });
  assert.equal(fitDemo.valid, true, `demo section fit failed: ${fitDemo.error}`);
  assert.ok(fitDemo.fit && fitDemo.fit.report.loopCount >= 2, 'expected outer + hole loop');
});
