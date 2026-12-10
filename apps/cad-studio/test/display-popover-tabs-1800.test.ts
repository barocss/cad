import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.browser';
import { emptyDoc } from '@barocss/cad-model/doc';
import { createValueStore } from '../src/state/valueStore.ts';
import { ViewDisplayControls } from '../src/ui/ViewDisplayControls.tsx';

test('#1800 Display popover renders compact 2-tab Viewport / Preferences layout and keeps Sketch options off Viewport tab', () => {
  const noop = () => {};
  const html = renderToStaticMarkup(
    createElement(ViewDisplayControls, {
      doc: emptyDoc(),
      viewport: { current: null },
      cornerRight: { current: null },
      display: {
        displayOpen: true,
        setDisplayOpen: noop,
        displayMode: 'shaded-with-edges',
        setDisplayMode: noop,
        effectiveDisplayMode: 'shaded-with-edges',
        clearDisplayModeFailure: noop,
        isolatedInstances: undefined,
        setIsolatedInstances: noop,
        isolationSelection: undefined,
        onTogglePeekHidden: noop,
        setIsolationContextMode: noop,
      },
      view: {
        ortho: false,
        sketching: false,
        ao: true,
        setAo: noop,
        theme: 'dark',
        setTheme: noop,
        rendering: false,
        printing: false,
        viewBackend: 'webgpu',
        wheelZoom: { enabled: false, persistent: true, set: noop },
        sketchReopenCamera: { enabled: true, persistent: true, set: noop },
        autoScaleSketchOnFirstDimension: { enabled: true, persistent: true, set: noop },
        sketchAlignmentGuides: { enabled: true, persistent: true, set: noop },
        quickMeasurement: { enabled: true, persistent: true, set: noop },
      },
      section: {
        section: null,
        documentSession: 1,
        setSection: noop,
        sectionHatchOn: true,
        setSectionHatchOn: noop,
        sectionBox: { min: [0, 0, 0], max: [10, 10, 10] },
        sectionFacePick: null,
        setSectionFacePick: noop,
        sketchSection: noop,
        cameraEye: [0, 0, 10],
      },
      analysis: {
        analysis: null,
        setAnalysis: noop,
        mapKind: null,
        setMapKind: noop,
        mapLegend: null,
        mapScope: 'part',
        mapHover: null,
        setMapHover: noop,
        mouldResult: null,
        mouldSpread: 0,
        setMouldSpread: noop,
      },
      picking: {
        pickFilter: 'all',
        cyclePickFilter: noop,
        snapStep: 1,
        cycleSnapStep: noop,
        setSelection: noop,
      },
      explodeStore: createValueStore(0),
    }),
  );

  assert.match(html, /role="tablist"[^>]*aria-label="Display sections"/);
  assert.match(html, /role="tab"[^>]*aria-selected="true"[^>]*>Viewport</);
  assert.match(html, /role="tab"[^>]*aria-selected="false"[^>]*>Preferences</);
  assert.match(html, /aria-label="CAD display mode"/);
  assert.match(html, /aria-label="Shading styles"/);
  assert.match(html, /aria-label="MatCap shading presets"/);
  assert.match(html, /matcap-swatch-clay/);
  assert.match(html, /matcap-swatch-steel/);
  assert.match(html, /matcap-swatch-ceramic/);
  assert.match(html, /matcap-swatch-anodized/);
  assert.match(html, /aria-label="Isolate selection"/);
  assert.match(html, /aria-label="Peek hidden under cursor"/);
  // Sketch-only toggles must NOT clutter the default Viewport tab when not sketching
  assert.doesNotMatch(html, /Auto-frame reopened sketches/);
  assert.doesNotMatch(html, /Auto-scale sketch on first dimension/);
  assert.doesNotMatch(html, /Reverse wheel zoom/);
});
