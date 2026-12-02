import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { extrudeCommand } from '@barocss/cad-model/app';
import { emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc, findParameterUsages } from '@barocss/cad-model/engine';
import {
  registerActiveExpressionEditor,
  spliceTokenAtSelection,
  tryInsertDimensionReference,
  type StagedDimensionPromotion,
} from '../src/app/expressionReferenceBridge';
import { createCommandHudActions } from '../src/app/commandHudActions';
import type { Active } from '../src/app/commandState';
import { evaluateExpressionDraft } from '../src/app/hudExpressionDraft';
import { evaluateInlineFieldInput, unitKindForFieldMeta, wouldReferenceCreateCycle } from '../src/app/inlineDimensionHelper';
import { buildCommandDocWithInlineBindings } from '../src/state/commandExprBindings';
import { createValueStore } from '../src/state/valueStore';
import { InlineSketchDimension } from '../src/ui/InlineSketchDimension';
import { InlineModelDimension } from '../src/ui/InlineModelDimension';
import { sketchMarks } from '../src/ui/SketchMarks';
import {
  applyModelSketchDimensionEdit,
  extractModelSketchDimensions,
} from '../src/viewport/modelSketchDimensions';
import { studioSketchViewportActions } from '../src/viewport/studioSketchViewportActions';

function extrudedBoxDoc(parameters: Record<string, number> = {}): StudioDoc {
  let doc: StudioDoc = { ...emptyDoc(), parameters };
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 20 });
  return doc;
}

const emptySel = { faces: [], edges: [], bodies: [] };

test('#1328 3D direct dim inline parameter creation (boxW = 60) & Click-to-Reference promotion (boxW / 2)', async () => {
  const base = extrudedBoxDoc();
  const res = evaluateDoc(base, 1);
  assert.equal(res.ok, true);
  const dims = extractModelSketchDimensions(base, res.bodies, emptySel, 1);
  const wDim = dims.find(d => d.key === 'rect:width');
  const dDim = dims.find(d => d.key === 'rect:depth');
  assert.ok(wDim && dDim);

  // 1. Typing `boxW = 60` inside 3D direct dim width creates parameter `boxW` and binds width to `boxW`
  const firstEdit = applyModelSketchDimensionEdit({
    doc: base,
    bodies: res.bodies,
    sketchIndex: 0,
    dimKey: wDim.key,
    rawInput: 'boxW = 60',
  });
  assert.equal(firstEdit.ok, true, firstEdit.ok ? '' : firstEdit.error);
  if (!firstEdit.ok) return;
  assert.equal(firstEdit.doc.parameters.boxW, 60);
  const skAfter = firstEdit.doc.nodes[0];
  assert.equal(skAfter.kind, 'sketch');
  assert.deepEqual((skAfter as { max: unknown }).max, [{ parameter: 'boxW' }, 30]);

  const eval1 = evaluateDoc(firstEdit.doc, 1);
  assert.equal(eval1.ok, true);
  const dims1 = extractModelSketchDimensions(firstEdit.doc, eval1.bodies, emptySel, 1);
  const dDim1 = dims1.find(d => d.key === 'rect:depth')!;
  const wDim1 = dims1.find(d => d.key === 'rect:width')!;
  assert.equal(wDim1.boundParameter, 'boxW');

  // 2. Editing depth with `boxW / 2` binds symbolically and reflects in Used by
  const secondEdit = applyModelSketchDimensionEdit({
    doc: firstEdit.doc,
    bodies: eval1.bodies,
    sketchIndex: 0,
    dimKey: dDim1.key,
    rawInput: 'boxW / 2',
  });
  assert.equal(secondEdit.ok, true, secondEdit.ok ? '' : secondEdit.error);
  if (!secondEdit.ok) return;
  const usages = findParameterUsages(secondEdit.doc, 'boxW');
  assert.ok(usages.affectedNodeIndices.includes(0));
  const eval2 = evaluateDoc(secondEdit.doc, 1);
  assert.equal(eval2.ok, true);
  assert.ok(Math.abs((eval2.bodies[0].volume ?? 0) - 60 * 30 * 20) < 1e-6);

  // 3. Click-to-Reference promoting unbound `rect:depth` -> auto-symbol `d1` while editing `rect:width`
  const promotedEdit = applyModelSketchDimensionEdit({
    doc: base,
    bodies: res.bodies,
    sketchIndex: 0,
    dimKey: wDim.key,
    rawInput: 'd1 + 10',
    promotions: [
      {
        sourceId: `model:${dDim.id}`,
        symbol: 'd1',
        value: 30,
        unitKind: 'linear',
        payload: { sketchIndex: dDim.sketchIndex, key: dDim.key },
      },
    ],
  });
  assert.equal(promotedEdit.ok, true, promotedEdit.ok ? '' : promotedEdit.error);
  if (!promotedEdit.ok) return;
  assert.equal(promotedEdit.doc.parameters.d1, 30);
  assert.deepEqual((promotedEdit.doc.nodes[0] as { max: unknown }).max, [{ expr: 'd1 + 10' }, { parameter: 'd1' }]);

  // 4. Rejects reserved names, cycles, and incompatible angle units in linear model dim
  assert.equal(applyModelSketchDimensionEdit({ doc: firstEdit.doc, bodies: eval1.bodies, sketchIndex: 0, dimKey: wDim1.key, rawInput: 'pi = 5' }).ok, false);
  assert.equal(applyModelSketchDimensionEdit({ doc: firstEdit.doc, bodies: eval1.bodies, sketchIndex: 0, dimKey: wDim1.key, rawInput: 'boxW = boxW * 2' }).ok, false);
  assert.equal(applyModelSketchDimensionEdit({ doc: firstEdit.doc, bodies: eval1.bodies, sketchIndex: 0, dimKey: wDim1.key, rawInput: 'tilt = 30 deg' }).ok, false);
});

