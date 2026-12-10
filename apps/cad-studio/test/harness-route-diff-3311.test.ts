import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateHarnessRouteDiffPanel,
  HARNESS_ROUTE_DIFF_DEFAULTS,
  HARNESS_ROUTE_PRESETS,
} from '../src/ui/harnessRouteDiffPanelModel';

describe('harnessRouteDiffPanelModel', () => {
  it('routes 3D wire harnesses and computes bidirectional ECAD-MCAD IDX sync diffs', () => {
    for (const preset of HARNESS_ROUTE_PRESETS) {
      const res = evaluateHarnessRouteDiffPanel({
        ...HARNESS_ROUTE_DIFF_DEFAULTS,
        presetId: preset.id,
        minBendRadiusMM: preset.minBendRadiusMM,
      });
      assert.equal(res.valid, true, res.error);
      assert.ok(res.routed);
      assert.ok(res.syncReport);
      assert.ok(res.routed.totalLengthMM > 50);
      assert.ok(res.routed.bendCount >= 2);
      assert.ok(res.schematicSvg.includes('<svg'));
      assert.ok(!/#\d+/.test(res.schematicSvg.replace(/#[0-9a-fA-F]{6}\b/g, '')));
    }
  });

  it('detects board outline sync drift when MCAD width delta is applied to synced board', () => {
    const synced = evaluateHarnessRouteDiffPanel({
      ...HARNESS_ROUTE_DIFF_DEFAULTS,
      presetId: 'robot-wrist',
      mcadWidthDeltaMM: 0,
    });
    const drifted = evaluateHarnessRouteDiffPanel({
      ...HARNESS_ROUTE_DIFF_DEFAULTS,
      presetId: 'robot-wrist',
      mcadWidthDeltaMM: 2.5,
    });
    assert.equal(synced.syncReport?.inSync, true);
    assert.equal(drifted.syncReport?.inSync, false);
    assert.ok((drifted.syncReport?.changes.length ?? 0) >= 1);
  });
});
