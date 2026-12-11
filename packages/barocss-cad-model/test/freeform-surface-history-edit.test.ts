import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { editCommand } from '../src/app/editCommand';
import { editFields } from '../src/app/editFields';
import type { Ctx } from '../src/app/commands';

function ctxOf(doc: StudioDoc): Ctx {
  const res = evaluateDoc(doc, 1);
  assert.ok(res.ok, res.ok ? '' : `${res.error.title}: ${res.error.detail}`);
  return { doc, bodies: res.bodies, selection: { bodies: [], faces: [], edges: [] } };
}

test('Ruled surface, Extend surface, Trim surface, and Surface patch expose editable History fields and rebuild cleanly', () => {
  // 1. Box + Ruled surface (index 2)
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
  doc = withNode(doc, {
    kind: 'ruled-surface',
    version: 1,
    parent: { node: 1, side: 'solid' },
    edges: ['n1.side0|n1.top'],
    directionMode: 'normal',
    length: 12,
    draftAngle: 0,
    cornerMode: 'miter',
  });

  const ruledCmd = editCommand(2, doc.nodes);
  assert.ok(ruledCmd, 'ruled-surface should be editable in History');
  const ruledKeys = editFields(doc.nodes, 2).map(f => f.key);
  assert.deepEqual(ruledKeys, ['directionMode', 'length', 'draftAngle', 'cornerMode', 'flip']);

  const ctxRuled = ctxOf(doc);
  const ruledDefaults = ruledCmd.defaults!(ctxRuled);
  assert.equal(ruledDefaults.length, 12);
  assert.equal(ruledDefaults.draftAngle, 0);
  const editedRuled = ruledCmd.build!(ctxRuled, { ...ruledDefaults, length: 18, draftAngle: 15, flip: 'yes' });
  const ruledNode = editedRuled.nodes[2];
  assert.ok(ruledNode.kind === 'ruled-surface');
  assert.equal(ruledNode.length, 18);
  assert.equal(ruledNode.draftAngle, 15);
  assert.equal(ruledNode.flip, true);
  assert.equal(evaluateDoc(editedRuled, 2).ok, true);

  // 2. Extend surface (index 3)
  const docExt = withNode(doc, {
    kind: 'extend-surface',
    version: 1,
    parent: { node: 2, side: 'solid' },
    side: 'u-max',
    distance: 10,
    mode: 'linear',
  });
  const extCmd = editCommand(3, docExt.nodes);
  assert.ok(extCmd, 'extend-surface should be editable in History');
  const extKeys = editFields(docExt.nodes, 3).map(f => f.key);
  assert.deepEqual(extKeys, ['mode', 'distance', 'side']);

  const ctxExt = ctxOf(docExt);
  const extDefaults = extCmd.defaults!(ctxExt);
  assert.equal(extDefaults.distance, 10);
  const editedExt = extCmd.build!(ctxExt, { ...extDefaults, distance: 16, mode: 'natural' });
  const extNode = editedExt.nodes[3];
  assert.ok(extNode.kind === 'extend-surface');
  assert.equal(extNode.distance, 16);
  assert.equal(extNode.mode, 'natural');
  assert.equal(evaluateDoc(editedExt, 3).ok, true);

  // 3. Trim surface (index 3 on doc)
  const docTrim = withNode(doc, {
    kind: 'trim-surface',
    version: 1,
    parent: { node: 2, side: 'solid' },
    tool: { kind: 'plane', origin: [20, 0, 0], normal: [1, 0, 0] },
    keep: 'positive',
  });
  const trimCmd = editCommand(3, docTrim.nodes);
  assert.ok(trimCmd, 'trim-surface should be editable in History');
  const ctxTrim = ctxOf(docTrim);
  const trimDefaults = trimCmd.defaults!(ctxTrim);
  assert.equal(trimDefaults.keep, 'positive');
  assert.equal(trimDefaults.offset, 20);
  const editedTrim = trimCmd.build!(ctxTrim, { ...trimDefaults, keep: 'negative', offset: 15 });
  const trimNode = editedTrim.nodes[3];
  assert.ok(trimNode.kind === 'trim-surface' && trimNode.tool.kind === 'plane');
  assert.equal(trimNode.keep, 'negative');
  assert.equal(trimNode.tool.origin[0], 15);
  assert.equal(evaluateDoc(editedTrim, 4).ok, true);

  // 4. Surface patch (index 2 on Box top 4-edge boundary loop)
  let box = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 20] });
  box = withNode(box, { kind: 'extrude', sketch: 0, height: 10 });
  box = withNode(box, {
    kind: 'surface-patch',
    version: 1,
    sides: [{
      parent: { node: 1, side: 'solid' },
      edges: ['n1.side0|n1.top', 'n1.side1|n1.top', 'n1.side2|n1.top', 'n1.side3|n1.top'],
    }],
    continuity: 'C0',
    bulge: 0,
  });
  const patchCmd = editCommand(2, box.nodes);
  assert.ok(patchCmd, 'surface-patch should be editable in History');
  const ctxPatch = ctxOf(box);
  const patchDefaults = patchCmd.defaults!(ctxPatch);
  assert.equal(patchDefaults.continuity, 'C0');
  assert.equal(patchDefaults.bulge, 0);
  const editedPatch = patchCmd.build!(ctxPatch, { ...patchDefaults, continuity: 'G1', bulge: 0.6 });
  const patchNode = editedPatch.nodes[2];
  assert.ok(patchNode.kind === 'surface-patch');
  assert.equal(patchNode.continuity, 'G1');
  assert.equal(patchNode.bulge, 0.6);
  const pr = evaluateDoc(editedPatch, 5);
  assert.ok(pr.ok, pr.ok ? '' : `${pr.error.title}: ${pr.error.detail}`);
});
