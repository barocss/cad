import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyDesignForm,
  applyDesignFormWithStack,
  applyInlineParamDefinition,
  checkDesignForms,
  evaluateDesignFormVisibility,
  evaluateDoc,
  evaluateVisibleWhen,
  listDesignForms,
  parseInlineParamDefinition,
  partBreps,
  prefillDesignForm,
  validateDesignFormValues,
  withDesignForms,
} from '../src/engine';
import {
  applyInlineParamToFeatureField,
  applyInlineParamToFeatureWithStack,
  applyInlineParamToSketchDimension,
  applyInlineParamToSketchWithStack,
  cadCommandRegistry,
} from '../src/app';
import {
  createCommandStack,
  currentDoc,
  encodeStudioFile,
  readStudioDoc,
  readStudioFile,
  redo,
  stackDepth,
  undo,
  validateSafeSaveSync,
  type DesignFormDefinition,
} from '../src/doc';
import { rewriteVisibleWhenIdentifier } from '../src/doc/designFormTypes';
import { slotSegments } from '../src/sketch/profile';
import { DesignFormsSchema } from '../src/schema';
import type { SketchNode, StudioDoc } from '../src/doc/types';

function makeParametricBoxDoc(
  parameters: Record<string, number> = { width: 40, d7: 10 },
  parameterExpressions?: Record<string, string>,
): StudioDoc {
  return {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters,
    ...(parameterExpressions ? { parameterExpressions } : {}),
    nodes: [
      {
        kind: 'sketch',
        profile: 'loop',
        segments: [
          { kind: 'line', start: [0, 0] },
          { kind: 'line', start: [40, 0] },
          { kind: 'line', start: [40, 10] },
          { kind: 'line', start: [0, 10] },
        ],
        outline: {
          points: [[0, 0], [40, 0], [40, 10], [0, 10]],
          bulges: [0, 0, 0, 0],
          lengths: { 0: 40, 1: 10 },
          hv: { h: [0, 2], v: [1, 3] },
          expressions: { len0: 'width', len1: 'd7' },
        },
        id: 'n0',
      },
      { kind: 'extrude', sketch: 0, height: { expr: 'd7 * 2' }, id: 'n1' },
    ],
    outputs: { b1: { node: 1, side: 'solid' } },
    nextId: 2,
  };
}

function makeSimpleRectBoxDoc(parameters: Record<string, number> = { width: 40 }): StudioDoc {
  return {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters,
    nodes: [
      { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [{ parameter: 'width' }, 30], id: 'n0' },
      { kind: 'extrude', sketch: 0, height: 20, id: 'n1' },
    ],
    outputs: { b1: { node: 1, side: 'solid' } },
    nextId: 2,
  };
}

test('#3889 AC1: inline wall = 2.5 mm and inner_w = width - wall * 2 on feature & sketch dim are 1-Undo / 1-Redo reversible', () => {
  const baseDoc = makeSimpleRectBoxDoc({ width: 40 });
  let stack = createCommandStack(baseDoc);

  // 1. Define `wall = 2.5 mm` on extrude height field (n1.h)
  const step1 = applyInlineParamToFeatureWithStack(stack, { feature: 'n1', field: 'h' }, 'wall = 2.5 mm');
  assert.equal(step1.result.ok, true, step1.result.ok ? '' : step1.result.error);
  if (step1.result.ok) {
    assert.equal(step1.result.action, 'create');
    assert.equal(step1.result.parameterName, 'wall');
    assert.equal(step1.result.boundExpression, 'wall');
    assert.equal(step1.result.parsed.inferredUnit, 'linear');
  }
  stack = step1.stack;
  assert.equal(stackDepth(stack).undo, 1);
  assert.equal(currentDoc(stack).parameters.wall, 2.5);
  const ev1 = evaluateDoc(currentDoc(stack), 0, 8, false);
  assert.equal(ev1.ok, true);
  if (ev1.ok) {
    // 40 * 30 * 2.5 = 3000 mm³
    assert.ok(Math.abs((ev1.bodies[0]?.volume ?? 0) - 3000) < 1e-3);
  }

  // Single Undo reverts BOTH `wall` creation and n1.h binding
  const undone1 = undo(stack);
  assert.equal(Object.hasOwn(currentDoc(undone1).parameters, 'wall'), false);
  assert.equal((currentDoc(undone1).nodes[1] as { height: unknown }).height, 20);
  // Single Redo restores BOTH `wall` and n1.h binding
  stack = redo(undone1);
  assert.equal(currentDoc(stack).parameters.wall, 2.5);
  assert.deepEqual((currentDoc(stack).nodes[1] as { height: unknown }).height, { parameter: 'wall' });

  // 2. Define `inner_w = width - wall * 2` on a sketch dimension (outline len0) in 1 Undo step
  const loopDoc: StudioDoc = {
    ...makeParametricBoxDoc({ width: 40, wall: 2.5 }),
    nodes: [
      {
        kind: 'sketch',
        profile: 'loop',
        segments: [
          { kind: 'line', start: [0, 0] },
          { kind: 'line', start: [40, 0] },
          { kind: 'line', start: [40, 10] },
          { kind: 'line', start: [0, 10] },
        ],
        outline: {
          points: [[0, 0], [40, 0], [40, 10], [0, 10]],
          bulges: [0, 0, 0, 0],
          lengths: { 0: 40, 1: 10 },
          hv: { h: [0, 2], v: [1, 3] },
        },
        id: 'n0',
      },
      { kind: 'extrude', sketch: 0, height: 10, id: 'n1' },
    ],
  };
  let skStack = createCommandStack(loopDoc);
  const step2 = applyInlineParamToSketchWithStack(skStack, { sketch: 'n0', dimKey: 'len0' }, 'inner_w = width - wall * 2');
  assert.equal(step2.result.ok, true, step2.result.ok ? '' : step2.result.error);
  if (step2.result.ok) {
    assert.equal(step2.result.action, 'create');
    assert.equal(step2.result.parameterName, 'inner_w');
    assert.equal(step2.result.boundExpression, 'inner_w');
  }
  skStack = step2.stack;
  assert.equal(stackDepth(skStack).undo, 1);
  assert.equal(currentDoc(skStack).parameters.inner_w, 35);
  assert.equal(currentDoc(skStack).parameterExpressions?.inner_w, 'width - wall * 2');
  const skAfter = currentDoc(skStack).nodes[0] as Extract<SketchNode, { profile: 'loop' }>;
  assert.equal(skAfter.outline?.expressions?.len0, 'inner_w');

  // 35 * 10 * 10 = 3500 mm³
  const ev2 = evaluateDoc(currentDoc(skStack), 0, 8, false);
  assert.equal(ev2.ok, true);
  if (ev2.ok) {
    assert.ok(Math.abs((ev2.bodies[0]?.volume ?? 0) - 3500) < 1e-2);
  }

  // Single Undo reverts BOTH `inner_w` creation and sketch expression binding
  const skUndone = undo(skStack);
  assert.equal(Object.hasOwn(currentDoc(skUndone).parameters, 'inner_w'), false);
  assert.equal((currentDoc(skUndone).nodes[0] as Extract<SketchNode, { profile: 'loop' }>).outline?.expressions?.len0, undefined);

  // Single Redo restores BOTH
  const skRedone = redo(skUndone);
  assert.equal(currentDoc(skRedone).parameters.inner_w, 35);
  assert.equal((currentDoc(skRedone).nodes[0] as Extract<SketchNode, { profile: 'loop' }>).outline?.expressions?.len0, 'inner_w');
});

