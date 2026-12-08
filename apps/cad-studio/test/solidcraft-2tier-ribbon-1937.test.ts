import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { starterDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import type { Ctx } from '@barocss/cad-model/app';
import { DOMAIN_RIBBON_GROUPS, resolveCommandsById } from '../src/app/designRibbonDomains.ts';
import { ModelTools } from '../src/ui/ModelTools.tsx';

test('#1937 SolidCraft-style 2-tier Design Ribbon renders separate tab row, stacked labeled tiles, and semantic group footers', () => {
  const doc = starterDoc();
  const ev = evaluateDoc(doc, 0);
  assert.ok(ev.ok);
  const ctx: Ctx = { doc, bodies: ev.bodies, selection: { faces: [], edges: [], bodies: [] } };

  const html = renderToStaticMarkup(
    createElement(ModelTools, {
      workspace: 'Design',
      sketch: null,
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

  // 2-tier ribbon structure
  assert.match(html, /ribbon-2tier/);
  assert.match(html, /ribbon-tab-row/);
  assert.match(html, /ribbon-command-row/);

  // Stacked vertical icon+label tiles with always-visible labels
  const tiles = html.match(/ribbon-tile/g) ?? [];
  assert.ok(tiles.length >= 16, `expected >= 16 stacked labeled tiles on Solid ribbon, got ${tiles.length}`);
  for (const footer of ['Create', 'Modify', 'Transform &amp; Bool', 'Construct']) {
    assert.match(html, new RegExp(`<div class="ribbon-group-footer">${footer}</div>`));
  }

  // Every non-Solid/Parts domain has crisp semantic groups whose commands all resolve
  for (const [domain, groups] of Object.entries(DOMAIN_RIBBON_GROUPS)) {
    assert.ok(groups.length >= 2, `expected >= 2 semantic groups for ${domain}`);
    for (const group of groups) {
      assert.equal(resolveCommandsById(group.ids).length, group.ids.length, `${domain}/${group.label} commands must resolve`);
    }
  }
});
