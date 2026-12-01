import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { emptyDoc, rectanglePart, type ModelNode } from '@barocss/cad-model/engine/doc';
import { evaluateDoc } from '@barocss/cad-model/engine/evaluate';
import { emptyDirect, importSource } from '@barocss/cad-model/engine/direct';
import { UI_COPY_LIMITS } from '../src/ui/cadContract';
import { collectNodeEditorNotes } from '../src/ui/nodeEditorNotes';
import { NodeEditor } from '../src/ui/NodeEditor';
import { DirectPanel } from '../src/ui/DirectPanel';
import { TwoCurveRoles } from '../src/ui/TwoCurveRoles';
import { SelectionInspector } from '../src/ui/SelectionInspector';
import { ModelExportDialogs } from '../src/files/ModelExportDialogs';
import { StepExportPanel } from '../src/files/StepExportPanel';
import { buildExportMenuItems } from '../src/ui/ExportMenu';
import type { ModelExportController } from '../src/files/useModelExports';

test('collectNodeEditorNotes gathers pre-emptive rules by feature kind and active fields', () => {
  assert.deepEqual(collectNodeEditorNotes(undefined, new Set(), 0, 0), []);
  const splitNode = { kind: 'split', id: 's1', plane: 'xy', offset: 0 } as unknown as ModelNode;
  const splitLast = collectNodeEditorNotes(splitNode, new Set(), 1, 2);
  assert.equal(splitLast.length, 1);
  assert.equal(splitLast[0].id, 'split-sides');
  assert.doesNotMatch(splitLast[0].detail, /Output side:/);

  const splitMiddle = collectNodeEditorNotes(splitNode, new Set(), 0, 2);
  assert.match(splitMiddle[0].detail, /Output side:/);

  const circularNode = { kind: 'circular-pattern', id: 'cp1' } as unknown as ModelNode;
  const circularNotes = collectNodeEditorNotes(circularNode, new Set(['span']), 0, 1);
  assert.deepEqual(
    circularNotes.map(n => n.id),
    ['circular-spread-over', 'circular-axis-limit'],
  );

  const filletNode = { kind: 'fillet', id: 'f1', radii: [{ radius: 2 }, { radius: 3 }] } as unknown as ModelNode;
  const filletNotes = collectNodeEditorNotes(filletNode, new Set(['filletSection']), 0, 1);
  assert.deepEqual(
    filletNotes.map(n => n.id),
    ['fillet-constant-conversion', 'fillet-section'],
  );
});

test('NodeEditor quarantines editing rules inside collapsed AuditDisclosure', () => {
  const splitNode = {
    kind: 'split',
    id: 'split1',
    plane: 'xy',
    offset: 0,
    normal: [0, 0, 1],
    origin: [0, 0, 0],
  } as unknown as ModelNode;
  const html = renderToStaticMarkup(
    createElement(NodeEditor, {
      nodes: [splitNode],
      index: 0,
      onApply: () => {},
      onClose: () => {},
      parameters: {},
      onRefuse: () => {},
    }),
  );
  assert.match(html, /data-cad-audit-id="node-editor-notes"/);
  assert.doesNotMatch(html, /<details[^>]*\sopen(?:=|\s|>)/);
  const beforeDisclosure = html.slice(0, html.indexOf('<details'));
  assert.doesNotMatch(beforeDisclosure, /Negative and Positive follow the plane normal/);
});

test('DirectPanel and TwoCurveRoles collapse duplicate/surface/two-curve details into AuditDisclosure', () => {
  const direct = importSource(
    emptyDirect(),
    '@model two {version:0;length-unit:mm;' +
      '@curve #a {type:nurbs;degree:1;knots:[0,0,1,1];control-points:[[0,0,0],[10,0,0]];weights:[1,1];}' +
      '@curve #b {type:nurbs;degree:1;knots:[0,0,1,1];control-points:[[10,0,0],[20,0,0]];weights:[1,1];}' +
      '@surface #s {type:nurbs;degree-u:1;degree-v:1;knots-u:[0,0,1,1];knots-v:[0,0,1,1];control-points:[[[0,0,0],[0,10,0]],[[10,0,0],[10,10,0]]];weights:[[1,1],[1,1]];}' +
      '}',
    'Two',
  );
  const [c1, c2, surf] = direct.objects.map(o => o.id);

  const twoHtml = renderToStaticMarkup(
    createElement(TwoCurveRoles, { direct, ids: [c1, c2], onSelect: () => {} }),
  );
  assert.match(twoHtml, /data-cad-audit-id="two-curve-details"/);
  assert.doesNotMatch(twoHtml, /<details[^>]*\sopen(?:=|\s|>)/);
  const beforeTwoDisclosure = twoHtml.slice(0, twoHtml.indexOf('<details'));
  assert.doesNotMatch(beforeTwoDisclosure, /Ruled connects start to start/);
  assert.doesNotMatch(beforeTwoDisclosure, /Join requires exact endpoint equality/);

  const surfHtml = renderToStaticMarkup(
    createElement(DirectPanel, {
      direct,
      selected: [surf],
      onChange: () => {},
      onError: () => {},
      onHide: () => {},
      onThicken: () => {},
    }),
  );
  assert.match(surfHtml, /data-cad-audit-id="direct-duplicate-note"/);
  assert.match(surfHtml, /data-cad-audit-id="direct-surface-notes"/);
  for (const match of surfHtml.matchAll(/title="([^"]*)"/g)) {
    assert.ok(
      match[1].length <= UI_COPY_LIMITS.tooltipDescMaxChars,
      `DirectPanel title too long (${match[1].length}): ${match[1]}`,
    );
  }
});