test('#3889 AC2: editing owned dimension parameter d7 with flange_h = 15 mm renames d7 everywhere and updates downstream features in 1 Undo', () => {
  const form: DesignFormDefinition = {
    id: 'flange-form',
    title: 'Flange Controls',
    version: 1,
    fields: [
      {
        id: 'height',
        label: 'Flange Height',
        type: 'length',
        min: 5,
        max: 50,
        unit: 'mm',
        visibleWhen: 'd7 >= 5',
        binding: { kind: 'parameter', parameter: 'd7' },
      },
    ],
  };
  const baseDoc = withDesignForms(
    makeParametricBoxDoc({ width: 40, d7: 10, total_h: 15 }, { total_h: 'd7 + 5' }),
    [form],
  );
  let stack = createCommandStack(baseDoc);

  // Sketch dim `len1` currently owns `d7`; entering `flange_h = 15 mm` renames `d7` -> `flange_h`
  const res = applyInlineParamToSketchWithStack(stack, { sketch: 'n0', dimKey: 'len1' }, 'flange_h = 15 mm');
  assert.equal(res.result.ok, true, res.result.ok ? '' : res.result.error);
  if (res.result.ok) {
    assert.equal(res.result.action, 'rename');
    assert.equal(res.result.renamedFrom, 'd7');
    assert.equal(res.result.parameterName, 'flange_h');
  }
  stack = res.stack;
  const next = currentDoc(stack);

  // `d7` is gone, `flange_h` = 15, derived `total_h` = flange_h + 5 = 20
  assert.equal(Object.hasOwn(next.parameters, 'd7'), false);
  assert.equal(next.parameters.flange_h, 15);
  assert.equal(next.parameterExpressions?.total_h, 'flange_h + 5');
  assert.equal(next.parameters.total_h, 20);

  // Downstream extrude height expression `{ expr: 'd7 * 2' }` updated automatically to `'flange_h * 2'`
  assert.deepEqual((next.nodes[1] as { height: unknown }).height, { expr: 'flange_h * 2' });
  // Sketch expression updated to `'flange_h'`
  const sk = next.nodes[0] as Extract<SketchNode, { profile: 'loop' }>;
  assert.equal(sk.outline?.expressions?.len1, 'flange_h');
  // DesignForm binding and visibleWhen also updated automatically!
  assert.deepEqual(next.designForms?.[0].fields[0].binding, { kind: 'parameter', parameter: 'flange_h' });
  assert.equal(next.designForms?.[0].fields[0].visibleWhen, 'flange_h >= 5');

  // Evaluate rebuilt solid: 40 * 15 * (15 * 2) = 18,000 mm³
  const ev = evaluateDoc(next, 0, 8, false);
  assert.equal(ev.ok, true);
  if (ev.ok) {
    assert.ok(Math.abs((ev.bodies[0]?.volume ?? 0) - 18000) < 1e-2, `got volume ${ev.bodies[0]?.volume}`);
  }

  // 1 Undo restores `d7` and all downstream references cleanly
  assert.equal(stackDepth(stack).undo, 1);
  const undone = undo(stack);
  assert.equal(currentDoc(undone).parameters.d7, 10);
  assert.equal(Object.hasOwn(currentDoc(undone).parameters, 'flange_h'), false);
  assert.deepEqual((currentDoc(undone).nodes[1] as { height: unknown }).height, { expr: 'd7 * 2' });

  // 1 Redo re-applies rename + value update cleanly
  const redone = redo(undone);
  assert.equal(currentDoc(redone).parameters.flange_h, 15);
  assert.deepEqual((currentDoc(redone).nodes[1] as { height: unknown }).height, { expr: 'flange_h * 2' });
});

