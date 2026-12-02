import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToString, renderToStaticMarkup } from 'react-dom/server.edge';
import { part } from '@barocss/cad-model/api';
import type { Ctx, Selection } from '@barocss/cad-model/app';
import { bodyName, withLook } from '@barocss/cad-model/app';
import { rectanglePart, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc, type BodyResult } from '@barocss/cad-model/engine';
import {
  assessDocumentPrintFacePlacement,
  formatPrintMm,
  resetPrintFace,
  setBodyPrintFace,
} from '@barocss/cad-model/mfg';
import type { EngineClient } from '../src/engine/client';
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
import { useModelExports, type ModelExportContext, type ModelExportController } from '../src/files/useModelExports';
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

function buildHousingAndInlayFixture() {
  const rawDoc: StudioDoc = {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: {},
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 10] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 6 },
      { id: 'n2', kind: 'sketch', profile: 'rectangle', min: [2, 2], max: [18, 8], plane: { origin: [0, 0, 6], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
      { id: 'n3', kind: 'extrude', sketch: 2, height: 4 },
    ],
    outputs: { b1: { node: 1, side: 'solid' }, b3: { node: 3, side: 'solid' } },
    nextId: 4,
  };
  const ev = evaluateDoc(rawDoc, 1);
  assert.ok(ev.ok);
  const [housing, inlay] = ev.bodies;
  const housingTop = housing.mesh.faces.find(f => f.kind === 'plane' && f.normal[2] > 0.99)!;
  const inlayTop = inlay.mesh.faces.find(f => f.kind === 'plane' && f.normal[2] > 0.99)!;
  const inlaySideX = inlay.mesh.faces.find(f => f.kind === 'plane' && f.normal[0] > 0.99)!;

  let doc = withLook(rawDoc, housing, { name: 'Housing', material: 'abs', color: '#c33' });
  doc = withLook(doc, inlay, { name: 'Inlay', material: 'pla', color: '#3b82f6' });
  return { doc, ev, housing, inlay, housingTop, inlayTop, inlaySideX };
}

async function runExportsHook(
  doc: StudioDoc,
  bodies: BodyResult[],
  run: (ctx: {
    api: ModelExportController;
    downloads: { name: string; blob: Blob }[];
    notices: { title: string; hint: string; detail: string }[];
  }) => Promise<void>,
) {
  const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const originalCreate = URL.createObjectURL;
  const downloads: { name: string; blob: Blob }[] = [];
  const notices: { title: string; hint: string; detail: string }[] = [];
  const blobs = new Map<string, Blob>();
  let api!: ModelExportController;

  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement() {
        return {
          href: '',
          download: '',
          click() {
            downloads.push({ name: this.download, blob: blobs.get(this.href)! });
          },
        };
      },
    },
  });
  URL.createObjectURL = (blob: Blob | MediaSource) => {
    assert.ok(blob instanceof Blob);
    const url = `blob:print-face-ui-test-${blobs.size}`;
    blobs.set(url, blob);
    return url;
  };

  const model: ModelExportContext = {
    doc,
    evaluated: doc,
    shown: doc,
    bodies,
    fresh: true,
    busy: false,
    massReady: true,
    instancesFresh: true,
    instanceBodies: new Map(),
  };
  const current = {
    doc: { current: doc },
    evaluated: { current: doc },
    shown: { current: doc },
    name: { current: 'two-color-housing' },
  };
  function Probe() {
    api = useModelExports({
      model,
      current,
      fileName: 'two-color-housing',
      engine: { stl: async () => null } as unknown as EngineClient,
      onNotice: notice => notices.push(notice),
      slicerUriLauncher() {},
    });
    return null;
  }

  try {
    renderToString(createElement(Probe));
    await run({ api, downloads, notices });
  } finally {
    URL.createObjectURL = originalCreate;
    if (documentDescriptor) Object.defineProperty(globalThis, 'document', documentDescriptor);
    else Reflect.deleteProperty(globalThis, 'document');
  }
}

