import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import {
  applyCommand,
  createCommandStack,
  encodeStudioFile,
  readStudioFile,
  redo,
  undo,
  withNode,
  type StudioDoc,
} from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import { analyzeRemoveHistory, applyRemoveHistory, commands, describeChange, findBodyForFeatureNode, removeHistoryCommand, type Ctx } from '@barocss/cad-model/app';
import { checkSpec, isCurrentRequirement, requirementEvidenceOf, runTool } from '@barocss/cad-model/chat';
import { launchStudioCommand } from '../src/app/studioCommandLaunch';
import type { StudioNotice } from '../src/app/studioNotice';
import { CAD_ICONS } from '../src/ui/cadIcons';
import { commandIconName } from '../src/ui/commandIcons';
import { iconFor } from '../src/ui/featureIcon';
import { BodyBrowserRows } from '../src/ui/BodyBrowserRows';
import { ContextMenu } from '../src/ui/ContextMenu';
import { FeatureHistoryBar } from '../src/ui/FeatureHistoryBar';

function makeMultiFeatureDoc() {
  let doc: StudioDoc = {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: {},
    nodes: [],
    outputs: {},
    nextId: 0,
  };
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
  doc = withNode(doc, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [20, 15], radius: 4, face: 'n1.top' });
  doc = { ...doc, bodies: { b1: { name: 'Plate', color: '#3b82f6' } } };
  const ev = evaluateDoc(doc, doc.nodes.length);
  assert.ok(ev.ok, ev.ok ? '' : JSON.stringify(ev.error));
  return { doc, bodies: ev.bodies };
}