test('#3889 AC3: refuses duplicate user params, unit names (mm), built-in functions (sin), and direct/indirect cycles cleanly without mutation', () => {
  const doc = makeParametricBoxDoc(
    { width: 40, d7: 10, half: 20 },
    { half: 'width / 2' },
  );

  // Duplicate existing user parameter name on unrelated field (must NOT overwrite!)
  const dup = parseInlineParamDefinition('width = 55 mm', { doc, unitKind: 'linear' });
  assert.equal(dup.kind, 'error');
  if (dup.kind === 'error') {
    assert.equal(dup.code, 'PARAMETER_EXISTS');
    assert.match(dup.error, /already exists/i);
  }
  const dupFeature = applyInlineParamToFeatureField(doc, { feature: 'n1', field: 'h' }, 'width = 55');
  assert.equal(dupFeature.ok, false);
  if (!dupFeature.ok) assert.equal(dupFeature.code, 'PARAMETER_EXISTS');
  assert.equal(dupFeature.doc, doc);
  assert.equal(doc.parameters.width, 40);

  // Duplicate existing user param when trying to rename owned `d7` -> `width`
  const dupRename = parseInlineParamDefinition('width = 15 mm', {
    doc,
    unitKind: 'linear',
    ownedParameterName: 'd7',
  });
  assert.equal(dupRename.kind, 'error');
  if (dupRename.kind === 'error') assert.equal(dupRename.code, 'PARAMETER_EXISTS');

  // Unit names (`mm`, `MM`, `deg`, `rad`, `in`)
  for (const unitName of ['mm', 'MM', 'deg', 'rad', 'in']) {
    const r = parseInlineParamDefinition(`${unitName} = 5`, { doc, unitKind: 'linear' });
    assert.equal(r.kind, 'error', `expected error for unit name "${unitName}"`);
    if (r.kind === 'error') assert.equal(r.code, 'RESERVED_NAME');
  }

  // Built-in functions & reserved constants/keywords (`sin`, `cos`, `sqrt`, `pi`, `true`)
  for (const reserved of ['sin', 'cos', 'sqrt', 'pi', 'true', 'false']) {
    const r = parseInlineParamDefinition(`${reserved} = 5`, { doc, unitKind: 'linear' });
    assert.equal(r.kind, 'error', `expected error for reserved "${reserved}"`);
    if (r.kind === 'error') assert.equal(r.code, 'RESERVED_NAME');
  }

  // Direct self-cycle on brand-new parameter (`a = a + 1`) MUST report PARAMETER_CYCLE (not UNKNOWN_IDENTIFIER!)
  const newSelfCycle = parseInlineParamDefinition('a = a + 1', { doc, unitKind: 'linear' });
  assert.equal(newSelfCycle.kind, 'error');
  if (newSelfCycle.kind === 'error') assert.equal(newSelfCycle.code, 'PARAMETER_CYCLE');

  // Direct self-cycle on existing owned parameter (`width = width + 1`)
  const existingSelfCycle = parseInlineParamDefinition('width = width + 1', {
    doc,
    unitKind: 'linear',
    ownedParameterName: 'width',
  });
  assert.equal(existingSelfCycle.kind, 'error');
  if (existingSelfCycle.kind === 'error') assert.equal(existingSelfCycle.code, 'PARAMETER_CYCLE');

  // Indirect DAG cycle (`width = half * 2` while `half = width / 2`)
  const indirectCycle = parseInlineParamDefinition('width = half * 2', {
    doc,
    unitKind: 'linear',
    ownedParameterName: 'width',
  });
  assert.equal(indirectCycle.kind, 'error');
  if (indirectCycle.kind === 'error') assert.equal(indirectCycle.code, 'PARAMETER_CYCLE');

  // Rename-induced indirect cycle (`dep = d7 * 2`, renaming `d7` with `flange_h = dep + 1`)
  const docWithDep = makeParametricBoxDoc(
    { width: 40, d7: 10, dep: 20 },
    { dep: 'd7 * 2' },
  );
  const renameCycle = parseInlineParamDefinition('flange_h = dep + 1', {
    doc: docWithDep,
    unitKind: 'linear',
    ownedParameterName: 'd7',
  });
  assert.equal(renameCycle.kind, 'error');
  if (renameCycle.kind === 'error') assert.equal(renameCycle.code, 'PARAMETER_CYCLE');

  // Failed transaction leaves CommandStack completely untouched (zero undo entries pushed)
  const stack = createCommandStack(doc);
  const failedTx = applyInlineParamToSketchWithStack(stack, { sketch: 'n0', dimKey: 'len1' }, 'sin = 10 mm');
  assert.equal(failedTx.result.ok, false);
  assert.equal(stackDepth(failedTx.stack).undo, 0);
  assert.equal(currentDoc(failedTx.stack), doc);

  // Unit inference in `'auto'` mode
  const inferredAngle = parseInlineParamDefinition('chamfer_ang = 45 deg', { doc, unitKind: 'auto' });
  assert.equal(inferredAngle.kind, 'assign');
  if (inferredAngle.kind === 'assign') {
    assert.equal(inferredAngle.inferredUnit, 'angle');
    assert.equal(inferredAngle.value, 45);
  }
});

