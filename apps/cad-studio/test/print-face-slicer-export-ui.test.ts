import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { part } from '@barocss/cad-model/api';
import type { Ctx, Selection } from '@barocss/cad-model/app';
import { rectanglePart } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import { setBodyPrintFace } from '@barocss/cad-model/mfg';
import { dispatchKey, type KeyboardBindings } from '../src/app/useStudioKeyboard';
import { ModelExportDialogs } from '../src/files/ModelExportDialogs';
import {
  SLICER_PRESETS,
  buildSlicerHandoffUri,
  DEFAULT_SLICER_HANDOFF_CONFIG,
  loadSlicerHandoffConfig,
  saveSlicerHandoffConfig,
  triggerSlicerProtocolUri,
} from '../src/files/slicerHandoff';
import type { ModelExportController } from '../src/files/useModelExports';
import { buildExportMenuItems } from '../src/ui/ExportMenu';
import { ManufactureWorkspacePanel } from '../src/ui/ManufactureWorkspacePanel';
import { SelectionInspector } from '../src/ui/SelectionInspector';
import { PrintPanel } from '../src/viewport/PrintPanel';

test('slicerHandoff presets, URI validation, persistence, and browser-safe trigger', () => {
  assert.deepEqual(SLICER_PRESETS.map(p => p.id), ['bambu-studio', 'orca-slicer', 'prusa-slicer', 'cura']);
  assert.equal(
    buildSlicerHandoffUri({ slicer: 'bambu-studio' }, 'bracket & clip.3mf'),
    'bambustudio://open?file=bracket%20%26%20clip.3mf',
  );
  assert.equal(
    buildSlicerHandoffUri({ slicer: 'orca-slicer', customScheme: 'javascript:alert(1)' }, 'part.3mf'),
    'orcaslicer://open?file=part.3mf',
  );
  const launched: string[] = [];
  assert.equal(triggerSlicerProtocolUri('prusaslicer://open?file=a.3mf', uri => launched.push(uri)), true);
  assert.deepEqual(launched, ['prusaslicer://open?file=a.3mf']);
  assert.equal(triggerSlicerProtocolUri('javascript:alert(1)', uri => launched.push(uri)), false);

  const mem = new Map<string, string>();
  const origStorage = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => { mem.set(k, v); },
    },
  });
  try {
    assert.deepEqual(loadSlicerHandoffConfig(), DEFAULT_SLICER_HANDOFF_CONFIG);
    saveSlicerHandoffConfig({ slicer: 'orca-slicer', format: '3mf', autoLaunchUri: true });
    assert.deepEqual(loadSlicerHandoffConfig(), { slicer: 'orca-slicer', format: '3mf', autoLaunchUri: true });
  } finally {
    if (origStorage === undefined) delete (globalThis as { localStorage?: Storage }).localStorage;
    else Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: origStorage });
  }
});

test('Ctrl+B / Cmd+B keyboard shortcut invokes bindings.printFace cleanly', () => {
  let calls = 0;
  const doc = rectanglePart(20, 10, 5);
  const bindings: KeyboardBindings = {
    dialog: { blocked: false, paletteOpen: false, openPalette() {}, closePalette() {}, openHelp() {}, dismissInspection: () => false },
    model: {
      doc, evaluated: doc, bodiesFor: doc, bodies: [], marker: null,
      clipboard: { current: null }, chatSelection: { current: null },
      selection: { faces: [], edges: [], bodies: [] }, directSelection: [],
      canChange: () => true, commit: () => true, commitDirect() {}, deleteSelection() {}, clearSelection() {}, fit() {}, notice() {},
    },
    drawing: false,
    save() {},
    replayHistory() {},
    command: { active: null, start() {}, apply() {}, cancel() {}, repeat() {} },
    sketch: { current: null, update() {}, finish() {}, cancelAction: () => false, applyAction: () => false },
    printFace: () => { calls++; },
    measurement: { active: false, canFocus: false, focus() {}, clear() {} },
    escape: { hasDirectCandidate: () => false, discardDirectCandidate() {}, invalidateProjection() {}, cancelSectionFacePick: () => false },
  };
  let prevented = false;
  dispatchKey({ key: 'b', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, isComposing: false, defaultPrevented: false, target: null, preventDefault() { prevented = true; } } as unknown as KeyboardEvent, bindings);
  assert.equal(calls, 1);
  assert.equal(prevented, true);

  dispatchKey({ key: 'B', ctrlKey: false, metaKey: true, altKey: false, shiftKey: false, isComposing: false, defaultPrevented: false, target: null, preventDefault() {} } as unknown as KeyboardEvent, bindings);
  assert.equal(calls, 2);
});