test('Studio icons, Palette, BodyBrowserRows, and ContextMenu support Remove History & base-feature', () => {
  assert.ok(commands.includes(removeHistoryCommand));
  assert.equal(commandIconName('remove-history', 'fallback'), 'cad-remove-history');
  assert.equal(iconFor({ kind: 'base-feature', name: 'Plate', brep: {} as never }), 'cad-remove-history');
  assert.ok(Object.hasOwn(CAD_ICONS, 'cad-remove-history'));

  const { doc, bodies } = makeMultiFeatureDoc();
  const ctx: Ctx = { doc, bodies, selection: { faces: [], edges: [], bodies: [0] } };

  // ContextMenu / Palette eligible commands expose Remove History for multi-feature body and hide it after freeze
  assert.equal(removeHistoryCommand.available(ctx).ok, true);
  assert.ok(commands.some(c => c.id !== 'measure' && !c.place && c.available(ctx).ok && c.id === 'remove-history'));
  assert.ok(findBodyForFeatureNode(doc, bodies, 2).ok);
  const triggerHtml = renderToStaticMarkup(createElement(ContextMenu, {
    at: { x: 100, y: 100 },
    ctx,
    title: 'PLATE',
    actions: [],
    onRun() {},
    onClose() {},
    commands: true,
  }));
  assert.match(triggerHtml, /menu-anchor/);

  // Rollback marker guard in launchStudioCommand refuses cleanly without crashing
  const notices: StudioNotice[] = [];
  let immediateDoc: StudioDoc | null = null;
  const blockedByMarker = launchStudioCommand(removeHistoryCommand, undefined, {
    model: { doc, evaluated: doc, ctx, selection: ctx.selection, bodies, unavailable: false, fresh: true, busy: false, nativeVertexReady: true, hasPlacedSelection: false },
    owner: { begin: () => 1, canChangeDocument: () => true, canUseEarlierCut: () => false, cutIntent: () => null, canStartLinkedInset: () => false },
    view: { closePalette() {}, closeWorkspaceDrafts() {}, notice: n => notices.push(n), clearInputNotice() {} },
    entry: {
      derived: (() => ({})) as never, switchHeldCage: () => false, sketch() {}, sketch3D() {}, steps() {}, cut() {}, interference() {},
      cage() {}, measureReady: () => false, measure() {}, immediate: next => { immediateDoc = next; }, feature: (() => ({})) as never, select() {}, activate() {},
    },
  });
  assert.equal(blockedByMarker, false);
  assert.equal(immediateDoc, null);
  assert.match(notices[0]?.title ?? '', /Remove History/);

  // Normal launch runs immediate command synchronously into single base-feature doc
  const launched = launchStudioCommand(removeHistoryCommand, undefined, {
    model: { doc, evaluated: doc, ctx, selection: ctx.selection, bodies, unavailable: false, fresh: true, busy: false, nativeVertexReady: true, hasPlacedSelection: false },
    owner: { begin: () => 2, canChangeDocument: () => true, canUseEarlierCut: () => true, cutIntent: () => null, canStartLinkedInset: () => true },
    view: { closePalette() {}, closeWorkspaceDrafts() {}, notice: n => notices.push(n), clearInputNotice() {} },
    entry: {
      derived: (() => ({})) as never, switchHeldCage: () => false, sketch() {}, sketch3D() {}, steps() {}, cut() {}, interference() {},
      cage() {}, measureReady: () => false, measure() {}, immediate: next => { immediateDoc = next; }, feature: (() => ({})) as never, select() {}, activate() {},
    },
  });
  assert.equal(launched, true);
  assert.equal(immediateDoc!.nodes.length, 1);
  assert.equal(immediateDoc!.nodes[0].kind, 'base-feature');

  // Collapse via Remove History -> single base-feature + single-step undo/redo + already-base hides Remove History
  let stack = createCommandStack(doc);
  stack = applyCommand(stack, cur => applyRemoveHistory(cur, bodies, 0), 'Remove History');
  assert.equal(describeChange(doc, stack.present), 'Remove History');

  const frozenDoc = stack.present;
  const frozenEval = evaluateDoc(frozenDoc, frozenDoc.nodes.length);
  assert.ok(frozenEval.ok);
  const frozenAnalysis = analyzeRemoveHistory(frozenDoc, frozenEval.bodies[0].ref!, frozenEval.bodies[0].family);
  assert.equal(frozenAnalysis.ok, false);
  if (!frozenAnalysis.ok) assert.equal(frozenAnalysis.code, 'REMOVE_HISTORY_ALREADY_BASE');

  const noop = () => {};
  const frozenBrowserHtml = renderToStaticMarkup(createElement(BodyBrowserRows, {
    model: { doc: frozenDoc, evaluated: frozenDoc, namesDoc: frozenDoc, bodies: frozenEval.bodies, fresh: true, busy: false },
    selection: { faces: [], edges: [], bodies: [0] },
    rows: { expanded: [frozenEval.bodies[0].key], setExpanded: noop as never, renaming: null, setRenaming: noop as never, editNode: null, setRowHover: noop as never },
    changes: {
      commit: () => true,
      commitVisibility: () => true,
      setSelection: noop as never,
      setDirectSel: noop as never,
      setInstanceSel: noop as never,
      editFeature: noop,
      openBodyMenu: noop,
      rememberFocus: noop,
      editRepair: async () => {},
    },
  }));
  assert.match(frozenBrowserHtml, /Plate/);
  assert.match(frozenBrowserHtml, /Base feature/);

  // FeatureHistoryBar renders frozen Base feature pill cleanly
  const frozenBarHtml = renderToStaticMarkup(createElement(FeatureHistoryBar, {
    doc: frozenDoc,
    selection: { faces: [], edges: [], bodies: [0] },
    editNode: null,
    marker: null,
    source: { innerSteps: new Set<number>(), freeSketches: [] },
    layout: { historyBar: { current: null }, historyRows: false, setHistoryRows: noop as never, historyLabels: true, setHistoryLabels: noop as never, historyHidden: 0 },
    actions: { pickProfile: noop, openHistorySketch: noop, setMarker: noop, setHistoryMenu: noop, openHistoryFeature: noop, rememberFocus: noop, takeFocus: () => null },
  }));
  assert.match(frozenBarHtml, /Base feature|Plate/);
  const frozenCtx: Ctx = { doc: frozenDoc, bodies: frozenEval.bodies, selection: { faces: [], edges: [], bodies: [0] } };
  assert.equal(commands.some(c => c.id !== 'measure' && !c.place && c.available(frozenCtx).ok && c.id === 'remove-history'), false);

  // Single undo restores all original features
  stack = undo(stack);
  assert.equal(stack.present.nodes.length, 3);
  stack = redo(stack);
  assert.equal(stack.present.nodes.length, 1);
  assert.equal(stack.present.nodes[0].kind, 'base-feature');
});

