import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import {
  importKicadPcbDocument,
  setKicadPcbLayerVisibility,
  setKicadPcbXRay,
} from '@barocss/cad-model/assembly';
import { emptyDoc, type StudioDoc } from '@barocss/cad-model/doc';
import { isImportedFile } from '../src/files/importedFile';
import { buildKicadPcbOverlayDrawings } from '../src/viewport/pcbOverlay';
import { KicadPcbPanel } from '../src/ui/KicadPcbPanel';

const SAMPLE_PCB = `(kicad_pcb (version 20240108) (generator "pcbnew")
  (general (thickness 1.6))
  (title_block (title "Studio Carrier") (rev "2.1"))
  (layers
    (0 "F.Cu" signal)
    (1 "In1.Cu" power)
    (2 "In2.Cu" signal)
    (31 "B.Cu" signal)
    (37 "F.Silkscreen" user "F.SilkS")
    (44 "Edge.Cuts" user)
  )
  (net 1 "GND")
  (net 2 "+3V3")
  (gr_rect (start 0 0) (end 50 35) (layer "Edge.Cuts") (width 0.12))
  (gr_text "REV \${REVISION}" (at 25 5 0) (layer "F.SilkS") (effects (font (size 1.2 1.2))))
  (footprint "MountingHole:M3" (layer "F.Cu") (at 4 4)
    (property "Reference" "MH1" (at 0 0))
    (pad "1" np_thru_hole circle (at 0 0) (size 3.2 3.2) (drill 3.2) (layers "*.Cu"))
  )
  (footprint "Connector:Cast" (layer "F.Cu") (at 0 18)
    (property "Reference" "J1" (at 1 0))
    (property "castellated" "yes")
    (pad "1" thru_hole oval (at 0 0) (size 1.5 1.8) (drill 1.0) (layers "*.Cu"))
  )
  (segment (start 10 15) (end 30 15) (width 0.35) (layer "F.Cu") (net 2))
  (segment (start 10 20) (end 30 20) (width 0.5) (layer "In1.Cu") (net 2))
  (segment (start 10 25) (end 30 25) (width 0.45) (layer "In2.Cu") (net 1))
  (via (at 10 15) (size 0.9) (drill 0.4) (layers "F.Cu" "B.Cu") (net 2))
)`;

test('isImportedFile recognizes .kicad_pcb files cleanly', () => {
  assert.equal(isImportedFile('sensor_board.kicad_pcb'), true);
  assert.equal(isImportedFile('BOARD.KICAD_PCB'), true);
  assert.equal(isImportedFile('model.step'), true);
});

test('buildKicadPcbOverlayDrawings generates copper/silk overlays and responds to visibility toggles & instances', () => {
  const { doc } = importKicadPcbDocument(SAMPLE_PCB, { fileName: 'studio_carrier.kicad_pcb' });
  const drawings = buildKicadPcbOverlayDrawings(doc);
  assert.ok(drawings.some(d => d.name === 'pcb:base:F.Cu:mesh'));
  assert.ok(drawings.some(d => d.name === 'pcb:base:In1.Cu:mesh'));
  assert.ok(drawings.some(d => d.name === 'pcb:base:In2.Cu:mesh'));
  assert.ok(drawings.some(d => d.name === 'pcb:base:B.Cu:mesh'));
  assert.ok(drawings.some(d => d.name.startsWith('pcb:base:F.SilkS')));

  const hiddenIn1 = setKicadPcbLayerVisibility(doc, 'In1.Cu', false);
  const drawingsNoIn1 = buildKicadPcbOverlayDrawings(hiddenIn1);
  assert.ok(!drawingsNoIn1.some(d => d.name === 'pcb:base:In1.Cu:mesh'));

  const xrayDoc = setKicadPcbXRay(doc, true);
  assert.equal(xrayDoc.bodies?.[xrayDoc.pcb!.boardBodyKey]?.opacity, 0.24);

  // Nested PCB placed inside an outer assembly also emits transformed overlay drawings
  const outer: StudioDoc = {
    ...emptyDoc(),
    instances: [{ id: 'pcb1', name: 'PCB Sub', doc, position: [10, 20, 5], rotation: [0, 0, 90] }],
  };
  const outerDrawings = buildKicadPcbOverlayDrawings(outer);
  assert.ok(outerDrawings.some(d => d.name === 'pcb:pcb1:F.Cu:mesh'));
});

test('KicadPcbPanel renders title, revision badge, X-Ray, layer toggles, drill toggles, and reload trigger', () => {
  const { doc } = importKicadPcbDocument(SAMPLE_PCB, { fileName: 'studio_carrier.kicad_pcb' });
  const html = renderToStaticMarkup(createElement(KicadPcbPanel, {
    doc,
    onVisualChange: () => {},
    onModelCommit: () => {},
    onNotice: () => {},
  }));
  assert.match(html, /Studio Carrier/);
  assert.match(html, /REV 2\.1/);
  assert.match(html, /X-Ray Inner Cu/);
  assert.match(html, /Reload \.kicad_pcb/);
  assert.match(html, /pcb-layer-In1\.Cu/);
  assert.match(html, /pcb-drill-cast/);
});
