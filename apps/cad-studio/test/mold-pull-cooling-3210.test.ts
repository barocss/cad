import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyDoc, withNode } from '@barocss/cad-model/doc';
import {
  evaluateMoldPullCooling,
  MOLD_PULL_COOLING_DEFAULTS,
  MOLD_PULL_SOURCES,
} from '../src/ui/moldPullCoolingPanelModel';

test('Live Optimal Mold Pull-Direction & Cooling Circuit (#3210): scores +X/+Y/+Z axes & designs cooling', () => {
  let doc = emptyDoc();
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    min: [0, 0],
    max: [64, 32],
  });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 8 });
  for (const src of MOLD_PULL_SOURCES) {
    const res = evaluateMoldPullCooling(doc, {
      ...MOLD_PULL_COOLING_DEFAULTS,
      sourceId: src.id,
      resin: src.id === 'ribbed-flange' ? 'pc' : 'abs',
    });
    assert.equal(res.valid, true, `source ${src.id} failed: ${res.error}`);
    assert.ok(res.pullResult, 'pull result missing');
    assert.ok(res.coolingResult, 'cooling result missing');
    assert.equal(res.pullResult.candidates.length, 3, 'expected 3 candidate pull axes');
    assert.ok(
      res.coolingResult.estimatedCoolingTimeSec > 0,
      'expected positive cooling time',
    );
    assert.ok(
      res.coolingResult.channels.length >= 4,
      'expected cavity + core cooling channels',
    );
    assert.ok(res.diagramSvg.includes('<svg'), 'expected diagram SVG');
  }
});