test('#1328 HUD / feature dialog inline parameter creation + atomic single-doc apply', () => {
  const doc = extrudedBoxDoc({ width: 40 });
  const evalDraft = evaluateExpressionDraft({ text: 'wall = 12 mm', attempted: false }, doc, { unitKind: 'linear' });
  assert.equal(evalDraft.ok, true);
  if (!evalDraft.ok) return;
  assert.equal(evalDraft.value, 12);
  assert.deepEqual(evalDraft.assignment, { kind: 'assign', name: 'wall', value: 12, expr: null, isUpdate: false, references: [] });

  const baseCtx = { doc, bodies: [], selection: { bodies: [], edges: [], faces: [], sketches: [0] } };
  const baseActive: Active = {
    cmd: extrudeCommand,
    ctx: baseCtx,
    values: extrudeCommand.defaults!(baseCtx),
    preview: 'ok',
  };
  const store = createValueStore<Active | null>(baseActive);
  const actions = createCommandHudActions({
    commandDoc: doc,
    activeStore: store,
    preview: { retire() {}, typed() {}, publishValues() {} },
    pending: { clearApply() {}, clearRepeat() {} },
    canChangeDocument: () => true,
    apply() {},
    onNotice: () => {},
  });

  actions.changeHudValue('h', 12, baseActive, {
    assignment: { name: 'wall', value: 12, expr: null },
    expr: 'wall',
    usedPromotions: [{
      sourceId: 'model:n0:rect:depth',
      symbol: 'd1',
      value: 30,
      unitKind: 'linear',
      payload: { sketchIndex: 0, key: 'rect:depth' },
    }],
  });

  const nextActive = store.get()!;
  assert.equal(nextActive.values.h, 12);
  assert.equal(nextActive.fieldExprBindings?.h, 'wall');
  assert.equal(nextActive.pendingParameters?.wall?.value, 12);
  assert.deepEqual(nextActive.pendingPromotions?.map(p => p.symbol), ['d1']);

  const built = buildCommandDocWithInlineBindings(nextActive, doc);
  assert.equal(built.ok, true, built.ok ? '' : built.error);
  if (!built.ok) return;
  assert.equal(built.doc.parameters.wall, 12);
  assert.equal(built.doc.parameters.d1, 30);
});