test('#3889 AC4: designForms .bcad save/reopen round-trip, min/max/enum/selection/visibleWhen validation, and plugin prefill re-edit in 1 Undo', async () => {
  const baseDoc: StudioDoc = {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: { width: 60, wall: 3, draftDeg: 2 },
    designTable: {
      version: 1,
      defaultConfigurationId: 'std',
      activeConfigurationId: 'std',
      rows: [
        { id: 'std', name: 'Standard', parameters: { width: 60, wall: 3 } },
        { id: 'heavy', name: 'Heavy Duty', parameters: { width: 80, wall: 5 } },
      ],
    },
    nodes: [
      { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [{ parameter: 'width' }, 40], id: 'n0' },
      { kind: 'extrude', sketch: 0, height: 25, id: 'n1' },
    ],
    outputs: { b1: { node: 1, side: 'solid' } },
    nextId: 2,
  };

  const docForm: DesignFormDefinition = {
    id: 'enclosure-params',
    title: 'Enclosure Sizing',
    description: 'Safe engineering parameter bounds for enclosure variants.',
    version: 1,
    target: { kind: 'document' },
    layout: [
      {
        id: 'sec-dims',
        kind: 'section',
        title: 'Dimensions',
        fields: ['cfg', 'width', 'hasDraft', 'draftDeg', 'topFace', 'note'],
      },
    ],
    fields: [
      {
        id: 'cfg',
        label: 'Variant',
        type: 'enum',
        options: [
          { value: 'std', label: 'Standard' },
          { value: 'heavy', label: 'Heavy Duty' },
        ],
        defaultValue: 'std',
        binding: { kind: 'configuration' },
      },
      {
        id: 'width',
        label: 'Outer Width',
        type: 'length',
        min: 20,
        max: 120,
        step: 5,
        unit: 'mm',
        required: true,
        binding: { kind: 'parameter', parameter: 'width' },
      },
      {
        id: 'hasDraft',
        label: 'Enable Draft',
        type: 'boolean',
        defaultValue: false,
        binding: { kind: 'pluginCommand', arg: 'hasDraft' },
      },
      {
        id: 'draftDeg',
        label: 'Draft Angle',
        type: 'angle',
        min: 0.5,
        max: 15,
        unit: 'deg',
        required: true,
        visibleWhen: 'hasDraft == true',
        binding: { kind: 'parameter', parameter: 'draftDeg' },
      },
      {
        id: 'topFace',
        label: 'Mounting Face',
        type: 'selection',
        targetKind: 'face',
        defaultValue: 'n1.top',
        binding: { kind: 'pluginCommand', arg: 'mountFace' },
      },
      {
        id: 'note',
        label: 'Revision Note',
        type: 'text',
        maxLength: 40,
        pattern: '^[A-Za-z0-9 _-]+$',
        defaultValue: 'Rev A',
        binding: { kind: 'pluginCommand', arg: 'note' },
      },
    ],
  };

  // Validate with Zod schema
  assert.equal(DesignFormsSchema.safeParse([docForm]).success, true);

  // Attach to StudioDoc and test .bcad binary/JSON Safe Save + reopen round-trip
  const docWithForm = withDesignForms(baseDoc, [docForm]);
  const safeSave = validateSafeSaveSync(docWithForm);
  assert.equal(safeSave.ok, true, safeSave.ok ? '' : safeSave.message);
  const encoded = encodeStudioFile(docWithForm);
  const reopened = await readStudioFile(encoded);
  assert.ok('doc' in reopened, 'error' in reopened ? reopened.error : '');
  assert.deepEqual(reopened.doc.designForms, [docForm]);

  // Corrupt designForms must be refused on readStudioDoc & checkDesignForms
  const badFormDoc = {
    ...docWithForm,
    designForms: [{ ...docForm, fields: [{ ...docForm.fields[1], min: 100, max: 20 }] }],
  };
  const badRead = readStudioDoc(JSON.stringify(badFormDoc));
  assert.equal('error' in badRead, true);
  assert.ok(checkDesignForms(badFormDoc.designForms).length > 0);

  // `visibleWhen` conditional evaluation
  assert.equal(evaluateVisibleWhen('hasDraft == true && width >= 40', { hasDraft: true, width: 60 }), true);
  assert.equal(evaluateVisibleWhen('hasDraft == true && width >= 40', { hasDraft: false, width: 60 }), false);
  const visHidden = evaluateDesignFormVisibility(docForm, { hasDraft: false, width: 60 });
  assert.equal(visHidden.fields.draftDeg, false);
  const visShown = evaluateDesignFormVisibility(docForm, { hasDraft: true, width: 60 });
  assert.equal(visShown.fields.draftDeg, true);

  // Validation refusals: min/max, step, enum, invalid TopoKey selection, bad text pattern
  const outOfRange = validateDesignFormValues(reopened.doc, docForm, { width: 200 });
  assert.equal(outOfRange.ok, false);
  if (!outOfRange.ok) assert.equal(outOfRange.issues[0].code, 'DESIGN_FORM_RANGE');

  const badStep = validateDesignFormValues(reopened.doc, docForm, { width: 42 });
  assert.equal(badStep.ok, false);
  if (!badStep.ok) assert.equal(badStep.issues[0].code, 'DESIGN_FORM_STEP');

  const badEnum = validateDesignFormValues(reopened.doc, docForm, { cfg: 'ultra', width: 60 });
  assert.equal(badEnum.ok, false);
  if (!badEnum.ok) assert.equal(badEnum.issues[0].code, 'DESIGN_FORM_ENUM');

  const badSelection = validateDesignFormValues(reopened.doc, docForm, { width: 60, topFace: 'n99.nonexistent' });
  assert.equal(badSelection.ok, false);
  if (!badSelection.ok) assert.equal(badSelection.issues[0].code, 'DESIGN_FORM_SELECTION');

  const badText = validateDesignFormValues(reopened.doc, docForm, { width: 60, note: 'bad$char!' });
  assert.equal(badText.ok, false);
  if (!badText.ok) assert.equal(badText.issues[0].code, 'DESIGN_FORM_TEXT');

  // Valid selection & configuration + parameter override apply cleanly
  const applied = applyDesignForm(reopened.doc, 'enclosure-params', {
    cfg: 'heavy',
    width: 90,
    topFace: 'n1.top',
  });
  assert.equal(applied.ok, true, applied.ok ? '' : applied.message);
  if (applied.ok) {
    assert.equal(applied.activeConfigurationId, 'heavy');
    // Heavy sets wall=5, explicit width=90 overrides heavy's 80!
    assert.equal(applied.doc.parameters.wall, 5);
    assert.equal(applied.doc.parameters.width, 90);
  }

  // Plugin / custom feature re-edit prefill + partial edit + single Undo/Redo!
  const pluginNode = {
    kind: 'custom:rib-grid',
    pluginId: 'acme-ribs',
    id: 'n2',
    suppressed: true as const,
    params: { ribThickness: 3, ribCount: 4, style: 'hex' },
    selections: {
      targetFace: 'n1.top',
      guideEdges: ['n1.side0|n1.top', 'n1.side1|n1.top'],
    },
  };
  const pluginForm: DesignFormDefinition = {
    id: 'custom-rib-edit',
    title: 'Rib Grid Feature',
    version: 1,
    target: {
      kind: 'plugin-feature',
      pluginId: 'acme-ribs',
      featureKind: 'custom:rib-grid',
      featureId: 'n2',
      commandId: 'acme.rib_grid',
    },
    fields: [
      {
        id: 'ribThickness',
        label: 'Rib Thickness',
        type: 'length',
        min: 1,
        max: 10,
        unit: 'mm',
        required: true,
        binding: { kind: 'pluginCommand', pluginId: 'acme-ribs', arg: 'ribThickness' },
      },
      {
        id: 'ribCount',
        label: 'Rib Count',
        type: 'number',
        min: 2,
        max: 20,
        step: 1,
        required: true,
        binding: { kind: 'pluginCommand', pluginId: 'acme-ribs', arg: 'ribCount' },
      },
      {
        id: 'style',
        label: 'Pattern Style',
        type: 'enum',
        options: [
          { value: 'hex', label: 'Hexagonal' },
          { value: 'ortho', label: 'Orthogonal' },
        ],
        binding: { kind: 'pluginCommand', pluginId: 'acme-ribs', arg: 'style' },
      },
      {
        id: 'targetFace',
        label: 'Target Face',
        type: 'selection',
        targetKind: 'face',
        required: true,
        binding: { kind: 'pluginCommand', pluginId: 'acme-ribs', arg: 'targetFace' },
      },
      {
        id: 'guideEdges',
        label: 'Guide Edges',
        type: 'selection',
        targetKind: 'edge',
        multiple: true,
        minCount: 1,
        maxCount: 4,
        required: true,
        binding: { kind: 'pluginCommand', pluginId: 'acme-ribs', arg: 'guideEdges' },
      },
    ],
  };

  const docWithPlugin = withDesignForms(
    {
      ...baseDoc,
      nodes: [...baseDoc.nodes, pluginNode as unknown as StudioDoc['nodes'][number]],
      nextId: 3,
    },
    [pluginForm],
  );

  // Prefill reads stored params & TopoKey selections verbatim
  const prefilled = prefillDesignForm(docWithPlugin, 'custom-rib-edit');
  assert.ok(prefilled);
  assert.equal(prefilled.featureId, 'n2');
  assert.equal(prefilled.values.ribThickness, 3);
  assert.equal(prefilled.values.ribCount, 4);
  assert.equal(prefilled.values.style, 'hex');
  assert.equal(prefilled.values.targetFace, 'n1.top');
  assert.deepEqual(prefilled.values.guideEdges, ['n1.side0|n1.top', 'n1.side1|n1.top']);

  // Partial edit: change ONLY `ribThickness` from 3 -> 5.5 via single Undo stack transaction
  let pluginStack = createCommandStack(docWithPlugin);
  const edited = applyDesignFormWithStack(pluginStack, 'custom-rib-edit', { ribThickness: 5.5 });
  assert.equal(edited.result.ok, true, edited.result.ok ? '' : edited.result.message);
  pluginStack = edited.stack;
  assert.equal(stackDepth(pluginStack).undo, 1);

  const afterNode = currentDoc(pluginStack).nodes[2] as unknown as typeof pluginNode;
  assert.equal(afterNode.params.ribThickness, 5.5);
  // Untouched params & TopoKey selections preserved verbatim!
  assert.equal(afterNode.params.ribCount, 4);
  assert.equal(afterNode.params.style, 'hex');
  assert.equal(afterNode.selections.targetFace, 'n1.top');
  assert.deepEqual(afterNode.selections.guideEdges, ['n1.side0|n1.top', 'n1.side1|n1.top']);

  // Single Undo reverts plugin re-edit completely; single Redo restores it
  const undonePlugin = undo(pluginStack);
  assert.equal((currentDoc(undonePlugin).nodes[2] as unknown as typeof pluginNode).params.ribThickness, 3);
  const redonePlugin = redo(undonePlugin);
  assert.equal((currentDoc(redonePlugin).nodes[2] as unknown as typeof pluginNode).params.ribThickness, 5.5);

  // CommandRegistry unified execution (`doc.set_parameter` inline + `doc.apply_design_form`)
  const cmdInline = cadCommandRegistry.execute({ doc: docWithForm }, 'doc.set_parameter', {
    input: 'rib_t = wall * 0.75',
  });
  assert.equal(cmdInline.ok, true);
  if (cmdInline.ok) {
    assert.equal(cmdInline.doc.parameters.rib_t, 2.25);
    assert.equal(cmdInline.doc.parameterExpressions?.rib_t, 'wall * 0.75');
  }

  const cmdForm = cadCommandRegistry.execute({ doc: docWithForm }, 'doc.apply_design_form', {
    formId: 'enclosure-params',
    values: { width: 75 },
  });
  assert.equal(cmdForm.ok, true);
  if (cmdForm.ok) {
    assert.equal(cmdForm.doc.parameters.width, 75);
  }

  // Direct helper coverage
  const listed = listDesignForms(docWithForm);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].form.id, 'enclosure-params');
  const directAssign = parseInlineParamDefinition('boss_d = 12 mm', { doc: baseDoc });
  assert.equal(directAssign.kind, 'assign');
  if (directAssign.kind === 'assign') {
    const appliedDirect = applyInlineParamDefinition(baseDoc, directAssign);
    assert.equal(appliedDirect.parameters.boss_d, 12);
  }
});

