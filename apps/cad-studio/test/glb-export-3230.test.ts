import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyDoc, withNode } from '@barocss/cad-model/doc';
import {
  evaluateGlbExport,
  GLB_EXPORT_DEFAULTS,
  GLB_SOURCE_PRESETS,
} from '../src/ui/glbExportPanelModel';

test('Live Binary glTF 2.0 (.glb) Exporter (#3230): encodes valid GLB container from live solid & presets', () => {
  let doc = emptyDoc();
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    min: [0, 0],
    max: [64, 32],
  });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 8 });

  for (const preset of GLB_SOURCE_PRESETS) {
    const res = evaluateGlbExport(doc, {
      ...GLB_EXPORT_DEFAULTS,
      sourceId: preset.id,
      revision: 3,
    });
    assert.equal(res.valid, true, `preset ${preset.id} failed: ${res.error}`);
    assert.equal(res.magicOk, true, 'expected valid glTF v2 binary header');
    assert.equal(res.gltfVersion, 2);
    assert.ok(res.byteLength > 200, 'expected non-empty GLB payload');
    assert.ok(res.triangleCount >= 12, 'expected valid triangulated solid');
    assert.ok(res.glbBytes && res.glbBytes.byteLength === res.byteLength);
    assert.ok(res.packetSummarySvg.includes('<svg'));
  }
});
