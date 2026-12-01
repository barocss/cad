import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, rectanglePart, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluatePart } from '../src/engine/evaluate';
import { defaultDrawing } from '../src/drawing/types';
import { GROUPS, V1_OF } from '../src/chat/groups';
import { dispatchTool, TOOLS, type ChatState } from '../src/chat/tools';
import { validate, type JsonSchema } from '../src/chat/contract';
import {
  buildDynamicToolset,
  directToolName,
  DYNAMIC_TOOL_BUDGET_CHARS,
  inferWorkspaceMode,
  MODE_CORE_ACTIONS,
  resolveDynamicToolCall,
  WORKSPACE_MODES,
} from '../src/chat/dynamicToolset';

const evaluate = async (doc: StudioDoc) => evaluatePart(doc, 1);

test('dynamic toolset keeps every workspace mode strictly within the 15k-char tool contract budget', () => {
  for (const mode of WORKSPACE_MODES) {
    const set = buildDynamicToolset({ mode });
    const serialized = JSON.stringify(set.tools);
    assert.equal(set.mode, mode);
    assert.equal(set.chars, serialized.length);
    assert.ok(
      set.chars <= DYNAMIC_TOOL_BUDGET_CHARS,
      `${mode} mode exceeded 15k budget: ${set.chars} > ${DYNAMIC_TOOL_BUDGET_CHARS}`,
    );
    // All declared core actions for this mode should fit directly without dropping at the 15k budget.
    assert.deepEqual(set.directActions, [...MODE_CORE_ACTIONS[mode]], `${mode}: all core actions bound directly`);
    assert.ok(set.directActions.length >= 10, `${mode}: expected >=10 direct actions`);
    assert.ok(set.tools.some(t => t.name === 'describe'), `${mode}: describe tool retained for long-tail`);
  }
});

test('every workspace mode preserves 100% reachability across all 131+ v2 actions (direct + long-tail)', () => {
  const allActions = [...V1_OF.keys()].sort();
  for (const mode of WORKSPACE_MODES) {
    const set = buildDynamicToolset({ mode });
    const reachable = new Set<string>([...set.directActions, ...set.deferredActions]);
    assert.deepEqual([...reachable].sort(), allActions, `${mode}: every v2 action must be reachable`);
    // Direct and deferred sets are disjoint.
    for (const a of set.directActions) {
      assert.ok(!set.deferredActions.includes(a), `${mode}: ${a} should not be duplicated in deferred`);
    }
    // Every group wrapper enum contains only real actions of that group (and no directly-bound duplicates).
    for (const tool of set.tools) {
      if (tool.name in GROUPS && tool.name !== 'model' && tool.name !== 'describe') {
        const schema = tool.input_schema as { properties?: { action?: { enum?: string[] } }; required?: string[] };
        assert.deepEqual(schema.required, ['action']);
        const actions = schema.properties?.action?.enum ?? [];
        assert.ok(actions.length > 0, `${mode}: wrapper ${tool.name} has non-empty enum`);
        for (const a of actions) {
          assert.ok(a in GROUPS[tool.name].actions, `${mode}: ${tool.name}.${a} exists`);
          assert.ok(!set.directActions.includes(`${tool.name}.${a}`), `${mode}: ${tool.name}.${a} moved to direct`);
        }
      }
    }
  }
});