test('#3889 adversarial hardening: allowExistingUserParam with owned param updates cleanly, prototype/structural keys rejected, invalid regex & hidden prefill guarded', () => {
  const doc = makeParametricBoxDoc({ width: 40, d7: 10 });

  // 1. Owned param `d7` edited with existing user param `width = 25` and `allowExistingUserParam: true`
  // must return action='update' (NOT 'rename'!), and applyInlineParamDefinition must succeed without throwing.
  const updateExisting = parseInlineParamDefinition('width = 25', {
    doc,
    unitKind: 'linear',
    ownedParameterName: 'd7',
    allowExistingUserParam: true,
  });
  assert.equal(updateExisting.kind, 'assign');
  if (updateExisting.kind === 'assign') {
    assert.equal(updateExisting.action, 'update');
    assert.equal(updateExisting.renameFrom, undefined);
    const updatedDoc = applyInlineParamDefinition(doc, updateExisting);
    assert.equal(updatedDoc.parameters.width, 25);
    assert.equal(updatedDoc.parameters.d7, 10);
  }

  // 2. Prototype-pollution & ModelNode structural overwrite keys (`__proto__`, `constructor`, `prototype`, `kind`, `id`) refused!
  for (const badArg of ['__proto__', 'constructor', 'prototype', 'kind', 'id']) {
    const hostileArgForm: DesignFormDefinition = {
      id: 'hostile-arg',
      title: 'Hostile Arg',
      version: 1,
      fields: [
        {
          id: 'safe_field',
          label: 'Safe Field',
          type: 'text',
          binding: { kind: 'pluginCommand', arg: badArg },
        },
      ],
    };
    assert.ok(checkDesignForms([hostileArgForm]).length > 0, `expected checkDesignForms to reject arg="${badArg}"`);
    assert.equal(DesignFormsSchema.safeParse([hostileArgForm]).success, false, `expected Zod to reject arg="${badArg}"`);
  }
  for (const badId of ['__proto__', 'constructor', 'prototype']) {
    const hostileIdForm: DesignFormDefinition = {
      id: 'hostile-field-id',
      title: 'Hostile Field ID',
      version: 1,
      fields: [
        {
          id: badId,
          label: 'Bad',
          type: 'number',
          binding: { kind: 'parameter', parameter: 'width' },
        },
      ],
    };
    assert.ok(checkDesignForms([hostileIdForm]).length > 0, `expected checkDesignForms to reject field.id="${badId}"`);
    assert.equal(DesignFormsSchema.safeParse([hostileIdForm]).success, false, `expected Zod to reject field.id="${badId}"`);
  }

  // 3. Invalid regex pattern on an unvalidated form returns DESIGN_FORM_TEXT (never throws!)
  const badRegexForm: DesignFormDefinition = {
    id: 'bad-regex',
    title: 'Bad Regex',
    version: 1,
    fields: [
      {
        id: 'note',
        label: 'Note',
        type: 'text',
        pattern: '[unclosed',
        binding: { kind: 'pluginCommand', arg: 'note' },
      },
    ],
  };
  const regexRes = validateDesignFormValues(doc, badRegexForm, { note: 'hello' });
  assert.equal(regexRes.ok, false);
  if (!regexRes.ok) assert.equal(regexRes.issues[0].code, 'DESIGN_FORM_TEXT');

  // 4. Hidden field whose untouched prefilled parameter is out-of-range does NOT block editing visible fields!
  const hiddenForm: DesignFormDefinition = {
    id: 'hidden-guard',
    title: 'Hidden Guard',
    version: 1,
    fields: [
      {
        id: 'width',
        label: 'Width',
        type: 'length',
        min: 10,
        max: 100,
        required: true,
        binding: { kind: 'parameter', parameter: 'width' },
      },
      {
        id: 'hasDraft',
        label: 'Draft',
        type: 'boolean',
        defaultValue: false,
        binding: { kind: 'pluginCommand', arg: 'hasDraft' },
      },
      {
        id: 'draftDeg',
        label: 'Draft Angle',
        type: 'angle',
        min: 1,
        max: 15,
        visibleWhen: 'hasDraft == true',
        binding: { kind: 'parameter', parameter: 'draftDeg' },
      },
    ],
  };
  const docHiddenOutOfRange = withDesignForms(
    { ...makeSimpleRectBoxDoc({ width: 40, draftDeg: 0 }) },
    [hiddenForm],
  );
  const appliedHidden = applyDesignForm(docHiddenOutOfRange, 'hidden-guard', { width: 55 });
  assert.equal(appliedHidden.ok, true, appliedHidden.ok ? '' : appliedHidden.message);
  if (appliedHidden.ok) {
    assert.equal(appliedHidden.doc.parameters.width, 55);
  }
});

