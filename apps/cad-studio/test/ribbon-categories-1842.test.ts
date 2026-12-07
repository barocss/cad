import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.browser';
import { emptyDoc, prefixDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import { ModelTools } from '../src/ui/ModelTools.tsx';

test('#1842 Design ribbon exposes Fusion/Onshape top-level categories (Create, Modify, Pattern, Boolean, Construct, Inspect) with zero More 2-level nesting', () => {
  const doc = prefixDoc(emptyDoc(), 0);
  const res = evaluateDoc(doc, 0);
  const bodies = res.ok ? res.bodies : [];

  const html = renderToStaticMarkup(createElement(ModelTools, {
    workspace: 'Design',
    sketch: null,
    setSketch() {},
    clearSketchProfile() {},
    sketchWorkspace: { request() {}, rememberFocus() {} },
    command: {
      ctx: { doc, bodies, selection: { faces: [], edges: [], bodies: [] } },
      current: true,
      activeId: null,
      startTool() {},
      toolDragStart() {},
      toolDragEnd() {},
    },
    panels: {
      bomOpen: false,
      setBomOpen() {},
      rebuildOpen: false,
      setRebuildOpen() {},
      variantsOpen: false,
      setVariantsOpen() {},
    },
    openPalette() {},
    variantsLauncher: { open: false, visible: true, onOpen() {} },
  }));

  // Inline highest-frequency 1-click commands
  for (const label of ['Sketch', 'Extrude', 'Revolve', 'Hole', 'Fillet', 'Chamfer', 'Shell']) {
    assert.ok(html.includes(`aria-label="${label}"`), `Expected inline 1-click button "${label}" on Design ribbon`);
  }

  // Fusion / Onshape top-level 1-click category dropdown triggers
  for (const trigger of ['Create tools', 'Modify tools', 'Pattern tools', 'Boolean', 'Construction plane', 'Inspect tools']) {
    assert.ok(html.includes(`aria-label="${trigger}"`), `Expected top-level category dropdown "${trigger}"`);
  }

  // Right-side utilities
  assert.ok(html.includes('aria-label="Explore design variants"'));
  assert.ok(html.includes('aria-label="Command palette"'));

  // Old 2-level nested "More tools" trigger is completely gone
  assert.equal(html.includes('aria-label="More tools"'), false, 'Old 2-level More tools dropdown must be replaced by direct CAD categories');
});