test('PrintPanel, SelectionInspector, ManufactureWorkspacePanel, ModelExportDialogs, and ExportMenu render Print Face, CFD STL, component 3MF, and Slicer UI', () => {
  const baseDoc = part('bracket')
    .box({ w: 30, d: 20, h: 8 })
    .hole(b => b.faces().facing('+z'), { d: 6, x: 15, y: 10 })
    .doc;
  const ev = evaluateDoc(baseDoc, 1);
  assert.ok(ev.ok);
  const body = ev.bodies[0];
  const planarFaceIdx = body.mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[0] > 0.99);
  const curvedFaceIdx = body.mesh.faces.findIndex(f => f.kind === 'curved');
  const updated = setBodyPrintFace(baseDoc, body, body.mesh.faces[planarFaceIdx]);
  assert.ok(!('error' in updated));

  const ctx: Ctx = { doc: updated.doc, bodies: ev.bodies, selection: { faces: [{ body: 0, face: planarFaceIdx }], edges: [], bodies: [] } };
  const panelHtml = renderToStaticMarkup(createElement(ManufactureWorkspacePanel, {
    tab: 'print',
    onTab() {},
    doc: updated.doc,
    bodies: ev.bodies,
    ctx,
    onStartCommand() {},
    print: {
      options: { layer: 0, printed: false, supports: false, direction: updated.direction },
      onOptions() {},
      onDirection() {},
      state: { stage: 'pending', count: 0, display: null },
      printFace: {
        activeFaces: [{ bodyKey: body.key, bodyName: 'Body 1', face: body.mesh.faces[planarFaceIdx].name, normal: [1, 0, 0] }],
        canApplySelection: true,
        selectedFaceLabel: body.mesh.faces[planarFaceIdx].name,
        onApplySelection() {},
        onReset() {},
      },
    },
    cam: {
      options: { setup: 0, progress: 0, cellPitch: 0.5 },
      onOptions() {},
      state: { stage: 'pending', count: 0, display: null },
    },
    exports: {
      threeMf() {},
      stl() {},
      threeMfObjectsMode: 'component',
      onThreeMfObjectsMode() {},
      threeMfEmbedThumbnail: true,
      onThreeMfEmbedThumbnail() {},
      slicer: {
        config: { slicer: 'orca-slicer', format: '3mf', autoLaunchUri: false },
        busy: false,
        lastHandoff: {
          slicer: 'orca-slicer',
          slicerLabel: 'OrcaSlicer',
          format: '3mf',
          fileName: 'bracket.3mf',
          uri: 'orcaslicer://open?file=bracket.3mf',
          orientedToBed: true,
          objectCount: 1,
          launchedUri: false,
          timestamp: 1,
        },
        fileName: 'bracket',
        onConfig() {},
        onSend() {},
      },
    },
    sheet: { hasSheetBody: false, openFlatPattern() {} },
    frame: { hasFrameBody: false, openCutList() {} },
    mould: { mapKind: null, hasPull: false, onMapKind() {} },
  }));

  assert.match(panelHtml, /Component \(multi-material\)/);
  assert.match(panelHtml, /Embed PNG thumbnail in 3MF/);
  assert.match(panelHtml, /Send to Slicer/);
  assert.match(panelHtml, /OrcaSlicer/);
  assert.match(panelHtml, /orcaslicer:\/\/open\?file=bracket\.3mf/);
  assert.match(panelHtml, /Prepared bracket\.3mf for OrcaSlicer/);
  assert.match(panelHtml, /Print Face \(Z=0\)/);
  assert.match(panelHtml, /Set Print Face/);

  const planarSel: Selection = { faces: [{ body: 0, face: planarFaceIdx }], edges: [], bodies: [] };
  const curvedSel: Selection = { faces: [{ body: 0, face: curvedFaceIdx }], edges: [], bodies: [] };
  const commonProps = {
    model: { doc: updated.doc, evaluated: updated.doc, bodies: ev.bodies, fresh: true, busy: false, massReady: true },
    materialSettings: { material: 'pla', setMaterial() {} },
    display: { showBox: false, setShowBox() {}, inertiaAt: 'centre' as const, setInertiaAt() {} },
    changes: {
      commit: () => true,
      setSelection() {},
      edgesToCurves() {},
      loadBendTable: async () => {},
      setFlatView() {},
      setCutListView() {},
      separate() {},
      printFace: { apply() {}, reset() {} },
    },
  };
  const planarInspectorHtml = renderToStaticMarkup(createElement(SelectionInspector, { ...commonProps, selection: planarSel, children: null }));
  const curvedInspectorHtml = renderToStaticMarkup(createElement(SelectionInspector, { ...commonProps, selection: curvedSel, children: null }));
  assert.match(planarInspectorHtml, /Z=0 bed/);
  assert.match(planarInspectorHtml, /aria-label="Reset body Print Face"/);
  assert.match(curvedInspectorHtml, /aria-label="Set face as Print Face" disabled=""/);

  const dialogHtml = renderToStaticMarkup(createElement(ModelExportDialogs, {
    controller: {
      stlAsk: true,
      stlQuality: '16',
      stlFormat: 'ascii-named-faces',
      stlOrientToBed: true,
      stlHasBedOrientation: true,
      stlTarget: 'all',
      stlUnit: 'm',
      stlBusy: false,
      stlLossHint: 'ASCII named-face solids',
      stlApproximation: null,
      stlTargets: [{ key: body.key, name: 'Bracket', hidden: false, open: false, type: 'Solid', boundaries: '7 faces' }],
      stlCancelButton: { current: null },
      changeStlQuality() {},
      changeStlFormat() {},
      changeStlOrientToBed() {},
      changeStlTarget() {},
      changeStlUnit() {},
      cancelStlExport() {},
      exportStl: async () => {},
    } as unknown as ModelExportController,
  }));
  assert.match(dialogHtml, /ASCII STL — Named Faces \(CFD\)/);
  assert.match(dialogHtml, /Orient to Z=0 print bed/);
  assert.match(dialogHtml, /data-cad-compat="ascii-named-faces,print-bed-oriented,unit-m"/);

  const menuItems = buildExportMenuItems({
    stl() {},
    threeMf() {},
    sendToSlicer: { run() {}, disabled: false },
    step() {},
  });
  assert.ok(menuItems.some(i => i.id === 'send-to-slicer'));
  for (const item of menuItems) assert.ok(item.description.length <= 32, `${item.id}: ${item.description}`);

  // Standalone PrintPanel keeps role="status" clean even with printFace controls passed
  const standalonePrintHtml = renderToStaticMarkup(createElement(PrintPanel, {
    options: { layer: 0, printed: true, supports: true },
    onOptions() {},
    onDirection() {},
    state: { stage: 'pending', display: null },
    printFace: { activeFaces: [], canApplySelection: false, onApplySelection() {}, onReset() {} },
  }));
  assert.match(standalonePrintHtml, /Print Face \(Z=0\)/);
});