test('Issue #1393 desktop UI: PrintPanel and SelectionInspector warn clearly on obstructed Print Face without claiming bed Z=0 contact', () => {
  const { doc, ev, housing, inlay, housingTop } = buildHousingAndInlayFixture();
  const picked = setBodyPrintFace(doc, housing, housingTop);
  assert.ok(!('error' in picked));
  const obstructedDoc = picked.doc;

  const placement = assessDocumentPrintFacePlacement(obstructedDoc, ev.bodies);
  assert.equal(placement.status, 'obstructed');
  const activeFaces = ev.bodies.flatMap(b => {
    const entry = placement.faces.find(f => f.bodyKey === b.key);
    if (!entry) return [];
    return [{
      bodyKey: b.key,
      bodyName: bodyName(obstructedDoc, b),
      face: entry.face,
      normal: entry.normal,
      seated: entry.seated,
      faceBedZ: entry.faceBedZ,
      obstructedBy: entry.obstructions.map(o => `${o.bodyName} (+${formatPrintMm(o.protrusionMm)} mm)`),
    }];
  });

  const printHtml = renderToStaticMarkup(createElement(PrintPanel, {
    options: { layer: 0, printed: true, supports: false, direction: picked.direction },
    onOptions() {},
    onDirection() {},
    state: { stage: 'pending', display: null },
    printFace: {
      activeFaces,
      placementStatus: placement.status,
      placementMessage: placement.message,
      canApplySelection: true,
      selectedFaceLabel: housingTop.name,
      onApplySelection() {},
      onReset() {},
    },
  }));
  assert.doesNotMatch(printHtml, /→ bed Z=0/);
  assert.match(printHtml, /group orientation only/);
  assert.match(printHtml, /obstructed by Inlay \(\+4 mm\)/);
  assert.match(printHtml, /aria-label="Print Face Placement Warning"/);

  const housingTopIdx = housing.mesh.faces.findIndex(f => f.name === housingTop.name);
  const inspectorProps = {
    model: { doc: obstructedDoc, evaluated: obstructedDoc, bodies: ev.bodies, fresh: true, busy: false, massReady: true },
    materialSettings: { material: 'abs', setMaterial() {} },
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
    children: null,
  };

  const faceSelHtml = renderToStaticMarkup(createElement(SelectionInspector, {
    ...inspectorProps,
    selection: { faces: [{ body: 0, face: housingTopIdx }], edges: [], bodies: [] },
  }));
  assert.doesNotMatch(faceSelHtml, />Z=0 bed</);
  assert.doesNotMatch(faceSelHtml, />Bed Z=0</);
  assert.match(faceSelHtml, /Obstructed \(\+4 mm\)/);
  assert.match(faceSelHtml, /obstructed by Inlay \(4 mm\)/);

  const bodySelHtml = renderToStaticMarkup(createElement(SelectionInspector, {
    ...inspectorProps,
    selection: { faces: [], edges: [], bodies: [0] },
  }));
  assert.doesNotMatch(bodySelHtml, /\(Z=0\)/);
  assert.match(bodySelHtml, /group dir only; \+4 mm above Z=0/);
  assert.match(bodySelHtml, /obstructed by Inlay \(4 mm\)/);

  // Sanity check: when obstructing Inlay is hidden, Housing's Print Face sits on Z=0 and reports Z=0 bed
  const hiddenInlayDoc = withLook(obstructedDoc, inlay, { hidden: true });
  const seatedHtml = renderToStaticMarkup(createElement(SelectionInspector, {
    ...inspectorProps,
    model: { ...inspectorProps.model, doc: hiddenInlayDoc, evaluated: hiddenInlayDoc },
    selection: { faces: [{ body: 0, face: housingTopIdx }], edges: [], bodies: [] },
  }));
  assert.match(seatedHtml, /Z=0 bed/);
});