test('#4013 inlineParamApply: shared parameter inline def creates without global rename, and slot length / outline ang numeric edits update geometry', () => {
  // 1. Shared parameter `width = 40` referenced by BOTH sketch 0 and extrude 1:
  //    typing `h = 20 mm` on extrude 1.h MUST create `h = 20` and leave `width = 40` + sketch 0 untouched!
  const sharedDoc: StudioDoc = {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: { width: 40 },
    nodes: [
      { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [{ parameter: 'width' }, 30], id: 'n0' },
      { kind: 'extrude', sketch: 0, height: { parameter: 'width' }, id: 'n1' },
    ],
    outputs: { b1: { node: 1, side: 'solid' } },
    nextId: 2,
  };
  const sharedRes = applyInlineParamToFeatureField(sharedDoc, { feature: 1, field: 'h' }, 'h = 20 mm');
  assert.equal(sharedRes.ok, true, sharedRes.ok ? '' : sharedRes.error);
  if (sharedRes.ok) {
    assert.equal(sharedRes.action, 'create', 'shared param must trigger create, NOT global rename');
    assert.equal(sharedRes.parameterName, 'h');
    assert.equal(sharedRes.doc.parameters.width, 40, 'shared width parameter must remain 40');
    assert.equal(sharedRes.doc.parameters.h, 20);
    assert.deepEqual((sharedRes.doc.nodes[0] as Extract<SketchNode, { profile: 'rectangle' }>).max[0], { parameter: 'width' });
    assert.deepEqual((sharedRes.doc.nodes[1] as { height: unknown }).height, { parameter: 'h' });
  }

  // Exclusive parameter `d7` bound ONLY to extrude 1.h STILL renames `d7` -> `flange_h` cleanly!
  const exclusiveDoc: StudioDoc = {
    ...sharedDoc,
    parameters: { width: 40, d7: 12 },
    nodes: [
      { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [{ parameter: 'width' }, 30], id: 'n0' },
      { kind: 'extrude', sketch: 0, height: { parameter: 'd7' }, id: 'n1' },
    ],
  };
  const exclRes = applyInlineParamToFeatureField(exclusiveDoc, { feature: 1, field: 'h' }, 'flange_h = 18 mm');
  assert.equal(exclRes.ok, true, exclRes.ok ? '' : exclRes.error);
  if (exclRes.ok) {
    assert.equal(exclRes.action, 'rename');
    assert.equal(exclRes.renamedFrom, 'd7');
    assert.equal(Object.hasOwn(exclRes.doc.parameters, 'd7'), false);
    assert.equal(exclRes.doc.parameters.flange_h, 18);
  }

  // 2a. Slot `length` numeric literal edit updates `slot.a` / `slot.b` distance AND solved loop segments to 40 mm
  const a0: [number, number] = [10, 5];
  const b0: [number, number] = [30, 5];
  const slotDoc: StudioDoc = {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: { slot_len: 20 },
    nodes: [
      {
        kind: 'sketch',
        profile: 'loop',
        segments: slotSegments(a0, b0, 4),
        slot: { a: a0, b: b0, r: 4, expressions: { length: 'slot_len' } },
        id: 'n0',
      },
      { kind: 'extrude', sketch: 0, height: 10, id: 'n1' },
    ],
    outputs: { b1: { node: 1, side: 'solid' } },
    nextId: 2,
  };
  const slotRes = applyInlineParamToSketchDimension(slotDoc, { sketch: 0, dimKey: 'length' }, '40 mm');
  assert.equal(slotRes.ok, true, slotRes.ok ? '' : slotRes.error);
  if (slotRes.ok) {
    assert.equal(slotRes.action, 'number');
    const nextSk = slotRes.doc.nodes[0] as Extract<SketchNode, { profile: 'loop' }>;
    assert.ok(nextSk.slot);
    const updatedLen = Math.hypot(nextSk.slot.b[0] - nextSk.slot.a[0], nextSk.slot.b[1] - nextSk.slot.a[1]);
    assert.ok(Math.abs(updatedLen - 40) < 1e-6, `expected slot length 40 mm, got ${updatedLen}`);
    assert.equal(nextSk.slot.expressions?.length, undefined);
    // Verify loop geometry actually updated (x span is length + 2*r = 48 mm)
    const segXs = nextSk.segments.map(s => Number(s.start[0]));
    const lineSpan = Math.max(...segXs) - Math.min(...segXs);
    assert.ok(Math.abs(lineSpan - 40) < 1e-3, `expected slot straight segment span 40 mm, got ${lineSpan}`);
  }

  // 2b. Outline `ang0_1` numeric literal edit solves the 45° angle constraint and updates geometry;
  //     unsupported outline dimKey refuses with PARAMETER_UNBINDABLE (never silent ok:true!)
  const triDoc: StudioDoc = {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: { a0: 60 },
    nodes: [
      {
        kind: 'sketch',
        profile: 'polygon',
        points: [[0, 0], [20, 0], [10, 17.320508075688775]],
        outline: {
          points: [[0, 0], [20, 0], [10, 17.320508075688775]],
          bulges: [0, 0, 0],
          lengths: { 0: 20, 1: 20 },
          hv: { h: [0], v: [] },
          rules: [{ kind: 'angle', a: 0, b: 1, value: 60 }],
          expressions: { ang0_1: 'a0' },
        },
        id: 'n0',
      },
    ],
    outputs: {},
    nextId: 1,
  };
  const angRes = applyInlineParamToSketchDimension(triDoc, { sketch: 0, dimKey: 'ang0_1' }, '45 deg');
  assert.equal(angRes.ok, true, angRes.ok ? '' : angRes.error);
  if (angRes.ok) {
    const nextSk = angRes.doc.nodes[0] as Extract<SketchNode, { profile: 'polygon' }>;
    const angleRule = nextSk.outline?.rules?.find(r => r.kind === 'angle' && r.a === 0 && r.b === 1);
    assert.ok(angleRule && angleRule.kind === 'angle' && Math.abs(angleRule.value - 45) < 1e-6);
    assert.equal(nextSk.outline?.expressions?.ang0_1, undefined);
  }
  const badKeyRes = applyInlineParamToSketchDimension(triDoc, { sketch: 0, dimKey: 'nonexistent_dim' }, '25 mm');
  assert.equal(badKeyRes.ok, false);
  if (!badKeyRes.ok) assert.equal(badKeyRes.code, 'PARAMETER_UNBINDABLE');
});

