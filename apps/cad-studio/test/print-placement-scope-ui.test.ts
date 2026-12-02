import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { bodyName, withLook, type Selection } from '@barocss/cad-model/app';
import { emptyDoc, withNode } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import {
  allPrinterProfiles,
  assessDocumentPrintBedPlacement,
  createCustomPrinterProfile,
  setBodyPrintFace,
} from '@barocss/cad-model/mfg';
import { LibraryPanel } from '../src/ui/LibraryPanel';
import { SelectionInspector } from '../src/ui/SelectionInspector';
import { PrintPanel } from '../src/viewport/PrintPanel';

function buildPlacementFixture() {
  let d = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [160, 40] });
  d = withNode(d, { kind: 'extrude', sketch: 0, height: 6 });
  d = withNode(d, { kind: 'sketch', profile: 'rectangle', min: [20, 10], max: [40, 30], plane: { origin: [0, 0, 6], normal: [0, 0, 1], xAxis: [1, 0, 0] } });
  d = withNode(d, { kind: 'extrude', sketch: 2, height: 4 });
  d = withNode(d, { kind: 'sketch', profile: 'rectangle', min: [200, 0], max: [500, 10] });
  d = withNode(d, { kind: 'extrude', sketch: 4, height: 5 });
  d = { ...d, process: 'fdm', printer: 'fdm-256' };
  const ev = evaluateDoc(d, 1);
  assert.ok(ev.ok && ev.bodies.length === 3);
  const [housing, inlay, hiddenBar] = ev.bodies;
  const housingTop = housing.mesh.faces.find(f => f.kind === 'plane' && f.normal[2] > 0.99)!;
  const inlaySideX = inlay.mesh.faces.find(f => f.kind === 'plane' && f.normal[0] > 0.99)!;
  let doc = withLook(d, housing, { name: 'Housing' });
  doc = withLook(doc, inlay, { name: 'Inlay' });
  doc = withLook(doc, hiddenBar, { name: 'Hidden Long', hidden: true });
  const pf1 = setBodyPrintFace(doc, housing, housingTop);
  assert.ok(!('error' in pf1));
  const pf2 = setBodyPrintFace(pf1.doc, inlay, inlaySideX);
  assert.ok(!('error' in pf2));
  return { doc: pf2.doc, ev, housing, housingTop };
}

test('Issue #40 PrintPanel renders custom printer controls, grouping toggle, valid/pending state, and full body scope breakdown', () => {
  const { doc, ev } = buildPlacementFixture();
  const custom = createCustomPrinterProfile({ label: 'Compact 150', process: 'fdm', buildVolume: [150, 150, 150] });
  const printers = allPrinterProfiles([custom]);
  const docWithCustom = { ...doc, printer: custom.id };

  const exceedPlacement = assessDocumentPrintBedPlacement(docWithCustom, ev.bodies, { objects: 'body', printers: [custom] });
  assert.equal(exceedPlacement.bedFitStatus, 'exceeds');

  const exceedHtml = renderToStaticMarkup(createElement(PrintPanel, {
    options: { layer: 0, printed: true, supports: false },
    onOptions() {},
    onDirection() {},
    state: { stage: 'pending', display: null },
    placement: exceedPlacement,
    printerControls: {
      process: docWithCustom.process,
      printerId: docWithCustom.printer,
      printers,
      objectsMode: 'body',
      onSelectPrinter() {},
      onAddPrinter: () => custom,
      onObjectsMode() {},
    },
  }));

  assert.match(exceedHtml, /aria-label="Printer"/);
  assert.match(exceedHtml, /Compact 150 \(150×150×150\) · Custom/);
  assert.match(exceedHtml, /aria-label="Add printer"/);
  assert.match(exceedHtml, /aria-label="Placement grouping"/);
  assert.match(exceedHtml, /Exceeds bed/);
  assert.match(exceedHtml, /Exceeds Compact 150/);
  assert.match(exceedHtml, /Housing.*Exceeds \(\+10 mm\)/);
  assert.match(exceedHtml, /Hidden Long.*hidden \(excluded\)/);

  // Pending state during model re-evaluation never presents stale fit/seated badges
  const pendingPlacement = assessDocumentPrintBedPlacement(docWithCustom, ev.bodies, { objects: 'body', printers: [custom], fresh: false, busy: true });
  const pendingHtml = renderToStaticMarkup(createElement(PrintPanel, {
    options: { layer: 0, printed: true, supports: false },
    onOptions() {},
    onDirection() {},
    state: { stage: 'pending', display: null },
    reason: 'Pending · waiting for current geometry.',
    placement: pendingPlacement,
    printFace: {
      activeFaces: [{ bodyKey: ev.bodies[0].key, bodyName: bodyName(doc, ev.bodies[0]), face: 'n1.top', normal: [0, 0, 1] }],
      placementStatus: 'pending',
      canApplySelection: false,
      onApplySelection() {},
      onReset() {},
    },
  }));
  assert.match(pendingHtml, />Pending</);
  assert.match(pendingHtml, /Pending · waiting for current model geometry/);
  assert.match(pendingHtml, /pending recalculation/);
  assert.doesNotMatch(pendingHtml, /→ bed Z=0/);
});

test('Issue #40 SelectionInspector and LibraryPanel reflect grouping mode, pending gating, and custom printers', () => {
  const { doc, ev, housingTop } = buildPlacementFixture();
  const housingTopIdx = ev.bodies[0].mesh.faces.findIndex(f => f.name === housingTop.name);
  const faceSel: Selection = { faces: [{ body: 0, face: housingTopIdx }], edges: [], bodies: [] };
  const baseProps = {
    model: { doc, evaluated: doc, bodies: ev.bodies, fresh: true, busy: false, massReady: true },
    selection: faceSel,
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
    children: null,
  };

  // Grouping switch in SelectionInspector: 'body' seats Housing independently; 'component' shows Group conflict with Inlay's Print Face
  const perBodyHtml = renderToStaticMarkup(createElement(SelectionInspector, { ...baseProps, printObjectsMode: 'body' }));
  const groupedHtml = renderToStaticMarkup(createElement(SelectionInspector, { ...baseProps, printObjectsMode: 'component' }));
  assert.match(perBodyHtml, /Z=0 bed/);
  assert.match(groupedHtml, /Group conflict/);

  // Pending evaluation must not report stale Z=0 bed
  const pendingSelHtml = renderToStaticMarkup(createElement(SelectionInspector, {
    ...baseProps,
    model: { ...baseProps.model, fresh: false, busy: true },
    printObjectsMode: 'body',
  }));
  assert.match(pendingSelHtml, /Pending…/);
  assert.doesNotMatch(pendingSelHtml, /Z=0 bed/);

  // LibraryPanel lists user-added custom printers matching the document's process
  const custom = createCustomPrinterProfile({ label: 'Shop FDM 320', process: 'fdm', buildVolume: [320, 320, 350] });
  const libHtml = renderToStaticMarkup(createElement(LibraryPanel, {
    doc: { ...doc, printer: custom.id },
    documentSession: 1,
    customPrinters: [custom],
    onCommit() {},
    onFitTableCommit() {},
    onError() {},
    onClose() {},
  }));
  assert.match(libHtml, /Shop FDM 320/);
});
