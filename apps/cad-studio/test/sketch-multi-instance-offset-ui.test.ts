import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import {
  addSketchOffset,
  updateSketchOffset,
  xyPlane,
  type SketchState,
} from '@barocss/cad-model/sketch';
import { emptyDoc } from '@barocss/cad-model/doc';
import {
  parseOffsetInstancesOrExpr,
  parseOffsetMagnitudeOrExpr,
} from '../src/app/sketchOffsetDistance';
import { createDraftHistory, draftHistoryState, restoreDraftHistory } from '../src/sketch/draftHistory';
import { SketchOutlineTools } from '../src/ui/SketchOutlineTools';

test('parseOffsetMagnitudeOrExpr and parseOffsetInstancesOrExpr support literals, parameters, expressions, and invalid input refusal', () => {
  const params = { wall: 4, N: 3, zero: 0, frac: 2.5 };

  assert.deepEqual(parseOffsetMagnitudeOrExpr('4', params), { dim: 4, value: 4 });
  assert.deepEqual(parseOffsetMagnitudeOrExpr('wall', params), { dim: { parameter: 'wall' }, value: 4 });
  assert.deepEqual(parseOffsetMagnitudeOrExpr('wall * 1.5', params), { dim: { expr: 'wall * 1.5' }, value: 6 });
  assert.ok('error' in parseOffsetMagnitudeOrExpr('0', params));
  assert.ok('error' in parseOffsetMagnitudeOrExpr('-3', params));
  assert.ok('error' in parseOffsetMagnitudeOrExpr('missingParam', params));

  assert.deepEqual(parseOffsetInstancesOrExpr('', params), { dim: 1, value: 1 });
  assert.deepEqual(parseOffsetInstancesOrExpr('3', params), { dim: 3, value: 3 });
  assert.deepEqual(parseOffsetInstancesOrExpr('N', params), { dim: { parameter: 'N' }, value: 3 });
  assert.deepEqual(parseOffsetInstancesOrExpr('N + 1', params), { dim: { expr: 'N + 1' }, value: 4 });
  assert.ok('error' in parseOffsetInstancesOrExpr('0', params));
  assert.ok('error' in parseOffsetInstancesOrExpr('2.5', params));
  assert.ok('error' in parseOffsetInstancesOrExpr('frac', params));
  assert.ok('error' in parseOffsetInstancesOrExpr('65', params));
});

test('DraftHistory undoes and redoes multi-instance offset creation and live parametric edits in single steps', () => {
  const doc = { ...emptyDoc(), parameters: { wall: 4 } };
  const rectDraft: SketchState = {
    plane: xyPlane(),
    tool: 'select',
    shape: null,
    done: [{ kind: 'rectangle', a: [0, 0], b: [20, 10] }],
  };

  const added = addSketchOffset(
    rectDraft.done!,
    undefined,
    0,
    0,
    { distance: { parameter: 'wall' }, instances: 3, side: 'out', cornerStyle: 'miter' },
    doc.parameters,
  );
  assert.equal(added.ok, true);
  if (!added.ok) return;

  const afterCreate: SketchState = {
    ...rectDraft,
    done: added.shapes,
    offsets: added.offsets,
    offsetSeq: added.offsetSeq,
  };

  const edited = updateSketchOffset(
    afterCreate.done!,
    afterCreate.offsets,
    'off1',
    { distance: 2, instances: 2, cornerStyle: 'round' },
    doc.parameters,
    { offsetSeq: afterCreate.offsetSeq },
  );
  assert.equal(edited.ok, true);
  if (!edited.ok) return;

  const afterEdit: SketchState = {
    ...afterCreate,
    done: edited.shapes,
    offsets: edited.offsets,
    offsetSeq: edited.offsetSeq,
  };

  const history = createDraftHistory();
  history.push(draftHistoryState(doc, rectDraft), draftHistoryState(doc, afterCreate));
  history.push(draftHistoryState(doc, afterCreate), draftHistoryState(doc, afterEdit));

  // Single undo reverts distance/instances/cornerStyle edit in one step!
  const stepUndo1 = history.undo(draftHistoryState(doc, afterEdit));
  assert.ok(stepUndo1);
  const restoredCreate = restoreDraftHistory(afterEdit, stepUndo1);
  assert.equal(restoredCreate.done?.length, 4);
  assert.equal(restoredCreate.offsets?.[0].instances, 3);
  assert.deepEqual(restoredCreate.offsets?.[0].distance, { parameter: 'wall' });

  // Second undo removes ALL 3 offset contours & spec in one step!
  const stepUndo2 = history.undo(draftHistoryState(doc, restoredCreate));
  assert.ok(stepUndo2);
  const restoredBlank = restoreDraftHistory(restoredCreate, stepUndo2);
  assert.equal(restoredBlank.done?.length, 1);
  assert.equal(restoredBlank.offsets, undefined);

  // Redo restores all 3 offset contours cleanly
  const stepRedo1 = history.redo(draftHistoryState(doc, restoredBlank));
  assert.ok(stepRedo1);
  const redoneCreate = restoreDraftHistory(restoredBlank, stepRedo1);
  assert.equal(redoneCreate.done?.length, 4);
  assert.equal(redoneCreate.offsets?.[0].instances, 3);
});

test('SketchOutlineTools renders Instances, Corner style, Symmetric toggle, open chains, and Parametric offsets editor', () => {
  const closedSketch: SketchState = {
    plane: xyPlane(),
    tool: 'select',
    shape: { kind: 'rectangle', a: [0, 0], b: [20, 12], ids: ['e1', 'e2', 'e3', 'e4'] },
    offsets: [{ id: 'off1', source: 'e1', distance: { parameter: 'gap' }, instances: 3, side: 'out', cornerStyle: 'round', tags: [['e5', 'e6', 'e7', 'e8']] }],
  };

  const html = renderToStaticMarkup(createElement(SketchOutlineTools, {
    sketch: closedSketch,
    parameters: { gap: 4 },
    onOffset: () => undefined,
    onEditOffset: () => undefined,
    onRemoveOffset: () => undefined,
  }));

  for (const label of [
    'Offset distance',
    'Offset instances',
    'Offset corner style',
    'Symmetric offset',
    'Offset outward',
    'Offset inward',
    'Parametric offsets',
    'Offset 1 distance',
    'Offset 1 instances',
    'Offset 1 direction',
    'Offset 1 corners',
    'Offset 1 symmetric',
    'Detach offset 1',
    'Remove offset 1',
  ]) {
    assert.ok(html.includes(`aria-label="${label}"`), `Missing aria-label=${label}`);
  }
  assert.ok(html.includes('value="gap"'));
  assert.ok(html.includes('value="3"'));

  // Completed open chain also exposes Offset controls!
  const openChainSketch: SketchState = {
    plane: xyPlane(),
    tool: 'select',
    shape: null,
    done: [{ kind: 'polygon', closed: false, points: [[0, 0], [20, 0], [20, 15]] }],
  };
  const openHtml = renderToStaticMarkup(createElement(SketchOutlineTools, {
    sketch: openChainSketch,
    onOffset: () => undefined,
  }));
  assert.ok(openHtml.includes('aria-label="Offset distance"'));
  assert.ok(openHtml.includes('aria-label="Offset instances"'));
});