test('Studio workflow preserves body-scoped Hard Spec, requirement evidence, undo/redo, and reopen across Remove History, and refuses unsafe rebinds', async () => {
  const evalFn = async (d: StudioDoc) => evaluateDoc(d, 1);
  const analyticVolume = 40 * 30 * 12 - Math.PI * 16 * 12;

  let doc: StudioDoc = {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: {},
    nodes: [],
    outputs: {},
    nextId: 0,
  };
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 12 });
  doc = withNode(doc, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [20, 15], radius: 4, face: 'n1.top' });

  const initialEval = evaluateDoc(doc, 1);
  assert.equal(initialEval.ok, true);
  assert.equal(initialEval.bodies.length, 1);
  assert.equal(initialEval.bodies[0].key, 'b2');

  const setOut = await runTool({ doc, bodies: initialEval.bodies }, 'set_requirements', {
    requirements: [
      { id: 'BODY_VOL', source: 'plate volume >= 13000', hard: true, check: { op: '>=', query: { fn: 'volume', body: 'b2' }, value: 13000 } },
      { id: 'DOC_VOL', source: 'doc volume >= 13000', hard: true, check: { op: '>=', query: { fn: 'volume' }, value: 13000 } },
    ],
  }, evalFn);
  assert.equal(setOut.isError, false, setOut.content);

  const preChecked = await runTool(setOut.state, 'check_spec', {}, evalFn);
  assert.equal(preChecked.isError, false, preChecked.content);
  assert.deepEqual(JSON.parse(preChecked.content).summary, { pass: 2, fail: 0, unknown: 0, hard_failing: 0 });
  assert.deepEqual(preChecked.state.policy?.passedHard, ['BODY_VOL', 'DOC_VOL']);

  // Commit through public runTool (run_command remove-history)
  const committed = await runTool(preChecked.state, 'run_command', {
    command: 'remove-history',
    bodies: ['b2'],
    values: {},
  }, evalFn);
  assert.equal(committed.isError, false, committed.content);
  assert.equal(committed.changed, true);
  assert.equal(committed.state.bodies[0].key, 'b3');
  assert.ok(Math.abs((committed.state.bodies[0].volume ?? 0) - analyticVolume) <= 1e-4);

  // checkSpec & requirementEvidenceOf both stay hard PASS under b3
  const specReport = await checkSpec(committed.state.doc, committed.state.bodies, evalFn);
  assert.deepEqual(specReport.summary, { pass: 2, fail: 0, unknown: 0, hard_failing: 0 });
  assert.deepEqual(specReport.unknowns, []);
  const evidence = await requirementEvidenceOf(committed.state.doc, 'base', evalFn);
  assert.ok(!('error' in evidence), 'error' in evidence ? evidence.error : '');
  const bodyRow = evidence.evidence.find(e => e.requirement?.id === 'BODY_VOL')!;
  assert.ok(bodyRow?.requirement);
  assert.equal(bodyRow.requirement.hard, true);
  assert.deepEqual(bodyRow.requirement.check, { op: '>=', query: { fn: 'volume', body: 'b3' }, value: 13000 });
  assert.equal(bodyRow.result.verdict, 'pass');
  assert.equal(isCurrentRequirement(bodyRow, 'base', evidence.revision), true);

  // Undo/Redo via Studio command stack preserves b2 <-> b3 binding
  let stack = createCommandStack(preChecked.state.doc);
  stack = applyCommand(
    stack,
    cur => removeHistoryCommand.build!({ doc: cur, bodies: initialEval.bodies, selection: { faces: [], edges: [], bodies: [0] } }, {}),
    'Remove history',
  );
  assert.deepEqual(stack.present.requirements![0].check, { op: '>=', query: { fn: 'volume', body: 'b3' }, value: 13000 });
  stack = undo(stack);
  assert.equal(stack.present.nodes.length, 3);
  assert.deepEqual(stack.present.requirements![0].check, { op: '>=', query: { fn: 'volume', body: 'b2' }, value: 13000 });
  stack = redo(stack);
  assert.equal(stack.present.nodes.length, 1);
  assert.deepEqual(stack.present.requirements![0].check, { op: '>=', query: { fn: 'volume', body: 'b3' }, value: 13000 });

  // Encode -> readStudioFile in fresh Studio session
  const reopened = await readStudioFile(encodeStudioFile(committed.state.doc));
  assert.ok(!('error' in reopened));
  const reopenedEval = evaluateDoc(reopened.doc, 1);
  assert.equal(reopenedEval.ok, true);
  assert.equal(reopenedEval.bodies[0].key, 'b3');
  const reopenedReport = await checkSpec(reopened.doc, reopenedEval.bodies, evalFn);
  assert.deepEqual(reopenedReport.summary, { pass: 2, fail: 0, unknown: 0, hard_failing: 0 });

  // Blocking requirement dependency refuses without altering doc/stack
  const unsafeDoc: StudioDoc = {
    ...preChecked.state.doc,
    requirements: [{ id: 'UNSAFE_HOLE_REF', source: 'hole by feature index', hard: true, check: { op: '==', query: { fn: 'hole_diameter', face: { feature: 2, role: 'side0' } }, value: 8 } }],
  };
  const unsafeAnalysis = analyzeRemoveHistory(unsafeDoc, initialEval.bodies[0].ref!, initialEval.bodies[0].family);
  assert.equal(unsafeAnalysis.ok, false);
  if (!unsafeAnalysis.ok) {
    assert.equal(unsafeAnalysis.code, 'REMOVE_HISTORY_DEPENDENCY');
    assert.ok(unsafeAnalysis.reason.includes('UNSAFE_HOLE_REF'));
  }
  assert.throws(
    () => applyRemoveHistory(unsafeDoc, initialEval.bodies, 0),
    (err: unknown) => {
      const e = err as { code?: string; message?: string };
      return e.code === 'REMOVE_HISTORY_DEPENDENCY' && (e.message ?? '').includes('UNSAFE_HOLE_REF');
    },
  );
  const blockedTool = await runTool({ doc: unsafeDoc, bodies: initialEval.bodies }, 'run_command', {
    command: 'remove-history',
    bodies: ['b2'],
    values: {},
  }, evalFn);
  assert.equal(blockedTool.isError, true);
  assert.equal(blockedTool.changed, false);
  assert.equal(blockedTool.state.doc, unsafeDoc);
  assert.match(JSON.parse(blockedTool.content).error, /UNSAFE_HOLE_REF/);
});
