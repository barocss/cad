import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { prefixDoc, rectanglePart, withNode, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc, findParameterUsages } from '@barocss/cad-model/engine';
import { BodyBrowserRows } from '../src/ui/BodyBrowserRows';
import { SketchBrowserRows } from '../src/ui/BrowserGeometryRows';
import { FeatureHistoryBar } from '../src/ui/FeatureHistoryBar';
import { ParametersPanel, parameterUses, renameParameter } from '../src/ui/ParametersPanel';
import { createStudioParameterActions } from '../src/app/studioParameterActions';

function parametricDoc(): { doc: StudioDoc; bodies: ReturnType<typeof evaluateDoc> extends { ok: true; bodies: infer B } ? B : never } {
  let doc: StudioDoc = {
    ...rectanglePart(40, 20, 22),
    parameters: { W: 40, H: 20, RibH: 22 },
    parameterExpressions: {
      H: 'W * 0.5',
      RibH: 'H + 2',
    },
  };
  doc = {
    ...doc,
    nodes: [
      { kind: 'sketch', id: 'n0', profile: 'rectangle', min: [0, 0], max: [{ parameter: 'W' }, { parameter: 'H' }] },
      { kind: 'extrude', id: 'n1', sketch: 0, height: { parameter: 'RibH' } },
    ],
  };
  doc = withNode(doc, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [10, 10], radius: 3 });
  doc = prefixDoc(doc, doc.nodes.length);
  const res = evaluateDoc(doc, doc.nodes.length);
  assert.ok(res.ok, res.ok ? '' : JSON.stringify(res.error));
  return { doc, bodies: res.bodies as never };
}

test('#1332 ParametersPanel renders Used by direct/transitive readers, highlight-all trigger, expression pills, filter, and batch toggle', () => {
  const { doc, bodies } = parametricDoc();
  const reportW = findParameterUsages(doc, 'W');

  const html = renderToStaticMarkup(createElement(ParametersPanel, {
    doc,
    bodies,
    selectedParameter: 'W',
    highlightedReaders: {
      parameter: 'W',
      nodeIndices: reportW.affectedNodeIndices,
      instanceIds: reportW.affectedInstanceIds,
      bodyKeys: reportW.affectedBodyKeys,
    },
    onChange() {},
    onError() {},
    onClose() {},
  }));

  // Filter input & optional batch toggle present
  assert.match(html, /aria-label="Filter parameters"/);
  assert.match(html, /aria-label="Apply all edits together"/);

  // Formula pills rendered for derived parameters
  assert.match(html, /= W \* 0\.5/);
  assert.match(html, /= H \+ 2/);

  // Used by popover for W displays both Direct & Transitive counts and chips plus Highlight all button
  assert.match(html, /aria-label="Used by references for W"/);
  assert.match(html, /aria-label="Highlight all readers of W"/);
  assert.match(html, /data-reader-scope="direct"/);
  assert.match(html, /data-reader-scope="transitive"/);
  assert.match(html, /via H/);
  assert.match(html, /via H → RibH/);
  assert.match(html, /param-used-chip is-highlighted/);
  assert.match(html, /param-select-all-btn is-active/);

  // Backward-compatible re-exports intact
  assert.equal(typeof parameterUses, 'function');
  assert.equal(typeof renameParameter, 'function');
});

test('#1332 BodyBrowserRows, SketchBrowserRows, and FeatureHistoryBar highlight reader nodes', () => {
  const { doc, bodies } = parametricDoc();
  const reportW = findParameterUsages(doc, 'W');
  const noop = () => {};

  const bodyHtml = renderToStaticMarkup(createElement(BodyBrowserRows, {
    model: { doc, evaluated: doc, namesDoc: doc, bodies, fresh: true, busy: false },
    selection: { faces: [], edges: [], bodies: [0] },
    rows: {
      expanded: reportW.affectedBodyKeys.slice(),
      setExpanded: noop as never,
      renaming: null,
      setRenaming: noop as never,
      editNode: null,
      setRowHover: noop as never,
      highlightedNodes: reportW.affectedNodeIndices,
    },
    changes: {
      commit: () => true,
      commitVisibility: () => true,
      setSelection: noop as never,
      setDirectSel: noop as never,
      setInstanceSel: noop as never,
      editFeature: noop,
      rememberFocus: noop,
      editRepair: async () => {},
    },
  }));
  assert.match(bodyHtml, /ol-row sel has-param-reader/);
  assert.match(bodyHtml, /data-node-index="1"[^>]*data-param-reader="true"[^>]*param-reader-highlight/);

  const sketchHtml = renderToStaticMarkup(createElement(SketchBrowserRows, {
    indices: [0],
    selected: [0],
    highlightedIndices: [0],
    onPick: noop,
  }));
  assert.match(sketchHtml, /data-node-index="0"[^>]*data-param-reader="true"[^>]*param-reader-highlight/);

  const historyHtml = renderToStaticMarkup(createElement(FeatureHistoryBar, {
    doc,
    selection: { faces: [], edges: [], bodies: [0] },
    editNode: null,
    highlightedNodeIndices: reportW.affectedNodeIndices,
    marker: null,
    source: { innerSteps: new Set<number>(), freeSketches: [] },
    layout: {
      historyBar: { current: null },
      historyRows: false,
      setHistoryRows: noop as never,
      historyLabels: true,
      setHistoryLabels: noop as never,
      historyHidden: 0,
    },
    actions: {
      pickProfile: noop,
      openHistorySketch: noop,
      setMarker: noop as never,
      setHistoryMenu: noop as never,
      openHistoryFeature: noop,
      rememberFocus: noop,
      takeFocus: () => null,
    },
  }));
  assert.match(historyHtml, /data-node-index="1"[^>]*data-param-reader="true"[^>]*param-reader-highlight/);
});

test('#1332 studioParameterActions passes parameterExpressions and strips empty formula maps', () => {
  const { doc, bodies } = parametricDoc();
  const staged: unknown[] = [];
  const actions = createStudioParameterActions({
    model: { doc, evaluated: doc, bodies, fresh: true, massReady: true, hasReferenceProblems: false },
    owner: {
      scope: {},
      document: () => doc,
      work: () => ({ scope: {}, run: null } as never),
      showingVariant: () => false,
    },
    edit: { current: null, nextRequest: () => 1, stage: e => staged.push(e) },
    evidence: { restoreAccepted() {}, retainAcceptedBodies() {}, discardUninstalled() {} },
    canChangeDocument: () => true,
    commit() {},
    notice() {},
  });

  actions.submit({
    parameters: { W: 50, H: 25, RibH: 27 },
    nodes: doc.nodes,
    configurations: doc.configurations,
    parameterExpressions: { H: 'W * 0.5', RibH: 'H + 2' },
  });
  assert.equal(staged.length, 1);
  assert.deepEqual((staged[0] as { next: StudioDoc }).next.parameterExpressions, { H: 'W * 0.5', RibH: 'H + 2' });

  actions.submit({
    parameters: { W: 50, H: 25, RibH: 27 },
    nodes: doc.nodes,
    configurations: doc.configurations,
    parameterExpressions: undefined,
  });
  assert.equal(staged.length, 2);
  assert.equal((staged[1] as { next: StudioDoc }).next.parameterExpressions, undefined);
  assert.equal(Object.hasOwn((staged[1] as { next: StudioDoc }).next, 'parameterExpressions'), false);
});
