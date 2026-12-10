import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateProfileSimilarityPanel } from '../src/ui/profileSimilarityPanelModel';

test('2D Profile Geometric Similarity Search (#3177): shape-only matches rotated/scaled twins; original-size enforces 1:1 scale', () => {
  const shapeRes = evaluateProfileSimilarityPanel({
    queryPresetId: 'mounting-plate',
    mode: 'shape-only',
    scaleFactor: 1.0,
    rotationDeg: 25,
    threshold: 0.85,
  });
  assert.equal(shapeRes.queryResult.status, 'ok');
  assert.equal(shapeRes.indexedCount, 6);
  // Both 60x36 and 1.5x scaled 90x54 rotated plate match in shape-only mode!
  assert.ok(shapeRes.queryResult.matches.length >= 2, `expected >=2 shape-only matches, got ${shapeRes.queryResult.matches.length}`);

  const origRes = evaluateProfileSimilarityPanel({
    queryPresetId: 'mounting-plate',
    mode: 'original-size',
    scaleFactor: 1.0,
    rotationDeg: 25,
    threshold: 0.85,
  });
  assert.equal(origRes.queryResult.status, 'ok');
  // In original-size mode, only the 1:1 60x36 plate matches (1.5x scaled is rejected for SIZE_MISMATCH)
  assert.equal(origRes.queryResult.matches.length, 1);
  assert.equal(origRes.queryResult.matches[0].docId, 'lib-plate-60x36');
});
