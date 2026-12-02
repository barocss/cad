import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { withNode, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import { analyzeRemoveHistory, applyRemoveHistory, commands, describeChange, findBodyForFeatureNode, removeHistoryCommand, type Ctx } from '@barocss/cad-model/app';
import { createCommandStack, applyCommand, undo, redo } from '@barocss/cad-model/doc';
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
