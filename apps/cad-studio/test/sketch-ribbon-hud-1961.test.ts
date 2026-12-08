import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { starterDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import type { Ctx } from '@barocss/cad-model/app';
import type { SketchState } from '../src/viewport/Viewport.tsx';
import { ModelTools } from '../src/ui/ModelTools.tsx';

const appSource = readFileSync(resolve(process.cwd(), 'src/App.tsx'), 'utf8');
const viewDisplaySource = readFileSync(resolve(process.cwd(), 'src/ui/ViewDisplayControls.tsx'), 'utf8');

function makeStarterCtx(): Ctx {
  const doc = starterDoc();
  const ev = evaluateDoc(doc, 0);
  assert.ok(ev.ok);
  return { doc, bodies: ev.bodies, selection: { faces: [], edges: [], bodies: [] } };
}

function makeSketchState(overrides?: Partial<SketchState>): SketchState {
  return {
    plane: { origin: [0, 0, 8], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    tool: 'rectangle',
    shape: null,
    done: [],
    picked: [],
    editDim: null,
    ...overrides,
  };
}

test('#1961 Sketch ribbon renders large labeled tiles with bottom group footers and Hide construction a11y', () => {
  const ctx = makeStarterCtx();
  const sketch = makeSketchState({
    done: [{ kind: 'polygon', points: [[0, 0], [10, 0]], closed: false, construction: true }],
    hideConstruction: false,
  });

  const html = renderToStaticMarkup(
    createElement(ModelTools, {
      workspace: 'Design',
      sketch,
      setSketch: () => {},
      clearSketchProfile: () => {},
      sketchWorkspace: { request: () => {}, rememberFocus: () => {} },
      command: {
        ctx,
        current: true,
        activeId: null,
        startTool: () => {},
        toolDragStart: () => {},
        toolDragEnd: () => {},
      },
      panels: {
        bomOpen: false,
        setBomOpen: () => {},
        rebuildOpen: false,
        setRebuildOpen: () => {},
        variantsOpen: false,
        setVariantsOpen: () => {},
      },
    }),
  );

  // Every tool uses stacked labeled sketch-ribbon-tile buttons
  const tileCount = (html.match(/sketch-ribbon-tile/g) ?? []).length;
  assert.equal(tileCount, 25, `expected 25 labeled sketch ribbon tiles (including Hide construction), got ${tileCount}`);

  for (const label of ['Rect', 'Circle', 'Line', 'Arc', 'Ctr Arc', 'Slot', 'Ellipse', 'Spline', 'Bézier', 'Equation', 'Text', 'Band', 'Trim', 'Extend', 'Split', 'Select', 'Dim', 'Const', 'Hide', 'Clear', 'Extrude', 'Thin', 'Revolve', 'Loft', 'Sweep']) {
    assert.match(html, new RegExp(`<span class="tool-btn-label">${label}</span>`), `missing sketch tile label "${label}"`);
  }

  // Group footer appears after the grid inside each group
  assert.match(html, /<div class="sketch-tool-grid">[\s\S]*?<\/div><div class="sketch-tool-group-label">Draw<\/div>/);
  assert.match(html, /<div class="sketch-tool-grid">[\s\S]*?<\/div><div class="sketch-tool-group-label">Create<\/div>/);

  // Hide construction exposes aria-pressed and title
  assert.match(html, /aria-label="Hide construction"[^>]*aria-pressed="false"[^>]*title="Hide construction"/);

  // When hidden, toggles to Show construction + aria-pressed="true"
  const hiddenHtml = renderToStaticMarkup(
    createElement(ModelTools, {
      workspace: 'Design',
      sketch: { ...sketch, hideConstruction: true },
      setSketch: () => {},
      clearSketchProfile: () => {},
      sketchWorkspace: { request: () => {}, rememberFocus: () => {} },
      command: {
        ctx,
        current: true,
        activeId: null,
        startTool: () => {},
        toolDragStart: () => {},
        toolDragEnd: () => {},
      },
      panels: {
        bomOpen: false,
        setBomOpen: () => {},
        rebuildOpen: false,
        setRebuildOpen: () => {},
        variantsOpen: false,
        setVariantsOpen: () => {},
      },
    }),
  );
  assert.match(hiddenHtml, /aria-label="Show construction"[^>]*aria-pressed="true"[^>]*title="Show construction"/);
  assert.match(hiddenHtml, /<span class="tool-btn-label">Show<\/span>/);
});

test('#1961 App syncs Sketch --ribbon-h (82px) with --chrome-top (120px) and hides 3D pick filters in Sketch mode', () => {
  assert.match(appSource, /'--ribbon-h':[^\n]*sketch \? '82px'/);
  assert.match(appSource, /'--chrome-top':[^\n]*sketch \? '120px'/);
  assert.match(viewDisplaySource, /\{!sketching && \(\s*<Button[^>]*aria-label="Selection filter"/);
  assert.match(viewDisplaySource, /\{!sketching && setDragSelectMode && selectionCtx && \(/);
});