test('direct action schemas expose exact handler parameter properties and required fields without describe', () => {
  const modelSet = buildDynamicToolset({ mode: 'model' });
  const editTool = modelSet.tools.find(t => t.name === 'features__edit')!;
  assert.ok(editTool, 'features__edit is directly bound in model mode');
  const editSchema = editTool.input_schema as JsonSchema;
  const origEdit = TOOLS.find(t => t.name === 'edit_feature')!.input_schema as JsonSchema;
  assert.deepEqual(Object.keys(editSchema.properties ?? {}).sort(), Object.keys(origEdit.properties ?? {}).sort());
  assert.deepEqual(editSchema.required, origEdit.required);
  assert.equal(editSchema.additionalProperties, false);
  // Valid call matches schema directly; invalid argument rejected by schema.
  assert.deepEqual(validate(editSchema, { index: 1, values: { h: 12 } }), []);
  assert.ok(validate(editSchema, { index: 1, bogus: 123 }).length > 0);

  const cmdTool = modelSet.tools.find(t => t.name === 'features__command')!;
  const cmdSchema = cmdTool.input_schema as JsonSchema;
  const origCmd = TOOLS.find(t => t.name === 'run_command')!.input_schema as JsonSchema;
  assert.deepEqual(cmdSchema.required, ['command']);
  assert.deepEqual(cmdSchema.properties?.command?.enum, origCmd.properties?.command?.enum);

  // Drawing mode binds drawing.dimensions directly, while leaving huge drawing.set (16k schema) behind describe.
  const drawingSet = buildDynamicToolset({ mode: 'drawing' });
  assert.ok(drawingSet.directActions.includes('drawing.dimensions'));
  assert.ok(drawingSet.directActions.includes('drawing.stack'));
  assert.ok(drawingSet.deferredActions.includes('drawing.set'), 'drawing.set stays behind describe');
  const dimTool = drawingSet.tools.find(t => t.name === 'drawing__dimensions')!;
  assert.ok(dimTool);
  assert.ok('sheet' in ((dimTool.input_schema as JsonSchema).properties ?? {}));

  // Assembly mode binds assembly.add_mate directly with exact a/b/kind required fields.
  const asmSet = buildDynamicToolset({ mode: 'assembly' });
  const mateTool = asmSet.tools.find(t => t.name === 'assembly__add_mate')!;
  assert.ok(mateTool);
  assert.deepEqual((mateTool.input_schema as JsonSchema).required, ['kind', 'a', 'b']);
  assert.ok(asmSet.deferredActions.includes('assembly.export_urdf') === false);
  assert.ok(asmSet.deferredActions.includes('assembly.urdf'), 'long-tail robot urdf stays deferred');
});

test('resolveDynamicToolCall maps direct and group calls identically into cad-model dispatchTool', async () => {
  const doc = rectanglePart(40, 20, 10);
  const built = await evaluate(doc);
  assert.ok(built.ok);
  const state: ChatState = { doc, bodies: built.bodies };

  const directRes = resolveDynamicToolCall(directToolName('features', 'edit'), { index: 1, values: { h: 16 } });
  assert.ok(directRes);
  assert.equal(directRes.isDirect, true);
  assert.equal(directRes.group, 'features');
  assert.equal(directRes.action, 'edit');
  assert.equal(directRes.v1Name, 'edit_feature');
  assert.deepEqual(directRes.v2Args, { action: 'edit', index: 1, values: { h: 16 } });

  const outDirect = await dispatchTool(state, directRes.group, directRes.v2Args, evaluate);
  const outGroup = await dispatchTool(state, 'features', { action: 'edit', index: 1, values: { h: 16 } }, evaluate);
  assert.equal(outDirect.isError, false);
  assert.deepEqual(outDirect.state.doc.nodes, outGroup.state.doc.nodes);

  // Standard group call still resolves through resolveDynamicToolCall.
  const groupRes = resolveDynamicToolCall('query', { action: 'measure', a: 'n1.top' });
  assert.ok(groupRes);
  assert.equal(groupRes.isDirect, false);
  assert.equal(groupRes.v1Name, 'measure');
  assert.equal(resolveDynamicToolCall('describe', { tool: 'query' }), null);
  assert.equal(resolveDynamicToolCall('unknown__nope', {}), null);
});

test('inferWorkspaceMode detects assembly, drawing, sketch, and model documents and respects explicit overrides', () => {
  const plate = rectanglePart(20, 20, 5);
  assert.equal(inferWorkspaceMode(plate), 'model');
  assert.equal(inferWorkspaceMode(plate, 'drawing'), 'drawing');

  const sketchDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] });
  assert.equal(inferWorkspaceMode(sketchDoc), 'sketch');

  const drawingDoc: StudioDoc = {
    ...plate,
    drawing: {
      ...defaultDrawing(),
      dimensions: [{ id: 'd1', view: 'front', kind: 'radius', edge: 'n1.side0|n1.side1', near: [0, 0, 0], place: [0, 0] }],
    },
  };
  assert.equal(inferWorkspaceMode(drawingDoc), 'drawing');

  const asmDoc: StudioDoc = {
    ...plate,
    instances: [{ id: 'p1', name: 'Pin', doc: plate, position: [0, 0, 0], rotation: [0, 0, 0] }],
  };
  assert.equal(inferWorkspaceMode(asmDoc), 'assembly');
});

test('custom tighter budget gracefully degrades lowest-priority direct tools back to wrappers', () => {
  const tight = buildDynamicToolset({ mode: 'model', budgetChars: 6500 });
  assert.ok(tight.chars <= 6500, `tight budget respected: ${tight.chars}`);
  assert.ok(tight.directActions.length < MODE_CORE_ACTIONS.model.length);
  // All actions still reachable!
  assert.equal(tight.directActions.length + tight.deferredActions.length, V1_OF.size);
});
