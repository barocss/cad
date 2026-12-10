import assert from 'node:assert/strict';
import test from 'node:test';
import { starterDoc } from '@barocss/cad-model/doc';
import { applyDirectEditToHistory, evaluateDoc } from '@barocss/cad-model/engine';
import {
  PUSH_PULL_STEP_PRESETS,
  findPromotableDirectNodes,
  listDocumentOutputKeys,
  listOutputFaceOptions,
  runDirectPushPull,
  runFreezeHistory,
  runPromoteDirectNode,
} from '../src/ui/directHistoryBridgePanelModel';

test('Hybrid Direct-to-History Bridge supports coalescing push-pull, promote to parameter & lossless base-feature freeze', () => {
  assert.ok(PUSH_PULL_STEP_PRESETS.length >= 4);

  const doc = starterDoc();
  const outputs = listDocumentOutputKeys(doc);
  assert.ok(outputs.length >= 1);
  const outKey = outputs[0];

  const faces = listOutputFaceOptions(doc, outKey);
  assert.ok(faces.length >= 2, 'starter Bracket-01 should expose multiple planar faces');
  const topFace = faces.find((f) => f.label === 'Top face') ?? faces[0];

  // 1. Apply first push-pull (+2 mm)
  const first = runDirectPushPull(doc, {
    outputKey: outKey,
    faceName: topFace.nativeName,
    distance: 2,
  });
  assert.equal(first.outcome, 'appended');
  assert.equal(first.doc.nodes.length, doc.nodes.length + 1);

  // 2. Apply second push-pull (+3 mm) on the exact same face -> coalesces into 1 node (total +5 mm)!
  const second = runDirectPushPull(first.doc, {
    outputKey: outKey,
    faceName: topFace.nativeName,
    distance: 3,
  });
  assert.equal(second.outcome, 'coalesced');
  assert.equal(second.doc.nodes.length, first.doc.nodes.length);

  // 3. Apply a numeric edge chamfer & promote it to a live named parameter C_CHF_1
  const chamfered = applyDirectEditToHistory(
    second.doc,
    { kind: 'chamfer-edges', outputKey: outKey, edges: ['n1.side0|n1.top'], distance: 1.5 },
    { validateEval: true },
  );
  const promotable = findPromotableDirectNodes(chamfered.doc);
  assert.equal(promotable.length, 1);
  assert.equal(promotable[0].defaultParamName, 'C_CHF_1');

  const promoted = runPromoteDirectNode(chamfered.doc, promotable[0].index, 'C_CHF_1');
  assert.equal(promoted.parameters.C_CHF_1, 1.5);
  assert.equal(findPromotableDirectNodes(promoted).length, 0);

  // 4. Freeze History into 1 exact lossless base-feature B-rep
  const beforeEval = evaluateDoc(promoted, 1, 6, false);
  assert.equal(beforeEval.ok, true, beforeEval.ok ? '' : JSON.stringify(beforeEval.error));
  const frozen = runFreezeHistory(promoted, outKey);
  assert.equal(frozen.doc.nodes.length, 1);
  assert.equal(frozen.doc.nodes[0].kind, 'base-feature');

  const afterEval = evaluateDoc(frozen.doc, 2, 6, false);
  assert.equal(afterEval.ok, true);
  if (beforeEval.ok && afterEval.ok) {
    const vBefore = beforeEval.bodies[0].volume ?? 0;
    const vAfter = afterEval.bodies[0].volume ?? 0;
    assert.ok(Math.abs(vAfter - vBefore) < 1e-2, `frozen B-rep volume must match (${vBefore} vs ${vAfter})`);
  }
});
