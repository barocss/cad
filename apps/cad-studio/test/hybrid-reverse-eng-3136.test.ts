import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import {
  HYBRID_REVERSE_DEFAULTS,
  HYBRID_SCAN_PRESETS,
  buildHybridReconstructedDoc,
  evaluateHybridReverseEng,
  runHybridReverseEngSuite,
} from '../src/ui/hybridReverseEngPanelModel';

function makeSamplePlateDoc(): StudioDoc {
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
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 12 });
  return doc;
}

test('Hybrid Mesh-to-CAD Reverse Engineering Lab (#3136): repairs scan meshes, recognizes primitives, slices curves, exports STEP & loads 3D B-Rep', () => {
  assert.equal(HYBRID_SCAN_PRESETS.length, 4);
  const sampleDoc = makeSamplePlateDoc();

  for (const preset of HYBRID_SCAN_PRESETS) {
    const res = evaluateHybridReverseEng(sampleDoc, {
      ...HYBRID_REVERSE_DEFAULTS,
      presetId: preset.id,
    });
    assert.ok(res.reconstruction.report.stepBytes > 400, `${preset.id} should export valid STEP AP214`);
    assert.ok(res.reconstruction.brep.faces.length >= 3, `${preset.id} should reconstruct >=3 B-rep faces`);
    assert.ok(res.sliceSummarySvg.includes('<svg'), `${preset.id} should render slice summary SVG`);
    assert.equal(res.slices.slices.length, 3);

    // Verify 1-click Load Reconstructed B-Rep in 3D evaluates cleanly
    const loadedDoc = buildHybridReconstructedDoc(res);
    const ev = evaluateDoc(loadedDoc, 0);
    assert.equal(ev.ok, true, `${preset.id} reconstructed base-feature doc should evaluate cleanly`);
    if (ev.ok) {
      assert.ok(ev.bodies.length >= 1, `${preset.id} should yield >=1 3D solid body`);
    }
  }

  // Verify full 5-scenario hybrid suite passes 5/5
  const suite = runHybridReverseEngSuite();
  assert.equal(suite.total, 5);
  assert.equal(suite.passedCount, 5);
});
