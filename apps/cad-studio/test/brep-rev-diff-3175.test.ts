import assert from 'node:assert/strict';
import test from 'node:test';
import {
  REV_DIFF_SCENARIOS,
  evaluateRevDiffScenario,
} from '../src/ui/brepRevisionDiffPanelModel';

test('Live B-Rep Revision Diff & TNP Pin Rebinding (#3175): computes face diffs, fingerprints & isometric diff SVG', () => {
  for (const sc of REV_DIFF_SCENARIOS) {
    const out = evaluateRevDiffScenario(sc.id);
    assert.ok(out.result.revAFingerprint.length >= 8);
    assert.ok(out.result.revBFingerprint.length >= 8);
    assert.notEqual(out.result.revAFingerprint, out.result.revBFingerprint);
    assert.ok(out.result.diff.addedFaceIds.length > 0, `scenario ${sc.id} should detect added faces`);
    assert.ok(out.result.reboundPins.length >= 1);
    assert.ok(out.result.pinsResolved >= 1, `scenario ${sc.id} should preserve at least 1 TNP pin`);
    assert.ok(out.result.svg.includes('<svg'), `scenario ${sc.id} should produce diff SVG`);
    if (sc.reliefMode === 'emboss') {
      assert.ok(out.result.diff.volumeDeltaMM3 > 0);
    } else {
      assert.ok(out.result.diff.volumeDeltaMM3 < 0);
    }
  }
});