test('#4010 designForms: rejects ReDoS text.pattern, enforces default 4096-char cap, and blocks params/selections pluginCommand args', () => {
  const doc = makeSimpleRectBoxDoc({ width: 40 });

  // 1. Catastrophic-backtracking ReDoS patterns & lookarounds/backrefs rejected by checkDesignForms, Zod, and validateDesignFormValues
  const unsafePatterns = [
    '^(a+)+$',
    '^(a*)*$',
    '^(a+)*b$',
    '^([a-zA-Z]+)+$',
    '^(a|aa)+$',
    '^(a{1,5}){1,5}$',
    '^(a?){30}a{30}$',
    '^.*.*c$',
    '^([a-z]+)\\1$',
    '^(?=a+b)a+c$',
    '^a{1,500}$',
  ];
  for (const pat of unsafePatterns) {
    const form: DesignFormDefinition = {
      id: 'redos-form',
      title: 'ReDoS Form',
      version: 1,
      fields: [
        {
          id: 'code',
          label: 'Code',
          type: 'text',
          pattern: pat,
          binding: { kind: 'pluginCommand', arg: 'code' },
        },
      ],
    };
    assert.ok(checkDesignForms([form]).length > 0, `checkDesignForms must reject unsafe pattern ${pat}`);
    assert.equal(DesignFormsSchema.safeParse([form]).success, false, `Zod must reject unsafe pattern ${pat}`);
    const valRes = validateDesignFormValues(doc, form, { code: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaa!' });
    assert.equal(valRes.ok, false, `validateDesignFormValues must reject unsafe pattern ${pat}`);
    if (!valRes.ok) assert.equal(valRes.issues[0].code, 'DESIGN_FORM_TEXT');
  }

  // Safe real-world patterns still pass cleanly
  const safeForm: DesignFormDefinition = {
    id: 'safe-text',
    title: 'Safe Text',
    version: 1,
    fields: [
      {
        id: 'code',
        label: 'Part Code',
        type: 'text',
        pattern: '^[A-Z]{2,4}-[0-9]{1,8}(\\.[0-9]+)?$',
        binding: { kind: 'pluginCommand', arg: 'code' },
      },
    ],
  };
  assert.deepEqual(checkDesignForms([safeForm]), []);
  assert.equal(DesignFormsSchema.safeParse([safeForm]).success, true);
  assert.equal(validateDesignFormValues(doc, safeForm, { code: 'BRK-1042.5' }).ok, true);

  // 2. Oversized text input (> 4096 chars) is rejected even when field.maxLength is omitted!
  const unboundedTextForm: DesignFormDefinition = {
    id: 'unbounded-text',
    title: 'Unbounded Text',
    version: 1,
    fields: [
      {
        id: 'note',
        label: 'Note',
        type: 'text',
        pattern: '^[a-z]+$',
        binding: { kind: 'pluginCommand', arg: 'note' },
      },
    ],
  };
  const hugeRes = validateDesignFormValues(doc, unboundedTextForm, { note: 'a'.repeat(5000) });
  assert.equal(hugeRes.ok, false);
  if (!hugeRes.ok) assert.equal(hugeRes.issues[0].code, 'DESIGN_FORM_TEXT');

  // 3. Reserved container keys `params` and `selections` are rejected on pluginCommand binding
  for (const forbiddenArg of ['params', 'selections']) {
    const badArgForm: DesignFormDefinition = {
      id: 'bad-arg',
      title: 'Bad Arg',
      version: 1,
      fields: [
        {
          id: 'f1',
          label: 'Field',
          type: 'text',
          binding: { kind: 'pluginCommand', arg: forbiddenArg },
        },
      ],
    };
    assert.ok(checkDesignForms([badArgForm]).length > 0, `checkDesignForms must reject arg="${forbiddenArg}"`);
    assert.equal(DesignFormsSchema.safeParse([badArgForm]).success, false, `Zod must reject arg="${forbiddenArg}"`);
  }
});

test('#4009 visibleWhen & selection validation: tight subtraction width-wall > 10 works and empty/vertex TopoKey bypasses are blocked', () => {
  // 1. visibleWhen subtraction without spaces (`width-wall > 10`, `width-10 > 0`) & parameter rename rewriting
  assert.equal(evaluateVisibleWhen('width-wall > 10', { width: 40, wall: 5 }), true);
  assert.equal(evaluateVisibleWhen('width-wall > 10', { width: 12, wall: 5 }), false);
  assert.equal(evaluateVisibleWhen('width-10 > 0', { width: 15 }), true);
  assert.equal(evaluateVisibleWhen('width-10 > 0', { width: 8 }), false);
  assert.equal(rewriteVisibleWhenIdentifier('width-wall > 10', 'width', 'outer_w'), 'outer_w-wall > 10');
  assert.equal(rewriteVisibleWhenIdentifier('width-10 > 0', 'width', 'outer_w'), 'outer_w-10 > 0');

  // 2. Empty document (0 bodies/faces/edges/vertices/sketches) rejects nonexistent TopoKeys under validateTopology: true
  const emptyDoc: StudioDoc = {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: {},
    nodes: [],
    outputs: {},
    nextId: 0,
  };
  for (const kind of ['body', 'face', 'edge', 'vertex', 'sketch'] as const) {
    const selForm: DesignFormDefinition = {
      id: `sel-${kind}`,
      title: `Sel ${kind}`,
      version: 1,
      fields: [
        {
          id: 'pick',
          label: 'Pick',
          type: 'selection',
          targetKind: kind,
          required: true,
          binding: { kind: 'pluginCommand', arg: 'pick' },
        },
      ],
    };
    const res = validateDesignFormValues(emptyDoc, selForm, { pick: 'n99.missing' }, { validateTopology: true });
    assert.equal(res.ok, false, `empty doc must reject nonexistent ${kind} TopoKey`);
    if (!res.ok) assert.equal(res.issues[0].code, 'DESIGN_FORM_SELECTION');
  }

  // 3. Document with evaluated solid rejects bogus vertex key AND accepts real B-Rep vertex key
  const boxDoc = makeSimpleRectBoxDoc({ width: 40 });
  const vertexForm: DesignFormDefinition = {
    id: 'sel-vtx',
    title: 'Vertex Selection',
    version: 1,
    fields: [
      {
        id: 'corner',
        label: 'Corner Vertex',
        type: 'selection',
        targetKind: 'vertex',
        required: true,
        binding: { kind: 'pluginCommand', arg: 'corner' },
      },
    ],
  };
  const badVtx = validateDesignFormValues(boxDoc, vertexForm, { corner: 'bogus_vertex_key' }, { validateTopology: true });
  assert.equal(badVtx.ok, false);
  if (!badVtx.ok) assert.equal(badVtx.issues[0].code, 'DESIGN_FORM_SELECTION');

  const realBreps = partBreps(boxDoc);
  assert.ok(realBreps.length > 0 && realBreps[0].brep.vertices.length > 0);
  const realVertexId = realBreps[0].brep.vertices[0].id;
  const goodVtx = validateDesignFormValues(boxDoc, vertexForm, { corner: realVertexId }, { validateTopology: true });
  assert.equal(goodVtx.ok, true, goodVtx.ok ? '' : JSON.stringify(goodVtx.issues));
});
