import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { starterDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import type { Ctx } from '@barocss/cad-model/app';
import { DESIGN_RIBBON_DOMAINS } from '../src/app/designRibbonDomains.ts';
import { ModelTools } from '../src/ui/ModelTools.tsx';

function makeStarterCtx(): Ctx {
  const doc = starterDoc();
  const ev = evaluateDoc(doc, 0);
  assert.ok(ev.ok);
  return { doc, bodies: ev.bodies, selection: { faces: [], edges: [], bodies: [] } };
}

test('#1963 Transform & Bool and Construct groups are shared across all 8 Design domain tabs', () => {
  const ctx = makeStarterCtx();
  // Active command in each domain switches ModelTools to that domain tab during SSR
  const activeIdByDomain: Record<string, string | null> = {
    solid: null,
    surface: 'ruled-surface',
    sheet: 'sheet-plate',
    plastic: 'rib',
    parts: 'gear',
    mesh: 'hollow',
    frames: 'frame',
    subd: 'subd-box',
  };

  for (const domain of DESIGN_RIBBON_DOMAINS) {
    const html = renderToStaticMarkup(
      createElement(ModelTools, {
        workspace: 'Design',
        initialDomain: domain.id,
        sketch: null,
        setSketch: () => {},
        clearSketchProfile: () => {},
        sketchWorkspace: { request: () => {}, rememberFocus: () => {} },
        command: {
          ctx,
          current: true,
          activeId: activeIdByDomain[domain.id] ?? null,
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

    assert.match(html, new RegExp(`data-design-domain="${domain.id}"`), `expected active domain ${domain.id}`);
    assert.match(html, /aria-label="Transform, Pattern, and Boolean"[^>]*data-ribbon-shared="true"/, `${domain.id}: missing shared Transform & Bool group`);
    assert.match(html, /aria-label="Construct and Inspect"[^>]*data-ribbon-shared="true"/, `${domain.id}: missing shared Construct group`);
    assert.match(html, /<div class="ribbon-group-footer">Transform &amp; Bool<\/div>/, `${domain.id}: missing Transform & Bool footer`);
    assert.match(html, /<div class="ribbon-group-footer">Construct<\/div>/, `${domain.id}: missing Construct footer`);
  }
});