test('Issue #1393 desktop export hook: exportThreeMf and sendToSlicer refuse obstructed grouped 3MF and never report face contact for group-direction fallback', async () => {
  const { doc, ev, housing, inlay, housingTop, inlayTop, inlaySideX } = buildHousingAndInlayFixture();
  const obstructedDoc = (setBodyPrintFace(doc, housing, housingTop) as { doc: StudioDoc }).doc;

  // 1) Obstructed grouped 3MF refuses exportThreeMf & sendToSlicer with zero downloads
  await runExportsHook(obstructedDoc, ev.bodies, async ({ api, downloads, notices }) => {
    await api.exportThreeMf({ objects: 'component', thumbnail: false });
    assert.equal(downloads.length, 0);
    assert.equal(notices.at(-1)!.title, 'Print Face cannot contact Z=0 bed');
    assert.match(notices.at(-1)!.hint, /\[PRINT_FACE_OBSTRUCTED\].*Housing.*Inlay.*4 mm/);

    const handoff = await api.sendToSlicer({ format: '3mf', autoLaunchUri: false });
    assert.equal(handoff, null);
    assert.equal(downloads.length, 0);
    assert.equal(notices.at(-1)!.title, 'Print Face cannot contact Z=0 bed');
    assert.match(notices.at(-1)!.hint, /\[PRINT_FACE_OBSTRUCTED\]/);
  });

  // 2) Conflicting Print Faces refuse component 3MF, while independent `objects: "body"` exports cleanly
  const conflictDoc = (setBodyPrintFace(obstructedDoc, inlay, inlaySideX) as { doc: StudioDoc }).doc;
  await runExportsHook(conflictDoc, ev.bodies, async ({ api, downloads, notices }) => {
    await api.exportThreeMf({ objects: 'component', thumbnail: false });
    assert.equal(downloads.length, 0);
    assert.equal(notices.at(-1)!.title, 'Print Faces conflict in grouped 3MF');
    assert.match(notices.at(-1)!.hint, /\[PRINT_FACE_CONFLICT\]/);

    await api.exportThreeMf({ objects: 'body', thumbnail: false });
    assert.equal(downloads.length, 1);
    assert.match(notices.at(-1)!.hint, /Turned so the Print Face contacts the Z=0 bed\./);
  });

  // 3) Pure group orientation (doc.print without look.printFace) succeeds and must NOT claim Print Face contact
  const groupOnlyDoc: StudioDoc = { ...resetPrintFace(obstructedDoc), print: { direction: [0, 0, -1] } };
  await runExportsHook(groupOnlyDoc, ev.bodies, async ({ api, downloads, notices }) => {
    await api.exportThreeMf({ objects: 'component', thumbnail: false });
    assert.equal(downloads.length, 1);
    assert.doesNotMatch(notices.at(-1)!.hint, /Print Face contacts|Print Face seated/);
    assert.match(notices.at(-1)!.hint, /Group-oriented by print direction \(group bounds on Z=0; no Print Face contact claimed\)\./);

    const handoff = await api.sendToSlicer({ format: '3mf', autoLaunchUri: false });
    assert.ok(handoff);
    assert.doesNotMatch(notices.at(-1)!.hint, /Print Face seated onto Z=0 bed/);
    assert.match(notices.at(-1)!.hint, /Group-oriented by print direction/);
  });

  // 4) Exposed Inlay top face seats the whole group cleanly
  const seatedGroupDoc = (setBodyPrintFace(doc, inlay, inlayTop) as { doc: StudioDoc }).doc;
  await runExportsHook(seatedGroupDoc, ev.bodies, async ({ api, downloads, notices }) => {
    await api.exportThreeMf({ objects: 'component', thumbnail: false });
    assert.equal(downloads.length, 1);
    assert.match(notices.at(-1)!.hint, /Turned so the Print Face contacts the Z=0 bed\./);
  });
});
