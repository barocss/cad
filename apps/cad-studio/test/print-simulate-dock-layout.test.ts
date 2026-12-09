import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { PrintPanel } from '../src/viewport/PrintPanel';
import { SimulateWorkspacePanel } from '../src/ui/SimulateWorkspacePanel';
import { starterDoc } from '@barocss/cad-model/doc';

const studioRoot = resolve(import.meta.dirname, '..');

test('PrintPanel wraps Direction select and Layer slider in flex rows with dedicated count readout', () => {
  const html = renderToStaticMarkup(createElement(PrintPanel, {
    options: { layer: 10, printed: false, supports: false },
    onOptions: () => {},
    onDirection: () => {},
    state: { stage: 'idle', count: 130 },
  }));
  assert.match(html, /class="print-layer-row"/);
  assert.match(html, /class="print-direction-field"/);
  assert.match(html, /class="print-slider-field"/);
  const css = readFileSync(resolve(studioRoot, 'src/styles.css'), 'utf8');
  assert.match(css, /\.print-slider-field input\[type="range"\][^}]*min-width:\s*60px/);
  assert.match(css, /\.print-layer-count[^}]*white-space:\s*nowrap/);
});

test('SimulateWorkspacePanel headers wrap with gap and Force/Direction grid uses minmax(0, 1fr)', () => {
  const doc = starterDoc();
  const feaHtml = renderToStaticMarkup(createElement(SimulateWorkspacePanel, {
    doc,
    bodies: [],
    selectedFaces: [],
    mode: 'fea',
    onMode: () => {},
    outcome: null,
    digitalTwinSession: null,
    twinReplayIndex: 0,
    onTwinReplayIndex: () => {},
    overlayEnabled: false,
    onOverlayEnabled: () => {},
    onCommitStudy: () => {},
    onSolve: () => {},
    onClearResults: () => {},
  }));
  assert.match(feaHtml, /grid-template-columns:minmax\(0, 1fr\) minmax\(0, 1fr\)/);
  assert.match(feaHtml, /flex-wrap:wrap[^>]*><span>B-REP BOUNDARY CONDITIONS<\/span>/);

  const twinHtml = renderToStaticMarkup(createElement(SimulateWorkspacePanel, {
    doc,
    bodies: [],
    selectedFaces: [],
    mode: 'twin',
    onMode: () => {},
    outcome: null,
    digitalTwinSession: null,
    twinReplayIndex: 0,
    onTwinReplayIndex: () => {},
    overlayEnabled: false,
    onOverlayEnabled: () => {},
    onCommitStudy: () => {},
    onSolve: () => {},
    onClearResults: () => {},
  }));
  assert.match(twinHtml, /flex-wrap:wrap[^>]*><span>B-REP SENSOR BINDING \(\.bcad\)<\/span>/);
});