test('#1328 spliceTokenAtSelection, unit/cycle guards, and SSR contracts', () => {
  assert.deepEqual(spliceTokenAtSelection('width + ', 8, 8, 'd1'), { nextText: 'width + d1', nextCaret: 10 });
  assert.deepEqual(spliceTokenAtSelection('10 + 5', 2, 2, ' * boxW'), { nextText: '10 * boxW + 5', nextCaret: 9 });

  const doc = {
    parameters: { a: 10, b: 20 },
    parameterExpressions: { b: 'a * 2' },
    drivenDimensions: undefined,
    nodes: [],
  };
  assert.ok(wouldReferenceCreateCycle(doc, 'a', 'b', ['b']));
  assert.equal(wouldReferenceCreateCycle(doc, 'b', 'a', ['a']), null);
  assert.equal(unitKindForFieldMeta({ key: 'deg', kind: 'number', unit: '°' }), 'angle');
  assert.equal(unitKindForFieldMeta({ key: 'count', kind: 'count' }), 'unitless');
  assert.equal(unitKindForFieldMeta({ key: 'h', kind: 'number', unit: 'mm' }), 'linear');

  const draft = evaluateInlineFieldInput({ raw: 'half = a * 0.5', doc, unitKind: 'linear' });
  assert.equal(draft.error, null);
  assert.equal(draft.previewText, 'half = 5 mm (new)');

  const sketchHtml = renderToStaticMarkup(createElement(InlineSketchDimension, {
    at: [200, 180],
    area: { x: 0, y: 0, width: 640, height: 480 },
    value: 60,
    label: 'Length of edge 1',
    driving: true,
    arc: false,
    doc,
    initialExpr: 'boxW',
    boundParameter: 'boxW',
    onConfirm: () => {},
    onClose: () => {},
  }));
  assert.match(sketchHtml, /step="any"/);
  assert.match(sketchHtml, /value="boxW"/);

  const modelHtml = renderToStaticMarkup(createElement(InlineModelDimension, {
    callout: {
      id: 'n0:rect:width',
      sketchIndex: 0,
      key: 'rect:width',
      label: 'Width',
      text: 'boxW = 60',
      editText: 'boxW',
      boundParameter: 'boxW',
      expr: 'boxW',
      dependsOn: ['boxW'],
      value: 60,
      kind: 'linear',
      unit: 'mm',
      line: [[0, 0, 0], [60, 0, 0]],
      extensions: [],
      anchor: [30, 0, 0],
    },
    at: [100, 100],
    area: { x: 0, y: 0, width: 640, height: 480 },
    doc,
    onCommit: () => {},
    onCancel: () => {},
  }));
  assert.match(modelHtml, /value="boxW"/);

  // Verify sketchMarks prefixes bound expression on dimension chip while leaving unbound numeric unchanged
  const marks = sketchMarks({
    shape: {
      kind: 'polygon',
      closed: true,
      points: [[0, 0], [60, 0], [60, 30], [0, 30]],
      lengths: { 0: 60, 1: 30 },
      expressions: { len0: 'boxW' },
    },
    project: (x, y) => [x, y],
    outlinePath: i => [[0, 0], [60, 0], [60, 30], [0, 30]].slice(i, i + 2) as [number, number][],
    view: { width: 800, height: 600 },
    outlineLabels: [],
    referenceAnchors: new Map(),
    picked: [],
    hover: null,
    editDim: null,
  });
  const markup = renderToStaticMarkup(createElement('svg', null, ...marks.svg));
  assert.match(markup, />boxW = 60<\/text>/);
  assert.match(markup, />30<\/text>/);

  // Verify studioSketchViewportActions Click-to-Reference & tryInsertDimensionReference integration
  let inserted: { token: string; promotion?: StagedDimensionPromotion } | null = null;
  let errorMsg: string | null = null;
  const unregister = registerActiveExpressionEditor({
    editorId: 'test-editor',
    editingSourceId: 'sk-dim:len1',
    targetParameterName: null,
    targetUnitKind: 'linear',
    getInput: () => ({ isConnected: true, value: '', selectionStart: 0, selectionEnd: 0, focus() {}, setSelectionRange() {} } as unknown as HTMLInputElement),
    resolveOrAllocateSymbol: () => 'd1',
    insertReference: (token, promotion) => { inserted = { token, promotion }; },
    reportError: msg => { errorMsg = msg; },
  });
  try {
    const poly = {
      kind: 'polygon' as const,
      closed: true as const,
      points: [[0, 0], [60, 0], [60, 30], [0, 30]] as [number, number][],
      lengths: { 0: 60, 1: 30 },
      expressions: { len0: 'boxW' },
    };
    const skActions = studioSketchViewportActions({
      liveShape: { current: poly },
      sketch: null,
      currentSketchSource: () => undefined,
      setSketch: () => {},
      setSketchError: () => {},
      clearOutlinePickIssue: () => {},
      updateCircleDiameter: () => {},
      setConstraintConflict: () => {},
      updateShape: () => {},
      trimSketch: () => {},
    });
    // Clicking len0 while editing len1 inserts `boxW` cleanly
    skActions.onDimClick?.('len0', poly);
    assert.deepEqual(inserted, { token: 'boxW', promotion: undefined });
    assert.equal(errorMsg, null);

    // Self-clicking len1 rejects with clear error
    skActions.onDimClick?.('len1', poly);
    assert.match(errorMsg ?? '', /own expression/i);

    // Angle unit click into linear target rejects with clear error
    errorMsg = null;
    tryInsertDimensionReference({
      sourceId: 'model-dim:0:angle',
      symbol: 'ang1',
      value: 45,
      unitKind: 'angle',
    });
    assert.match(errorMsg ?? '', /Incompatible unit/i);
  } finally {
    unregister();
  }
});
