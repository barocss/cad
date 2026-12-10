import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ERGO_IK_VISION_DEFAULTS,
  ERGO_SERVICE_PRESETS,
  evaluateErgoIkVisionPanel,
} from '../src/ui/ergoIkVisionPanelModel';

describe('ergoIkVisionPanelModel', () => {
  it('solves 3D manikin arm IK, polar tool swing clearance, and binocular LOS across all presets', () => {
    for (const preset of ERGO_SERVICE_PRESETS) {
      const res = evaluateErgoIkVisionPanel({
        ...ERGO_IK_VISION_DEFAULTS,
        presetId: preset.id,
      });
      assert.equal(res.valid, true, res.error);
      assert.ok(res.armIk);
      assert.ok(res.toolSwing);
      assert.ok(res.vision);
      assert.ok(res.serviceability);
      assert.ok(res.toolSwing.polarSamples.length >= 36);
      assert.ok(res.schematicSvg.includes('<svg'));
      assert.ok(!/#\d+/.test(res.schematicSvg.replace(/#[0-9a-fA-F]{6}\b/g, '')));
    }
  });

  it('reduces free swing angle when a longer torque wrench handle is used in tight bay', () => {
    const shortTool = evaluateErgoIkVisionPanel({
      ...ERGO_IK_VISION_DEFAULTS,
      presetId: 'tight-manifold',
      handleLengthMM: 90,
    });
    const longTool = evaluateErgoIkVisionPanel({
      ...ERGO_IK_VISION_DEFAULTS,
      presetId: 'tight-manifold',
      handleLengthMM: 300,
    });
    assert.equal(shortTool.valid, true);
    assert.equal(longTool.valid, true);
    assert.ok(
      (longTool.toolSwing?.maxContiguousFreeSwingDeg ?? 360) <=
        (shortTool.toolSwing?.maxContiguousFreeSwingDeg ?? 0),
    );
  });
});