test('SelectionInspector uses InfoTip for edge copy scope and keeps tooltips concise', () => {
  const doc = rectanglePart(20, 10, 5);
  const evaluated = evaluateDoc(doc, 1);
  assert.ok(evaluated.ok);
  const html = renderToStaticMarkup(
    createElement(SelectionInspector, {
      model: { doc, evaluated: doc, bodies: evaluated.bodies, fresh: true, busy: false, massReady: true },
      selection: { faces: [], edges: [{ body: 0, edge: 0 }], bodies: [] },
      materialSettings: { material: 'al6061', setMaterial: () => {} },
      display: { showBox: false, setShowBox: () => {}, inertiaAt: 'centre', setInertiaAt: () => {} },
      changes: {
        commit: () => true,
        setSelection: () => {},
        edgesToCurves: () => {},
        loadBendTable: async () => {},
        setFlatView: () => {},
        setCutListView: () => {},
        separate: () => {},
      },
      children: null,
    }),
  );
  assert.match(html, /data-cad-audit-id="native-edge-copy-scope"/);
  assert.doesNotMatch(html, /class="hint" id="native-edge-copy-scope"/);
  for (const match of html.matchAll(/data-tip-desc="([^"]*)"/g)) {
    assert.ok(
      match[1].length <= UI_COPY_LIMITS.tooltipDescMaxChars,
      `SelectionInspector data-tip-desc too long (${match[1].length}): ${match[1]}`,
    );
  }
});

test('ModelExportDialogs, StepExportPanel, and ExportMenu keep primary export views uncluttered', () => {
  const stlController = {
    stlAsk: true,
    stlQuality: 'automatic',
    stlBusy: false,
    stlLossHint: 'Mesh export does not include feature history.',
    stlTargets: [{ key: 'b1', name: 'Bracket', hidden: false, open: false, type: 'Solid', boundaries: '6 faces' }],
    stlCancelButton: { current: null },
    changeStlQuality: () => {},
    cancelStlExport: () => {},
    exportStl: async () => {},
  } as unknown as ModelExportController;
  const stlHtml = renderToStaticMarkup(createElement(ModelExportDialogs, { controller: stlController }));
  assert.match(stlHtml, /data-cad-audit-id="stl-export-targets"/);
  assert.doesNotMatch(stlHtml, /<details[^>]*\sopen(?:=|\s|>)/);
  const beforeStlDisclosure = stlHtml.slice(0, stlHtml.indexOf('<details'));
  assert.doesNotMatch(beforeStlDisclosure, /Native boundary counts are not STL mesh edge counts/);

  const cleanStepController = {
    stepPreview: {
      name: 'part',
      rootScope: 'all',
      meshes: 'auto',
      hasMeshes: false,
      stage: 'ready',
      profile: 'STEP AP214',
      losses: [],
      scope: { rootBodies: 1, hiddenRootBodies: 0, placedBodies: 0, occurrences: 0, excludedHiddenRootBodies: 0 },
    },
    clearStepAsk: () => {},
    exportStepFile: async () => {},
    downloadStep: () => {},
  } as unknown as ModelExportController;
  const cleanStepHtml = renderToStaticMarkup(createElement(StepExportPanel, { controller: cleanStepController }));
  assert.doesNotMatch(cleanStepHtml, /What this file leaves out/);
  assert.doesNotMatch(cleanStepHtml, /No additional losses reported/);
  assert.match(cleanStepHtml, /data-cad-audit-id="step-export-notes"/);
  assert.doesNotMatch(cleanStepHtml, /<details[^>]*\sopen(?:=|\s|>)/);

  const items = buildExportMenuItems({
    stl: () => {},
    threeMf: () => {},
    step: () => {},
    editableCopy: { run: async () => {}, disabled: false },
    iges: async () => {},
    urdf: { run: async () => {}, disabled: false },
    mjcf: { run: async () => {}, disabled: false },
  });
  for (const item of items) {
    assert.ok(item.description.length <= 32, `ExportMenu desc too long: ${item.description}`);
  }
  assert.ok(emptyDoc().nodes.length === 0);
});
